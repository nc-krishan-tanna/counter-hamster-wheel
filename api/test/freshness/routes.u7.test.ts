import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';

const DAY = 86_400_000;

/** C1 `GET /me/items/attention`, `POST /items/{itemId}/confirmations` (W3, W4; NFR5.1 to NFR5.4). */
describe('freshness routes', () => {
  let f: U2Api;
  let owner: string;
  let contributor: string;
  let agent: string;
  let mine: ItemFixture;

  beforeAll(async () => {
    f = await u2Api();
    owner = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    agent = f.s.acme.agent.token;
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.su(`UPDATE items SET last_reviewed_at = now()`);
    mine = await insertApprovedItem(f.t, f.s.acme, {
      title: 'Refund rule',
      owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
    });
    await stale(mine);
  });

  /** Reviewed 400 days ago: stale whatever its review period. */
  const stale = (item: ItemFixture) =>
    f.su(`UPDATE items SET last_reviewed_at = now() - interval '400 days' WHERE item_id = $1`, [
      item.itemId,
    ]);
  const confirm = (itemId: string, o: { cookie?: string; token?: string }) =>
    f.call({ method: 'POST', url: `/v1/items/${itemId}/confirmations`, ...o });

  it('GET /me/items/attention lists the caller’s stale items, and "up to date" otherwise', async () => {
    const res = await f.call({ url: '/v1/me/items/attention', cookie: owner });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      entries: [{ itemId: mine.itemId, title: 'Refund rule', state: 'stale' }],
      upToDate: false,
      leftOut: 0,
    });
    expect(typeof (res.json() as { entries: { dueAt: unknown }[] }).entries[0]?.dueAt).toBe(
      'string',
    );
    expect((await f.call({ url: '/v1/me/items/attention', cookie: contributor })).json()).toEqual({
      entries: [],
      upToDate: true,
      leftOut: 0,
    });
  });

  it('GET /me/items/attention refuses a service account with 403', async () => {
    expect((await f.call({ url: '/v1/me/items/attention', token: agent })).statusCode).toBe(403);
  });

  it('POST /items/{itemId}/confirmations answers 201 with the new lastReviewedAt and due date', async () => {
    const before = Date.now();
    const res = await confirm(mine.itemId, { cookie: owner });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json() as { itemId: string; lastReviewedAt: string; dueAt: string };
    expect(body.itemId).toBe(mine.itemId);
    expect(Date.parse(body.lastReviewedAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(body.dueAt)).toBeGreaterThan(Date.parse(body.lastReviewedAt) + DAY);
    expect((await f.call({ url: '/v1/me/items/attention', cookie: owner })).json()).toMatchObject({
      upToDate: true,
    });
  });

  it('answers 404 for an unknown, malformed or archived item', async () => {
    const archived = await insertApprovedItem(f.t, f.s.acme, {
      owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
    });
    // Versions are insert-only: archive through a new archived version, as U3 does.
    await f.su(
      `WITH p AS (
         INSERT INTO proposals
         SELECT (jsonb_populate_record(null::proposals, to_jsonb(o) || jsonb_build_object(
                  'proposal_id', gen_random_uuid(), 'idempotency_key', gen_random_uuid()::text))).*
           FROM proposals o WHERE o.proposal_id = $3
         RETURNING proposal_id),
       v AS (
         INSERT INTO item_versions
         SELECT (jsonb_populate_record(null::item_versions, to_jsonb(o) || jsonb_build_object(
                  'version_id', gen_random_uuid(), 'version_number', o.version_number + 1,
                  'status', 'archived', 'proposal_id', (SELECT proposal_id FROM p)))).*
           FROM item_versions o WHERE o.version_id = $2
         RETURNING version_id)
       UPDATE items SET status = 'archived', current_version_id = (SELECT version_id FROM v)
        WHERE item_id = $1`,
      [archived.itemId, archived.versionId, archived.proposalId],
    );
    for (const id of [randomUUID(), 'not-a-uuid', archived.itemId])
      expect((await confirm(id, { cookie: owner })).statusCode, id).toBe(404);
  });

  it('answers 403 for a non-owner, a Reader and a service account', async () => {
    expect((await confirm(mine.itemId, { cookie: contributor })).statusCode).toBe(403);
    expect((await confirm(mine.itemId, { token: agent })).statusCode).toBe(403);
    const readers = await insertApprovedItem(f.t, f.s.acme, {
      owners: [{ kind: 'user', ref_id: f.s.acme.contributorId }],
    });
    await f.su(`UPDATE "user" SET role = 'Reader' WHERE id = $1`, [f.s.acme.contributorId]);
    try {
      expect((await confirm(readers.itemId, { cookie: contributor })).statusCode).toBe(403);
    } finally {
      await f.su(`UPDATE "user" SET role = 'Contributor' WHERE id = $1`, [f.s.acme.contributorId]);
    }
  });
});
