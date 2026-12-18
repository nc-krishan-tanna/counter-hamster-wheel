import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { createDailyCheck } from '../../src/freshness/index.ts';
import { createFreshnessMetrics } from '../../src/freshness/metrics.ts';
import { createNotify } from '../../src/notifications/index.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

/**
 * NFR14.1, NFR14.3 (security design): every U7 route, job, email kind and table, acting as
 * organisation B (Globex) on organisation A's (Acme) notices, preferences and items, gets nothing
 * back and changes nothing.
 */
describe('U7 organisations kept apart', () => {
  let f: U2Api;
  let globex: string;
  let item: ItemFixture;
  let notice: string;
  let before: unknown;

  beforeAll(async () => {
    f = await u2Api();
    globex = await f.ownerCookie('globex');
    item = await insertApprovedItem(f.t, f.s.acme, {
      title: 'Acme zeppelin rule',
      owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
    });
    await f.su(
      `UPDATE items SET last_reviewed_at = now() - interval '400 days' WHERE item_id = $1`,
      [item.itemId],
    );
    notice = (
      await f.su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id)
         VALUES ($1, $2, 'item-stale', 'item', $3) RETURNING notification_id`,
        [f.s.acme.organisationId, f.s.acme.ownerId, item.itemId],
      )
    ).rows[0]?.notification_id as string;
    await f.su(
      `INSERT INTO notification_preferences (organisation_id, user_id, kind, email) VALUES ($1, $2, 'item-stale', false)`,
      [f.s.acme.organisationId, f.s.acme.ownerId],
    );
  });
  beforeEach(async () => {
    before = await snapshot();
  });
  afterAll(() => f.close());

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT json_agg(n ORDER BY notification_id)::text FROM notifications n WHERE organisation_id = $1) AS notices,
                (SELECT json_agg(p ORDER BY kind)::text FROM notification_preferences p WHERE organisation_id = $1) AS prefs,
                (SELECT last_reviewed_at::text FROM items WHERE item_id = $2) AS reviewed,
                (SELECT count(*) FROM review_confirmations WHERE organisation_id = $1) AS confirmations,
                (SELECT count(*) FROM reminder_log WHERE organisation_id = $1) AS reminders,
                (SELECT count(*) FROM freshness_runs WHERE organisation_id = $1) AS runs`,
        [f.s.acme.organisationId, item.itemId],
      )
    ).rows[0];
  const unchanged = async () => expect(await snapshot()).toEqual(before);
  const asGlobex = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      org: 'globex',
      cookie: globex,
      ...(body !== undefined ? { body } : {}),
    });

  it('isolation: GET /v1/notifications', async () => {
    const res = await asGlobex('GET', '/v1/notifications');
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain(notice);
    await unchanged();
  });

  it('isolation: POST /v1/notifications/{notificationId}/read', async () => {
    expect((await asGlobex('POST', `/v1/notifications/${notice}/read`)).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /v1/notification-preferences', async () => {
    const res = await asGlobex('GET', '/v1/notification-preferences');
    // Globex's owner sees their own default, not Acme's owner's switch.
    expect(res.json()).toMatchObject({
      preferences: expect.arrayContaining([{ kind: 'item-stale', email: true, chat: true }]),
    });
    await unchanged();
  });

  it('isolation: PUT /v1/notification-preferences', async () => {
    const res = await asGlobex('PUT', '/v1/notification-preferences', {
      preferences: [{ kind: 'item-stale', email: true }],
    });
    expect(res.statusCode, res.body).toBe(200);
    await unchanged();
    await f.su('DELETE FROM notification_preferences WHERE organisation_id = $1', [
      f.s.globex.organisationId,
    ]);
  });

  it('isolation: GET /v1/me/items/attention', async () => {
    const res = await asGlobex('GET', '/v1/me/items/attention');
    expect(res.json()).toEqual({ entries: [], upToDate: true, leftOut: 0 });
    await unchanged();
  });

  it('isolation: POST /v1/items/{itemId}/confirmations', async () => {
    expect((await asGlobex('POST', `/v1/items/${item.itemId}/confirmations`)).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /internal/emails/notification/{subjectId}', async () => {
    const res = await f.call({
      url: `/internal/emails/notification/${notice}`,
      host: 'api:3000',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.s.globex.organisationId },
    });
    expect(res.statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: job freshness.daily-check', async () => {
    // Globex's run reminds nobody about Acme's stale item and writes nothing of Acme's.
    const runDate = new Date().toISOString().slice(0, 10);
    await createDailyCheck({
      db: f.db,
      queue: f.deps.queue,
      notify: createNotify({ queue: f.deps.queue }),
      metrics: createFreshnessMetrics(new Registry()),
      log: () => undefined,
    })({
      organisationId: f.s.globex.organisationId,
      payload: { runDate },
      idempotencyKey: `freshness:${runDate}`,
    });
    await unchanged();
    expect(
      (
        await f.su(`SELECT 1 FROM notifications WHERE subject_id = $1 AND organisation_id = $2`, [
          item.itemId,
          f.s.globex.organisationId,
        ])
      ).rows,
    ).toEqual([]);
  });

  // Literal names: scripts/check-isolation.ts reads them from this file's text.
  for (const [name, table] of [
    ['isolation: table notifications', 'notifications'],
    ['isolation: table notification_preferences', 'notification_preferences'],
    ['isolation: table reminder_log', 'reminder_log'],
    ['isolation: table freshness_runs', 'freshness_runs'],
  ] as const)
    it(name, async () => {
      await f.su(
        `INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count)
         SELECT organisation_id, item_id, current_date, last_reviewed_at, 1 FROM items WHERE item_id = $1
         ON CONFLICT DO NOTHING`,
        [item.itemId],
      );
      await f.su(
        `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete)
         VALUES ($1, current_date, 'first', now(), true) ON CONFLICT DO NOTHING`,
        [f.s.acme.organisationId],
      );
      const client = await f.t.pool('ce_api').connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.organisation_id', $1, true)", [
          f.s.globex.organisationId,
        ]);
        // B's own rows (its daily check above wrote a run row) may be there; A's never.
        const ofA = `WHERE organisation_id = '${f.s.acme.organisationId}'`;
        expect((await client.query(`SELECT 1 FROM ${table} ${ofA}`)).rows).toEqual([]);
        if (table === 'reminder_log') {
          // Insert-only for the api: writing a row of A's as B is refused by the policy.
          await expect(
            client.query(
              `INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count)
               VALUES ($1, $2, current_date - 1, now(), 1)`,
              [f.s.acme.organisationId, item.itemId],
            ),
          ).rejects.toThrow();
        } else
          expect(
            (await client.query(`UPDATE ${table} SET organisation_id = organisation_id ${ofA}`))
              .rowCount,
          ).toBe(0);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
});
