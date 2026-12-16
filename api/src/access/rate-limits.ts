/**
 * The limits table of the security design, kept in `rate_limit_counters` so every `api` copy
 * shares the counts (NFR4.1, NFR5.8). Keys are SHA-256 hashes of `<limit>:<value>`, never a plain
 * email. Each hit is one atomic upsert-and-read.
 * shortcut: fixed windows aligned to the epoch, so a lockout lasts until its window ends (at most
 * the window length) rather than exactly 15 minutes after the fifth failure; move to sliding
 * windows if people report surprise unlocks.
 */
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '../db/pool.ts';

export interface LimitRule {
  name: string;
  windowSeconds: number;
  max: number;
}

/** Security design, limits table. */
export const LIMITS = {
  passwordAccount: { name: 'password_account', windowSeconds: 900, max: 5 },
  passwordIp: { name: 'password_ip', windowSeconds: 900, max: 30 },
  totp: { name: 'totp', windowSeconds: 900, max: 5 },
  signup: { name: 'signup', windowSeconds: 3600, max: 5 },
  invitation: { name: 'invitation', windowSeconds: 86_400, max: 100 },
  reset: { name: 'reset', windowSeconds: 3600, max: 3 },
  // U4 (NFR5.7): connection tests per organisation; a save runs one, so it counts too.
  aiModelTest: { name: 'ai_model_test', windowSeconds: 60, max: 10 },
  // U5 (BR4.4, NFR5.2): live assessment previews per organisation.
  assessmentPreview: { name: 'assessment_preview', windowSeconds: 60, max: 30 },
  // U17 (NFR5.3): scenario runs per organisation; sandbox creation shares `assessmentPreview`.
  scenarioRun: { name: 'scenario_run', windowSeconds: 60, max: 10 },
  // U14 (NFR5.7): answers and conversation messages per organisation; search is not counted.
  askAnswer: { name: 'ask_answer', windowSeconds: 60, max: 60 },
  // U15 (SD4, NFR5.8): MCP read tool calls per agent account; `ask` counts in `askAnswer`.
  mcpRead: { name: 'mcp_read', windowSeconds: 60, max: 300 },
  // U6 (NFR5.x): per organisation, so one busy client cannot starve the rest.
  proposalRaise: { name: 'proposal_raise', windowSeconds: 60, max: 600 },
  draftWrite: { name: 'draft_write', windowSeconds: 60, max: 120 },
  proposalAct: { name: 'proposal_act', windowSeconds: 60, max: 300 },
  // U8 (security design, Push intake): pushes per client address, then per known token.
  connectorPushIp: { name: 'connector_push_ip', windowSeconds: 60, max: 600 },
  connectorPushToken: { name: 'connector_push_token', windowSeconds: 60, max: 60 },
  // U12 (NFR5.6, R-01): a hand-set-up kind (Slack) sends every event to one token.
  connectorPushTokenManual: { name: 'connector_push_token_manual', windowSeconds: 60, max: 600 },
  // U19 (NFR5.6, security design): sign-up address checks per client address, and logo uploads
  // per organisation.
  signupCheckIp: { name: 'signup_check_ip', windowSeconds: 60, max: 60 },
  logoUpload: { name: 'logo_upload', windowSeconds: 3600, max: 20 },
  // U8 (reliability design, per-kind breaker): passing failures per kind, current + previous window.
  connectorKindFailures: { name: 'connector_kind_failures', windowSeconds: 300, max: 20 },
} as const satisfies Record<string, LimitRule>;

export interface LimitResult {
  count: number;
  allowed: boolean;
  retryAfterSeconds: number;
}

const keyOf = (rule: LimitRule, value: string) =>
  createHash('sha256').update(`${rule.name}:${value.toLowerCase()}`).digest('hex');

function windowOf(rule: LimitRule, now: Date) {
  const ms = rule.windowSeconds * 1000;
  const start = Math.floor(now.getTime() / ms) * ms;
  return {
    start: new Date(start),
    retryAfterSeconds: Math.ceil((start + ms - now.getTime()) / 1000),
  };
}

/** Counts one event and says whether it is within the limit. */
export async function hitLimit(
  db: Db,
  rule: LimitRule,
  value: string,
  now = new Date(),
): Promise<LimitResult> {
  const w = windowOf(rule, now);
  const { rows } = await sql<{ count: number }>`
    INSERT INTO rate_limit_counters (key, window_start, count) VALUES (${keyOf(rule, value)}, ${w.start}, 1)
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_counters.count + 1
    RETURNING count
  `.execute(db);
  const count = rows[0]?.count ?? 1;
  return { count, allowed: count <= rule.max, retryAfterSeconds: w.retryAfterSeconds };
}

/**
 * U8 breaker: the count of the window before the current one, so a burst straddling a window
 * boundary is still seen (reliability design, Counting).
 */
export async function previousWindowCount(
  db: Db,
  rule: LimitRule,
  value: string,
  now = new Date(),
): Promise<number> {
  const w = windowOf(rule, new Date(now.getTime() - rule.windowSeconds * 1000));
  const { rows } = await sql<{ count: number }>`
    SELECT count FROM rate_limit_counters WHERE key = ${keyOf(rule, value)} AND window_start = ${w.start}
  `.execute(db);
  return rows[0]?.count ?? 0;
}

/** U8 (security design, step 7): deletes counter rows whose window ended over an hour ago. */
export async function deleteOldCounters(db: Db, now = new Date()): Promise<number> {
  const { numAffectedRows } = await sql`
    DELETE FROM rate_limit_counters WHERE window_start < ${new Date(now.getTime() - 3_600_000)}::timestamptz - interval '1 day'
  `.execute(db);
  return Number(numAffectedRows ?? 0);
}

/** Reads the current count without adding to it: is the limit already reached? */
export async function peekLimit(
  db: Db,
  rule: LimitRule,
  value: string,
  now = new Date(),
): Promise<LimitResult> {
  const w = windowOf(rule, now);
  const { rows } = await sql<{ count: number }>`
    SELECT count FROM rate_limit_counters WHERE key = ${keyOf(rule, value)} AND window_start = ${w.start}
  `.execute(db);
  const count = rows[0]?.count ?? 0;
  return { count, allowed: count < rule.max, retryAfterSeconds: w.retryAfterSeconds };
}
