/**
 * Sandbox store (entities.md SandboxSession, ScenarioRun; BR1.2, BR2.5, NFR14.1). Every statement
 * runs in the caller's `withOrganisation` transaction, so row-level security keeps it to that
 * organisation; values are always parameters. The clock is passed in, never read here.
 */
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { Assessment } from '../impact-assessment/index.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import {
  SIM_LIMITS,
  type Citation,
  type SandboxChange,
  type SandboxRole,
  type SandboxSession,
  type ScenarioRun,
} from './types.ts';

const sessionColumns = [
  'sandbox_id',
  'user_id',
  'actor_role',
  'changes',
  'assessment',
  'created_at',
  'last_used_at',
  'expires_at',
] as const;

interface SessionRow {
  sandbox_id: string;
  user_id: string;
  actor_role: SandboxRole;
  changes: unknown[];
  assessment: Record<string, unknown>;
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
}

const toSession = (r: SessionRow): SandboxSession => ({
  sandboxId: r.sandbox_id,
  userId: r.user_id,
  actorRole: r.actor_role,
  changes: r.changes as SandboxChange[],
  // JSON keeps dates as text; U5's result has one.
  assessment: {
    ...(r.assessment as unknown as Assessment),
    assessedAt: new Date(r.assessment.assessedAt as string),
  },
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  expiresAt: r.expires_at,
});

const expiryOf = (now: Date) => new Date(now.getTime() + SIM_LIMITS.lifetimeMs);

export interface NewSandbox {
  sandboxId: string;
  userId: string;
  actorRole: SandboxRole;
  changes: SandboxChange[];
  assessment: Assessment;
  now: Date;
}

export async function insertSandbox(trx: OrgTransaction, s: NewSandbox): Promise<SandboxSession> {
  const row = await trx
    .insertInto('sandbox_sessions')
    .values({
      sandbox_id: s.sandboxId,
      organisation_id: currentOrganisation(),
      user_id: s.userId,
      actor_role: s.actorRole,
      changes: JSON.stringify(s.changes),
      assessment: JSON.stringify(s.assessment),
      created_at: s.now,
      last_used_at: s.now,
      expires_at: expiryOf(s.now),
    })
    .returning(sessionColumns)
    .executeTakeFirstOrThrow();
  return toSession(row as SessionRow);
}

/**
 * Opens a sandbox for its creator and counts the use: one statement that finds it (creator only,
 * not expired) and moves its expiry to 24 hours from `now`. No row means "not found" for every
 * reason alike, so nothing says that it exists (BR1.2).
 */
export async function openSandbox(
  trx: OrgTransaction,
  sandboxId: string,
  userId: string,
  now: Date,
): Promise<SandboxSession | undefined> {
  const row = await trx
    .updateTable('sandbox_sessions')
    .set({ last_used_at: now, expires_at: expiryOf(now) })
    .where('sandbox_id', '=', sandboxId)
    .where('user_id', '=', userId)
    .where('expires_at', '>', now)
    .returning(sessionColumns)
    .executeTakeFirst();
  return row && toSession(row as SessionRow);
}

/** Removes the sandbox; its runs go with it (cascade). */
export async function deleteSandbox(trx: OrgTransaction, sandboxId: string): Promise<boolean> {
  const r = await trx
    .deleteFrom('sandbox_sessions')
    .where('sandbox_id', '=', sandboxId)
    .executeTakeFirst();
  return Number(r.numDeletedRows) > 0;
}

/** BR2.5: one idempotent statement for the organisation the transaction is set to. */
export async function deleteExpiredSandboxes(trx: OrgTransaction, now: Date): Promise<number> {
  const r = await trx
    .deleteFrom('sandbox_sessions')
    .where('expires_at', '<=', now)
    .executeTakeFirst();
  return Number(r.numDeletedRows);
}

export interface NewScenarioRun {
  sandboxId: string;
  processItemId: string;
  prompt: string;
  status: 'complete' | 'unavailable';
  walkthrough?: string;
  citations: Citation[];
  citationsDropped: number;
  now: Date;
}

const runColumns = [
  'scenario_run_id',
  'sandbox_id',
  'process_item_id',
  'prompt',
  'status',
  'walkthrough',
  'citations',
  'citations_dropped',
  'ran_at',
] as const;

interface RunRow {
  scenario_run_id: string;
  sandbox_id: string;
  process_item_id: string;
  prompt: string;
  status: 'complete' | 'unavailable';
  walkthrough: string | null;
  citations: unknown[];
  citations_dropped: number;
  ran_at: Date;
}

const toRun = (r: RunRow): ScenarioRun => ({
  scenarioRunId: r.scenario_run_id,
  sandboxId: r.sandbox_id,
  processItemId: r.process_item_id,
  prompt: r.prompt,
  status: r.status,
  ...(r.walkthrough !== null ? { walkthrough: r.walkthrough } : {}),
  citations: r.citations as Citation[],
  citationsDropped: r.citations_dropped,
  ranAt: r.ran_at,
});

export async function insertScenarioRun(
  trx: OrgTransaction,
  run: NewScenarioRun,
): Promise<ScenarioRun> {
  const row = await trx
    .insertInto('scenario_runs')
    .values({
      sandbox_id: run.sandboxId,
      organisation_id: currentOrganisation(),
      process_item_id: run.processItemId,
      prompt: run.prompt,
      status: run.status,
      walkthrough: run.walkthrough ?? null,
      citations: JSON.stringify(run.citations),
      citations_dropped: run.citationsDropped,
      ran_at: run.now,
    })
    .returning(runColumns)
    .executeTakeFirstOrThrow();
  return toRun(row as RunRow);
}

export async function runsOf(trx: OrgTransaction, sandboxId: string): Promise<ScenarioRun[]> {
  const rows = await trx
    .selectFrom('scenario_runs')
    .select(runColumns)
    .where('sandbox_id', '=', sandboxId)
    .orderBy('ran_at')
    .execute();
  return rows.map((r) => toRun(r as RunRow));
}
