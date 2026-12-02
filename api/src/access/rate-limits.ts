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
