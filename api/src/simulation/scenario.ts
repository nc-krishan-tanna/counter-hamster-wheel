/**
 * W2 run a scenario (BR1.4, BR3.1 to BR3.6; AC3.9.1 to AC3.9.3; NFR5.5, NFR6.1). The set the model
 * sees is U3's neighbourhood of the process at two links with the sandbox's changes swapped in; one
 * U4 call writes the walkthrough; a citation is kept only if it names an item that was sent. An
 * unavailable model is a stored, normal result and is never retried. Logs and metrics carry ids,
 * counts and durations only.
 */
import { z } from 'zod';
import type { AiGateway } from '../ai-gateway/index.ts';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { notFound, ProblemError } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import type { SimulationMetrics } from './metrics.ts';
import { scenarioOutput, scenarioPrompt, type SetItem } from './prompt.ts';
import { insertScenarioRun, openSandbox } from './repo.ts';
import { requireSandboxUser } from './sandbox.ts';
import { SIM_LIMITS, type Citation, type SandboxSession, type ScenarioRun } from './types.ts';

export interface ScenarioDeps {
  db: Db;
  gateway: AiGateway;
  metrics: SimulationMetrics;
  log: (line: Record<string, unknown>) => void;
  now: () => Date;
  /** U4 uses its 30-second maximum for anything outside 1 to 30 seconds. */
  timeoutMs?: number;
}

const bodySchema = z.object({
  processItemId: z.string().max(64),
  prompt: z.string().max(SIM_LIMITS.prompt),
});

function parseBody(input: unknown) {
  const parsed = bodySchema.safeParse(input);
  const errors = parsed.success
    ? []
    : parsed.error.issues.map((i) => ({
        field: i.path.map(String).join('.') || 'request',
        message: 'Missing or not valid.',
      }));
  if (!parsed.success) throw new ProblemError('validation-failed', errors);
  if (parsed.data.prompt.trim() === '')
    throw new ProblemError('validation-failed', [{ field: 'prompt', message: 'Required.' }]);
  return { processItemId: parsed.data.processItemId, prompt: parsed.data.prompt.trim() };
}

const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

interface Built {
  items: SetItem[];
  /** Items the sandbox changed or created: a citation of one says `sandbox` (BR3.5). */
  changedIds: Set<string>;
  leftOut: number;
}

/** BR3.2, BR3.3: the process, the items linked to it, then one link further, with the sandbox applied. */
async function buildSet(
  trx: OrgTransaction,
  session: SandboxSession,
  processItemId: string,
): Promise<Built> {
  const processError = () =>
    new ProblemError('validation-failed', [
      { field: 'processItemId', message: 'Must be an approved, unarchived item.' },
    ]);
  const archived = new Set<string>();
  const updates = new Map<string, { title?: string; content?: string }>();
  const created = new Map<string, { type: string; title: string; content: string }>();
  const removed = new Set<string>();
  const added = new Map<string, string[]>();
  const changedIds = new Set<string>();
  const addEdge = (a: string, b: string) => {
    added.set(a, [...(added.get(a) ?? []), b]);
    added.set(b, [...(added.get(b) ?? []), a]);
  };
  for (const c of session.changes) {
    if (c.action === 'archive' && c.itemId) archived.add(c.itemId);
    else if (c.action === 'update' && c.itemId) {
      updates.set(c.itemId, {
        ...(c.title ? { title: c.title } : {}),
        ...(c.content ? { content: c.content } : {}),
      });
      changedIds.add(c.itemId);
    } else if (c.action === 'create' && c.newItemId) {
      created.set(c.newItemId, {
        type: c.typeKey,
        title: c.title ?? '',
        content: c.content ?? '',
      });
      changedIds.add(c.newItemId);
      for (const l of c.links ?? []) addEdge(c.newItemId, l);
    } else if (c.itemId && (c.action === 'link' || c.action === 'unlink')) {
      changedIds.add(c.itemId);
      for (const l of c.links ?? []) {
        if (c.action === 'link') addEdge(c.itemId, l);
        else removed.add(edgeKey(c.itemId, l));
      }
    }
  }

  if (!isUuid(processItemId) || archived.has(processItemId)) throw processError();
  const [process] = await KnowledgeGraphReader.getItems(trx, [processItemId]);
  if (!process || !('type' in process) || process.status !== 'active') throw processError();

  const seen = new Set([processItemId]);
  /** Items one link from `frontier`, in U3's order, then the sandbox's added links. */
  async function expand(frontier: string[]): Promise<string[]> {
    const real = frontier.filter((id) => !created.has(id));
    const found =
      real.length > 0
        ? await KnowledgeGraphReader.neighbours(trx, real, 1)
        : { links: [], itemIds: [] as string[] };
    const reachable = new Set<string>();
    for (const l of found.links) {
      if (removed.has(edgeKey(l.fromItemId, l.toItemId))) continue;
      const fromSide = real.includes(l.fromItemId);
      const toSide = real.includes(l.toItemId);
      if (fromSide) reachable.add(l.toItemId);
      if (toSide) reachable.add(l.fromItemId);
    }
    const out: string[] = [];
    const take = (id: string) => {
      if (archived.has(id) || seen.has(id)) return;
      seen.add(id);
      out.push(id);
    };
    for (const id of found.itemIds) if (reachable.has(id)) take(id);
    for (const id of frontier) for (const other of added.get(id) ?? []) take(other);
    // U3 gives no order of its own, so each group is sorted by id: the same set, the same order.
    return out.sort();
  }
  const direct = await expand([processItemId]);
  const further = await expand(direct);

  const order = [processItemId, ...direct, ...further];
  const sent = order.slice(0, SIM_LIMITS.setItems);
  const records = await KnowledgeGraphReader.getItems(
    trx,
    sent.filter((id) => !created.has(id)),
  );
  const real = new Map(
    records.flatMap((r) => ('type' in r && r.status === 'active' ? [[r.itemId, r] as const] : [])),
  );
  const items: SetItem[] = [];
  for (const id of sent) {
    const make = (type: string, title: string, content: string) =>
      items.push({
        itemId: id,
        type,
        title,
        content: content.slice(0, SIM_LIMITS.setItemContent),
      });
    const c = created.get(id);
    if (c) {
      make(c.type, c.title, c.content);
      continue;
    }
    const r = real.get(id);
    if (!r) continue; // archived since the sandbox was made, or linked to by mistake
    const u = updates.get(id);
    make(r.type, u?.title ?? r.title, u?.content ?? r.content);
  }
  return { items, changedIds, leftOut: Math.max(0, order.length - sent.length) };
}

