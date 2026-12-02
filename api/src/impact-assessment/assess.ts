/**
 * C7 `ImpactAssessment.assess` (W1; BR1 to BR6): one code path for proposals, drafts and the
 * sandbox (BR4.3), storing nothing (BR4.2). U3 reads run in one read-only transaction, closed
 * before the model call; one deadline of 40 seconds covers the reads (checked between them) and the
 * U4 call. Unavailable or invalid model output, a U3 error or the deadline give the unavailable
 * result with the directly affected items only (BR5.1). Logs and metrics carry ids, counts and
 * durations, never content (BR2.4, NFR6.1).
 */
import { Registry } from 'prom-client';
import { z } from 'zod';
import type { AiGateway } from '../ai-gateway/index.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { ProblemError, type FieldError } from '../domain/errors.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { blastRadius, type BlastRadius } from './blast-radius.ts';
import { buildCandidates, type CandidateSet } from './candidates.ts';
import { createAssessmentMetrics } from './metrics.ts';
import { contradictionOutput, contradictionPrompt } from './prompt.ts';
import { getRiskSettings, type RiskSettings } from './repo.ts';
import { assessRisk } from './risk.ts';
import {
  ACTOR_ROLES,
  CHANGE_ACTIONS,
  LIMITS,
  SUBJECTS,
  type Assessment,
  type AssessmentRequest,
  type Contradiction,
} from './types.ts';

/** U4's gateway uses its 30-second maximum for any limit below one second (U4 BR3.6). */
const MIN_MODEL_MS = 1_000;
const MAX_MODEL_MS = 30_000;

export interface AssessDeps {
  db: Db;
  gateway: AiGateway;
  registry?: Registry;
  /** One structured line per assessment (metadata only). */
  log?: (line: Record<string, unknown>) => void;
  /** The clock for the deadline and `assessedAt` (tests pass their own). */
  now?: () => Date;
  deadlineMs?: number;
}

const changeSchema = z.object({
  action: z.enum(CHANGE_ACTIONS),
  itemId: z.string().max(64).optional(),
  typeKey: z.string().min(1).max(40),
  title: z.string().max(LIMITS.title).optional(),
  content: z.string().max(LIMITS.content).optional(),
  links: z.array(z.string().max(64)).optional(),
});

const requestSchema = z.object({
  organisationId: z.uuid(),
  subject: z.enum(SUBJECTS),
  subjectId: z.string().max(200).optional(),
  subjectRevision: z.number().int().min(0).optional(),
  actorRole: z.enum(ACTOR_ROLES),
  changes: z.array(changeSchema).min(1).max(LIMITS.changes),
});

/** NFR5.5: refused at the boundary, naming the field; never quoting the input (NFR6.1). */
function parseRequest(input: AssessmentRequest): AssessmentRequest {
  const parsed = requestSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const errors: FieldError[] = parsed.error.issues.map((i) => ({
    field: i.path.map(String).join('.') || 'request',
    message: 'Missing or not valid.',
  }));
  throw new ProblemError('validation-failed', errors);
}

class DeadlineExceeded extends Error {
  constructor() {
    super('assessment deadline passed');
    this.name = 'DeadlineExceeded';
  }
}

interface Reads {
  settings: RiskSettings;
  radius: BlastRadius;
  activeTypes: Set<string>;
  set: CandidateSet;
}

