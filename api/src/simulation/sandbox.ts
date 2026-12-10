/**
 * W1 create a sandbox and see its impact (BR1.1, BR1.4, BR2.1 to BR2.4; AC3.8.1, AC3.8.2). The
 * changes are validated at the boundary, each changed item's approved version is recorded, U5
 * assesses them once (a model that is down is a normal result), and only the sandbox's own table
 * is written. Logs and metrics carry ids, counts and durations, never content (NFR6.1).
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { canPropose, type Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError, type FieldError } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import type { ImpactAssessment } from '../impact-assessment/index.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import type { SimulationMetrics } from './metrics.ts';
import { insertSandbox } from './repo.ts';
import { SIM_LIMITS, type SandboxChange, type SandboxRole, type SandboxSession } from './types.ts';

export interface SandboxDeps {
  db: Db;
  assessment: Pick<ImpactAssessment, 'assess'>;
  metrics: SimulationMetrics;
  log: (line: Record<string, unknown>) => void;
  now: () => Date;
  newId?: () => string;
}

/** BR1.1: the three roles that may use the sandbox, and only people (a sandbox is one person's). */
export function requireSandboxUser(principal: Principal): SandboxRole {
  if (principal.kind !== 'user' || !canPropose(principal)) throw new ProblemError('forbidden');
  return principal.role.toLowerCase() as SandboxRole;
}

const ownerSchema = z.object({
  kind: z.enum(['user', 'group', 'agent']),
  ref_id: z.string().min(1).max(64),
});

const changeSchema = z.object({
  action: z.enum(['create', 'update', 'archive', 'link', 'unlink']),
  itemId: z.string().max(64).optional(),
  typeKey: z.string().min(1).max(40),
  title: z.string().max(SIM_LIMITS.title).optional(),
  content: z.string().max(SIM_LIMITS.content).optional(),
  links: z.array(z.string().max(64)).max(100).optional(),
  owners: z.array(ownerSchema).max(50).optional(),
});

const bodySchema = z.object({
  changes: z.array(changeSchema).min(1).max(SIM_LIMITS.changes),
});

type Parsed = z.infer<typeof changeSchema>;

const blank = (v: string | undefined) => !v || v.trim() === '';

/** The boundary checks that need no data. Messages are fixed, never quoting the input (NFR6.1). */
function checkShape(changes: Parsed[]): FieldError[] {
  const errors: FieldError[] = [];
  const add = (i: number, field: string, message: string) =>
    errors.push({ field: `changes.${i}.${field}`, message });
  const seen = new Set<string>();
  changes.forEach((c, i) => {
    if (c.action === 'create') {
      if (blank(c.title)) add(i, 'title', 'Required.');
      if (blank(c.content)) add(i, 'content', 'Required.');
      if (!c.owners || c.owners.length === 0)
        add(i, 'owners', 'A new item needs at least one owner.');
      return;
    }
    if (!isUuid(c.itemId)) return add(i, 'itemId', 'Must be an item id.');
    if (seen.has(c.itemId)) add(i, 'itemId', 'Each item can be changed once.');
    seen.add(c.itemId);
    if (c.action === 'update' && blank(c.title) && blank(c.content))
      add(i, 'title', 'Change the title or the content.');
    if (c.action === 'link' || c.action === 'unlink') {
      if (!c.links || c.links.length === 0 || !c.links.every(isUuid))
        add(i, 'links', 'Name the items to link or unlink by id.');
    } else if (c.links?.some((l) => !isUuid(l))) add(i, 'links', 'Must be item ids.');
  });
  return errors;
}

/** Parses the body into changes; a failure names the field and never quotes the input. */
export function parseChanges(input: unknown): Parsed[] {
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success)
    throw new ProblemError(
      'validation-failed',
      parsed.error.issues.map((i) => ({
        field: i.path.map(String).join('.') || 'request',
        message: 'Missing or not valid.',
      })),
    );
  const errors = checkShape(parsed.data.changes);
  if (errors.length > 0) throw new ProblemError('validation-failed', errors);
  return parsed.data.changes;
}

/**
 * BR2.1 and BR2.2: every named item must be an active item of this organisation; each existing
 * item's approved version is recorded and its real type replaces the given one; each create gets
 * its item id.
 */
async function prepare(
  trx: OrgTransaction,
  changes: Parsed[],
  newId: () => string,
): Promise<SandboxChange[]> {
  const ids = [
    ...new Set(
      changes.flatMap((c) => [
        ...(c.action === 'create' ? [] : [c.itemId ?? '']),
        ...(c.links ?? []),
      ]),
    ),
  ];
  const records = await KnowledgeGraphReader.getItems(trx, ids);
  const active = new Map<string, { type: string; versionId: string }>();
  for (const r of records)
    if ('type' in r && r.status === 'active')
      active.set(r.itemId, { type: r.type, versionId: r.versionId });
  const types = new Set(
    (await KnowledgeGraphReader.typeDefinitions(trx)).itemTypes.map((t) => t.typeKey),
  );

  const errors: FieldError[] = [];
  const out = changes.map((c, i): SandboxChange => {
    const bad = (field: string, message: string) =>
      errors.push({ field: `changes.${i}.${field}`, message });
    for (const l of c.links ?? []) if (!active.has(l)) bad('links', 'Must be an existing item.');
    const { owners, ...rest } = c;
    if (c.action === 'create') {
      if (!types.has(c.typeKey)) bad('typeKey', 'Not an item type of this organisation.');
      // A create has no existing item: any itemId in the input is dropped.
      return { ...rest, itemId: undefined, ...(owners ? { owners } : {}), newItemId: newId() };
    }
    const item = active.get(c.itemId ?? '');
    if (!item) {
      bad('itemId', 'Must be an existing, unarchived item.');
      return rest;
    }
    return { ...rest, typeKey: item.type, baseVersionId: item.versionId };
  });
  if (errors.length > 0) throw new ProblemError('validation-failed', errors);
  return out;
}

export function createSandboxCreator(deps: SandboxDeps) {
  const newId = deps.newId ?? randomUUID;

  return async function createSandbox(
    principal: Principal,
    input: unknown,
  ): Promise<SandboxSession> {
    const actorRole = requireSandboxUser(principal);
    const parsed = parseChanges(input);
    const changes = await withOrganisation(
      deps.db,
      principal.organisationId,
      (trx) => prepare(trx, parsed, newId),
      { readOnly: true },
    );
    const sandboxId = newId();
    const assessment = await deps.assessment.assess({
      organisationId: principal.organisationId,
      subject: 'sandbox',
      subjectId: sandboxId,
      actorRole,
      changes: changes.map(({ action, itemId, typeKey, title, content, links }) => ({
        action,
        typeKey,
        ...(itemId ? { itemId } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(content !== undefined ? { content } : {}),
        ...(links ? { links } : {}),
      })),
    });
    const session = await withOrganisation(deps.db, principal.organisationId, (trx) =>
      insertSandbox(trx, {
        sandboxId,
        userId: principal.id,
        actorRole,
        changes,
        assessment,
        now: deps.now(),
      }),
    );
    deps.metrics.created.inc();
    deps.log({
      msg: 'sandbox created',
      organisationId: principal.organisationId,
      sandboxId,
      changes: changes.length,
      status: assessment.status,
    });
    return session;
  };
}