export function createScenarioRunner(deps: ScenarioDeps) {
  return async function runScenario(
    principal: Principal,
    sandboxId: string,
    input: unknown,
  ): Promise<ScenarioRun> {
    requireSandboxUser(principal);
    const body = parseBody(input);
    const started = performance.now();
    const organisationId = principal.organisationId;
    const built = await withOrganisation(deps.db, organisationId, async (trx) => {
      const session = isUuid(sandboxId)
        ? await openSandbox(trx, sandboxId, principal.id, deps.now())
        : undefined;
      if (!session) throw notFound();
      return buildSet(trx, session, body.processItemId);
    });

    const outcome = await deps.gateway
      .forOrganisation(organisationId)
      .complete({
        task: 'scenario',
        prompt: scenarioPrompt(body.prompt, built.items),
        outputSchema: scenarioOutput,
        ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}),
      })
      .catch((error: unknown) => {
        const e = error as { code?: string; name?: string };
        deps.log({
          msg: 'scenario model call failed',
          organisationId,
          errCode: e.code,
          errName: e.name,
        });
        return undefined;
      });

    let status: ScenarioRun['status'] = 'unavailable';
    let walkthrough: string | undefined;
    let citations: Citation[] = [];
    let dropped = 0;
    if (outcome?.status === 'ok') {
      status = 'complete';
      walkthrough = outcome.output.walkthrough.slice(0, SIM_LIMITS.walkthrough);
      const sentIds = new Set(built.items.map((i) => i.itemId));
      for (const c of outcome.output.citations) {
        if (!sentIds.has(c.itemId)) dropped += 1;
        else if (!citations.some((k) => k.itemId === c.itemId))
          citations.push({
            itemId: c.itemId,
            usedVersion: built.changedIds.has(c.itemId) ? 'sandbox' : 'approved',
            ...(c.note ? { note: c.note.slice(0, SIM_LIMITS.note) } : {}),
          });
      }
    } else citations = [];

    const run = await withOrganisation(deps.db, organisationId, (trx) =>
      insertScenarioRun(trx, {
        sandboxId,
        processItemId: body.processItemId,
        prompt: body.prompt,
        status,
        ...(walkthrough !== undefined ? { walkthrough } : {}),
        citations,
        citationsDropped: dropped,
        now: deps.now(),
      }),
    ).catch((error: unknown) => {
      // The sandbox went (expired or converted) while the model was working.
      if ((error as { code?: string }).code === '23503') throw notFound();
      throw error;
    });

    const ms = performance.now() - started;
    deps.metrics.duration.observe({ status }, ms / 1000);
    if (dropped > 0) deps.metrics.dropped.inc(dropped);
    deps.log({
      msg: 'scenario run',
      organisationId,
      sandboxId,
      status,
      items: built.items.length,
      leftOut: built.leftOut,
      citations: citations.length,
      dropped,
      ms: Math.round(ms),
    });
    return run;
  };
}