/** Resolves undefined when `ms` passes first. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createImpactAssessment(deps: AssessDeps) {
  const metrics = createAssessmentMetrics(deps.registry ?? new Registry());
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? (() => new Date());
  const deadlineMs = deps.deadlineMs ?? LIMITS.deadlineMs;

  async function assess(input: AssessmentRequest): Promise<Assessment> {
    const request = parseRequest(input);
    const { organisationId, subject, changes } = request;
    const started = performance.now();
    const deadline = now().getTime() + deadlineMs;
    const remaining = () => deadline - now().getTime();
    const check = () => {
      if (remaining() <= 0) throw new DeadlineExceeded();
    };
    let directlyAffected: string[] = [];
    let candidateCount = 0;

    const finish = (result: Omit<Assessment, 'assessedAt' | 'subjectRevision'>): Assessment => {
      const ms = performance.now() - started;
      metrics.duration.observe({ subject, status: result.status }, ms / 1000);
      log({
        msg: 'assessment',
        organisationId,
        subject,
        status: result.status,
        candidates: candidateCount,
        ms: Math.round(ms),
      });
      return {
        ...result,
        assessedAt: now(),
        ...(request.subjectRevision !== undefined
          ? { subjectRevision: request.subjectRevision }
          : {}),
      };
    };
    // BR5.1: only the directly affected items, no risk level, no reasons.
    const unavailable = () =>
      finish({
        status: 'contradiction-check-unavailable',
        reasons: [],
        directlyAffected,
        oneLinkFurther: [],
        contradictions: [],
      });

    let reads: Reads;
    try {
      reads = await withOrganisation(
        deps.db,
        organisationId,
        async (trx): Promise<Reads> => {
          const settings = await getRiskSettings(trx);
          check();
          const radius = await blastRadius(trx, changes);
          directlyAffected = radius.directlyAffected;
          check();
          const types = await KnowledgeGraphReader.typeDefinitions(trx);
          check();
          const set = await buildCandidates(trx, changes, radius, check);
          return {
            settings,
            radius,
            activeTypes: new Set(types.itemTypes.map((t) => t.typeKey)),
            set,
          };
        },
        { readOnly: true },
      );
    } catch (error) {
      if (!(error instanceof DeadlineExceeded)) {
        const e = error as { code?: string; name?: string };
        log({ msg: 'assessment read failed', organisationId, errCode: e.code, errName: e.name });
      }
      return unavailable();
    }
    const { settings, radius, activeTypes, set } = reads;
    candidateCount = set.candidates.length;

    // BR2.1: no candidates, no model call.
    const contradictions: Contradiction[] = [];
    if (set.candidates.length > 0) {
      const left = remaining();
      if (left < MIN_MODEL_MS) return unavailable();
      let result;
      try {
        result = await within(
          deps.gateway.forOrganisation(organisationId).complete({
            task: 'contradiction',
            prompt: contradictionPrompt(changes, set.candidates),
            outputSchema: contradictionOutput,
            timeoutMs: Math.min(left, MAX_MODEL_MS),
          }),
          left,
        );
      } catch (error) {
        const e = error as { code?: string; name?: string };
        log({
          msg: 'assessment model call failed',
          organisationId,
          errCode: e.code,
          errName: e.name,
        });
        return unavailable();
      }
      if (result?.status !== 'ok') return unavailable();
      // BR2.2: keep only entries naming an item that was sent; count the rest.
      const sent = new Set(set.candidates.map((c) => c.itemId));
      let dropped = 0;
      for (const entry of result.output.contradictions) {
        if (!sent.has(entry.itemId)) dropped += 1;
        else if (!contradictions.some((c) => c.itemId === entry.itemId))
          contradictions.push({
            itemId: entry.itemId,
            explanation: entry.explanation.slice(0, LIMITS.explanation),
          });
      }
      if (dropped > 0) metrics.dropped.inc(dropped);
    }

    const typeOf = new Map(set.candidates.map((c) => [c.itemId, c.type]));
    const changedById = new Map(radius.changed.map((c) => [c.itemId, c]));
    const risk = assessRisk({
      affectedCount: radius.directlyAffected.length + radius.oneLinkFurther.length,
      changed: changes.map((c) => {
        const item = c.itemId ? changedById.get(c.itemId) : undefined;
        return {
          action: c.action,
          type: item?.type ?? c.typeKey,
          ownApprovalRule: item?.approvalRule != null,
          liveLinks: item ? (radius.liveLinks.get(item.itemId) ?? 0) : 0,
        };
      }),
      contradictedTypes: contradictions.map((c) => typeOf.get(c.itemId) ?? ''),
      settings,
      activeTypes,
      leftOut: set.leftOut,
    });

    return finish({
      status: 'complete',
      riskLevel: risk.riskLevel,
      reasons: risk.reasons,
      directlyAffected: radius.directlyAffected,
      oneLinkFurther: radius.oneLinkFurther,
      contradictions,
    });
  }

  return { assess };
}

export type ImpactAssessment = ReturnType<typeof createImpactAssessment>;
