import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

/** U16: every kind also has a chat switch (on by default), and U16 adds the chat-app-failing kind. */
const withChat = <T extends { kind: string; email: boolean }>(rows: T[]) => [
  ...rows.map((r) => ({ ...r, chat: true })),
  { kind: 'chat-app-failing', email: true, chat: true },
];

/** C1 tag `notifications` (NFR5.1 to NFR5.4; security design, Who may call what). */
describe('notification routes', () => {
  let f: U2Api;
  let owner: string;
  let contributor: string;
  let agent: string;
  let item: ItemFixture;

  beforeAll(async () => {
    f = await u2Api();
    owner = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    agent = f.s.acme.agent.token;
    item = await insertApprovedItem(f.t, f.s.acme, { title: 'Refund rule' });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.su('DELETE FROM notifications');
    await f.su('DELETE FROM notification_preferences');
  });

  /** A notice for the recipient, `minutesAgo` old (distinct days keep the same-day key apart). */
  const notice = async (recipientId: string, daysAgo = 0) =>
    (
      await f.su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id, created_at, created_on)
         VALUES ($1, $2, 'item-stale', 'item', $3, now() - $4 * interval '1 day', (now() - $4 * interval '1 day')::date)
         RETURNING notification_id`,
        [f.s.acme.organisationId, recipientId, item.itemId, daysAgo],
      )
    ).rows[0]?.notification_id as string;

  it('answers 401 without a credential on every route', async () => {
    for (const [method, url, body] of [
      ['GET', '/v1/notifications'],
      ['POST', `/v1/notifications/${randomUUID()}/read`],
      ['GET', '/v1/notification-preferences'],
      [
        'PUT',
        '/v1/notification-preferences',
        { preferences: [{ kind: 'item-stale', email: false }] },
      ],
      ['GET', '/v1/me/items/attention'],
      ['POST', `/v1/items/${item.itemId}/confirmations`],
    ] as const) {
      const res = await f.call({ method, url, ...(body ? { body } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("GET /notifications lists the caller's notices only, newest first, with a cursor", async () => {
    const older = await notice(f.s.acme.ownerId, 2);
    const newer = await notice(f.s.acme.ownerId, 1);
    await notice(f.s.acme.contributorId);
    const first = await f.call({ url: '/v1/notifications?limit=1', cookie: owner });
    expect(first.statusCode, first.body).toBe(200);
    const page = first.json() as {
      notifications: { notificationId: string }[];
      nextCursor: string;
    };
    expect(page.notifications.map((n) => n.notificationId)).toEqual([newer]);
    expect(page.notifications[0]).toMatchObject({
      kind: 'item-stale',
      subjectType: 'item',
      subjectId: item.itemId,
      read: false,
    });
    const second = await f.call({
      url: `/v1/notifications?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`,
      cookie: owner,
    });
    expect(second.json()).toMatchObject({
      notifications: [{ notificationId: older }],
      nextCursor: null,
    });
  });

  it('POST /notifications/{id}/read marks the caller’s notice read; another person’s or a bad id is 404', async () => {
    const mine = await notice(f.s.acme.ownerId);
    const theirs = await notice(f.s.acme.contributorId);
    const read = await f.call({
      method: 'POST',
      url: `/v1/notifications/${mine}/read`,
      cookie: owner,
    });
    expect(read.statusCode, read.body).toBe(204);
    expect((await f.call({ url: '/v1/notifications', cookie: owner })).json()).toMatchObject({
      notifications: [{ notificationId: mine, read: true }],
    });
    for (const id of [theirs, randomUUID(), 'not-a-uuid']) {
      const res = await f.call({
        method: 'POST',
        url: `/v1/notifications/${id}/read`,
        cookie: owner,
      });
      expect(res.statusCode, id).toBe(404);
    }
  });

  it('a service account lists and marks its own notices', async () => {
    const mine = await notice(f.s.acme.agent.serviceAccountId);
    const list = await f.call({ url: '/v1/notifications', token: agent });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toMatchObject({ notifications: [{ notificationId: mine }] });
    const read = await f.call({
      method: 'POST',
      url: `/v1/notifications/${mine}/read`,
      token: agent,
    });
    expect(read.statusCode).toBe(204);
  });

  it('GET and PUT /notification-preferences read and switch email per kind', async () => {
    const before = await f.call({ url: '/v1/notification-preferences', cookie: contributor });
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json()).toEqual({
      preferences: withChat([
        { kind: 'item-stale', email: true },
        { kind: 'item.unowned', email: true },
        { kind: 'support-session-opened', email: true },
        // U8: on by default too (functional spec, U7 Notify changes).
        { kind: 'connection-failed', email: true },
        { kind: 'connection-recovered', email: true },
        { kind: 'upload-unreadable', email: true },
        { kind: 'extraction-waiting', email: true },
      ]),
      chatAvailable: expect.any(Boolean),
    });
    const put = await f.call({
      method: 'PUT',
      url: '/v1/notification-preferences',
      cookie: contributor,
      body: { preferences: [{ kind: 'item-stale', email: false }] },
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json()).toEqual({
      preferences: withChat([
        { kind: 'item-stale', email: false },
        { kind: 'item.unowned', email: true },
        { kind: 'support-session-opened', email: true },
        { kind: 'connection-failed', email: true },
        { kind: 'connection-recovered', email: true },
        { kind: 'upload-unreadable', email: true },
        { kind: 'extraction-waiting', email: true },
      ]),
      chatAvailable: expect.any(Boolean),
    });
    // Another person's preferences are untouched.
    expect(
      (await f.call({ url: '/v1/notification-preferences', cookie: owner })).json(),
    ).toMatchObject({
      preferences: expect.arrayContaining([{ kind: 'item-stale', email: true, chat: true }]),
    });
  });

  it('PUT /notification-preferences refuses an unknown kind, an unknown field or a repeated kind with 422', async () => {
    for (const body of [
      { preferences: [{ kind: 'item-archived', email: false }] },
      { preferences: [{ kind: 'item-stale', email: false, inbox: false }] },
      { preferences: [{ kind: 'item-stale', email: false }], web: false },
      {
        preferences: [
          { kind: 'item-stale', email: false },
          { kind: 'item-stale', email: true },
        ],
      },
      { preferences: [] },
    ]) {
      const res = await f.call({
        method: 'PUT',
        url: '/v1/notification-preferences',
        cookie: contributor,
        body,
      });
      expect(res.statusCode, JSON.stringify(body)).toBe(422);
    }
    expect((await f.su('SELECT 1 FROM notification_preferences')).rows).toEqual([]);
  });

  it('preferences refuse a service account with 403', async () => {
    expect((await f.call({ url: '/v1/notification-preferences', token: agent })).statusCode).toBe(
      403,
    );
    const put = await f.call({
      method: 'PUT',
      url: '/v1/notification-preferences',
      token: agent,
      body: { preferences: [{ kind: 'item-stale', email: false }] },
    });
    expect(put.statusCode).toBe(403);
  });

  it('GET /internal/emails/notification/{id} is refused on the public address and with a session', async () => {
    const id = await notice(f.s.acme.ownerId);
    const url = `/internal/emails/notification/${id}`;
    expect((await f.call({ url, cookie: owner })).statusCode).toBe(404);
    expect(
      (
        await f.call({
          url,
          token: SYSTEM_TOKENS.worker,
          headers: { 'x-organisation-id': f.s.acme.organisationId },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await f.call({
          url,
          host: 'api:3000',
          cookie: owner,
          headers: { 'x-organisation-id': f.s.acme.organisationId },
        })
      ).statusCode,
    ).not.toBe(200);
    const worker = await f.call({
      url,
      host: 'api:3000',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.s.acme.organisationId },
    });
    expect(worker.statusCode, worker.body).toBe(200);
    expect(Object.keys(worker.json() as object).sort()).toEqual(['subject', 'text', 'to']);
  });
});
