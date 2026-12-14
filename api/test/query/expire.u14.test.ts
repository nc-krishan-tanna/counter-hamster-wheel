import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type PgBoss from 'pg-boss';
import type { ServiceDeps } from '../../src/deps.ts';
import { createJobQueue, startBoss, type JobQueue } from '../../src/jobs/job-queue.ts';
import {
  CONVERSATION_EXPIRE,
  createConversationExpiry,
  startConversationExpiryTimer,
} from '../../src/query/index.ts';
import { DAY, T0, dataOf, itemUrl, u14Fixture, type AnswerData, type U14Fixture } from './setup.ts';

/**
 * U14 plan Step 20 (WF6; BR6.1; NFR6.2, NFR13.5; scalability and reliability design): the daily
 * `conversation.expire` job and the timer that enqueues it.
 */
describe('conversation expiry', () => {
  let f: U14Fixture;
  let boss: PgBoss;
  let queue: JobQueue;
  const timers: { stop(): void }[] = [];
  const at = (days: number) => new Date(T0.getTime() + days * DAY);

  beforeAll(async () => {
    f = await u14Fixture();
    boss = await startBoss(f.t.url('ce_api'), 2);
    queue = createJobQueue(boss);
    await f.item('acme', { title: 'Refund rule', content: 'Refunds are paid within 30 days.' });
  });
  afterAll(async () => {
    for (const t of timers) t.stop();
    await boss.stop({ graceful: false });
    await f.closeAll();
  });
  beforeEach(async () => {
    f.clock.now = new Date(T0);
    await f.su('DELETE FROM conversations');
    await f.su('DELETE FROM drafts');
    await f.su(`DELETE FROM pgboss.job WHERE name = $1`, [CONVERSATION_EXPIRE]);
    await f.removeModel();
    await f.configureModel('acme');
    f.script({
      'search-terms': () => ({ words: 'refund' }),
      classify: () => ({ kind: 'change' }),
      draft: (p) => ({
        kind: 'change',
        itemId: dataOf<AnswerData>(p).items[0]?.itemId,
        changes: { content: 'Refunds are paid within 14 days.' },
        reason: 'Faster refunds',
      }),
    });
  });

  const run = (org: 'acme' | 'globex', now: Date) =>
    createConversationExpiry({ db: f.db, registry: f.registry, now: () => now })({
      organisationId: f.orgId(org),
      payload: { organisationId: f.orgId(org), date: now.toISOString().slice(0, 10) },
    });
  const count = async (table: string) =>
    Number((await f.su(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n);
  /** `n` conversations of `org` with their last message at `when`. */
  const filler = (org: 'acme' | 'globex', n: number, when: Date) =>
    f.su(
      `INSERT INTO conversations (organisation_id, user_id, title, created_at, last_message_at)
       SELECT $1, $2, 'filler', $3, $3 FROM generate_series(1, $4)`,
      [f.orgId(org), f.s[org].ownerId, when, n],
    );
  const withDraft = async () => {
    const me = await f.person('acme', 'Contributor');
    const { conversation, messages } = await f
      .query()
      .startConversation(me, { text: 'The refund rule should be 14 days.' }, itemUrl);
    const out = await f
      .query()
      .postMessage(
        me,
        conversation.conversationId,
        { action: 'create-draft', respondsTo: messages[1]!.messageId },
        itemUrl,
      );
    return out.messages[0]!.draftId!;
  };
  const expiredTotal = async () => {
    const m = await f.registry.getSingleMetricAsString('ce_conversation_expired_total');
    return Number(/ce_conversation_expired_total (\d+)/.exec(m)?.[1] ?? 0);
  };

  it("deletes one organisation's expired conversations in batches of 200 and discards their drafts (BR6.1)", async () => {
    await withDraft();
    await filler('acme', 205, at(0));
    await filler('acme', 2, at(5)); // still live on day 8
    await filler('globex', 3, at(0));
    expect(await count('drafts')).toBe(1);
    const before = await expiredTotal();

    expect(await run('acme', at(8))).toEqual({ deleted: 206, draftsDiscarded: 1 });

    expect(await count('drafts')).toBe(0);
    const { rows } = await f.su(
      `SELECT organisation_id AS org, count(*)::int AS n FROM conversations GROUP BY 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.org, r.n]))).toEqual({
      [f.orgId('acme')]: 2,
      [f.orgId('globex')]: 3,
    });
    expect((await expiredTotal()) - before).toBe(206);
    // A rerun the same day deletes nothing more.
    expect(await run('acme', at(8))).toEqual({ deleted: 0, draftsDiscarded: 0 });
  });

  it('a draft already submitted is gone from drafts; its proposal is kept', async () => {
    const draftId = await withDraft();
    // U6 removes a draft when it is submitted as a proposal.
    await f.su(`DELETE FROM drafts WHERE draft_id = $1`, [draftId]);
    const proposals = await count('proposals');
    expect(await run('acme', at(8))).toEqual({ deleted: 1, draftsDiscarded: 0 });
    expect(await count('proposals')).toBe(proposals);
  });

  it('a shorter retention is used by the job (BR6.2)', async () => {
    await filler('acme', 1, at(0));
    await f.su(
      `INSERT INTO ask_settings (organisation_id, conversation_retention_days) VALUES ($1, 2)`,
      [f.orgId('acme')],
    );
    try {
      expect(await run('acme', at(3))).toEqual({ deleted: 1, draftsDiscarded: 0 });
    } finally {
      await f.su('DELETE FROM ask_settings');
    }
  });

  it('the timer enqueues one job per active organisation per day with key conversation.expire:<organisation>:<date>', async () => {
    const services = {
      db: f.db,
      sys: f.sys,
      queue,
      install: { installMode: 'self-hosted' },
      now: () => new Date(),
    } as unknown as ServiceDeps;
    const timer = (now: Date) => {
      const t = startConversationExpiryTimer({
        services,
        now: () => now,
        intervalMs: 3_600_000,
        runAtStart: false,
      });
      timers.push(t);
      return t;
    };
    const first = await timer(at(1)).tick();
    expect(first).toHaveLength(2);
    expect(await timer(new Date(at(1).getTime() + 600_000)).tick()).toEqual(first);
    const { rows } = await f.su(`SELECT data FROM pgboss.job WHERE name = $1`, [
      CONVERSATION_EXPIRE,
    ]);
    const date = at(1).toISOString().slice(0, 10);
    expect(
      rows
        .map((r) => r.data as { organisationId: string; payload: object; idempotencyKey: string })
        .map((d) => [d.idempotencyKey, d.payload])
        .sort(),
    ).toEqual(
      (['acme', 'globex'] as const)
        .map((o) => [
          `${CONVERSATION_EXPIRE}:${f.orgId(o)}:${date}`,
          { organisationId: f.orgId(o), date },
        ])
        .sort(),
    );
    // The next day is a new job.
    expect(await timer(at(2)).tick()).toHaveLength(2);
  });
});
