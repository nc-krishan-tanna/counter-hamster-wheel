import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getPreferences,
  insertNotification,
  listInbox,
  markRead,
  setPreferences,
} from '../../src/notifications/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** U16: every kind also has a chat switch (on by default), and U16 adds the chat-app-failing kind. */
const withChat = <T extends { kind: string; email: boolean }>(rows: T[]) => [
  ...rows.map((r) => ({ ...r, chat: true })),
  { kind: 'chat-app-failing', email: true, chat: true },
];

/** U7 Notification and NotificationPreference data access (BR2.1, BR2.5, BR2.6; NFR4.5; Q2). */
describe('notifications repository', () => {
  let f: U2Fixture;
  let owner: string;

  beforeAll(async () => {
    f = await u2Fixture();
    owner = f.s.acme.ownerId;
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.su('DELETE FROM notifications');
    await f.su('DELETE FROM notification_preferences');
  });

  const insert = (recipientId: string, subjectId = randomUUID()) =>
    f.inOrg('acme', (trx) =>
      insertNotification(trx, { recipientId, kind: 'item-stale', subjectType: 'item', subjectId }),
    );

  it('returns the new id, and nothing for a same-day repeat', async () => {
    const subject = randomUUID();
    const id = await insert(owner, subject);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await insert(owner, subject)).toBeUndefined();
    const { rows } = await f.su('SELECT count(*)::int AS n FROM notifications');
    expect(rows[0]!.n).toBe(1);
  });

  it("pages the caller's inbox newest first with a cursor, 50 by default and 200 at most", async () => {
    const other = await f.addPerson('acme');
    await insert(other.id);
    const ids: string[] = [];
    for (let i = 0; i < 53; i += 1) ids.push((await insert(owner))!);
    // Same insert order, distinct times.
    await f.su(
      `UPDATE notifications SET created_at = now() - (53 - n.i) * interval '1 second'
         FROM unnest($1::uuid[]) WITH ORDINALITY AS n(id, i) WHERE notification_id = n.id`,
      [ids],
    );
    const first = await f.inOrg('acme', (trx) => listInbox(trx, owner, {}));
    expect(first.notifications).toHaveLength(50);
    expect(first.notifications[0]!.notificationId).toBe(ids[52]);
    expect(first.notifications.every((n) => n.read === false)).toBe(true);
    const second = await f.inOrg('acme', (trx) =>
      listInbox(trx, owner, { cursor: first.nextCursor! }),
    );
    expect(second.notifications.map((n) => n.notificationId)).toEqual([ids[2], ids[1], ids[0]]);
    expect(second.nextCursor).toBeNull();
    const all = await f.inOrg('acme', (trx) => listInbox(trx, owner, { limit: 500 }));
    expect(all.notifications).toHaveLength(53);
    const theirs = await f.inOrg('acme', (trx) => listInbox(trx, other.id, {}));
    expect(theirs.notifications).toHaveLength(1);
  });

  it('marks read once, leaves a repeat as it was, and finds no one else’s notification', async () => {
    const id = (await insert(owner))!;
    expect(await f.inOrg('acme', (trx) => markRead(trx, owner, id))).toBe(true);
    const at = (await f.su('SELECT read_at FROM notifications WHERE notification_id = $1', [id]))
      .rows[0]!.read_at as Date;
    expect(at).toBeInstanceOf(Date);
    expect(await f.inOrg('acme', (trx) => markRead(trx, owner, id))).toBe(true);
    const again = (await f.su('SELECT read_at FROM notifications WHERE notification_id = $1', [id]))
      .rows[0]!.read_at as Date;
    expect(again.getTime()).toBe(at.getTime());
    const stranger = await f.addPerson('acme');
    expect(await f.inOrg('acme', (trx) => markRead(trx, stranger.id, id))).toBe(false);
    expect(await f.inOrg('acme', (trx) => markRead(trx, owner, randomUUID()))).toBe(false);
  });

  it('reads every kind as email on when no row exists, and upserts per kind', async () => {
    expect(await f.inOrg('acme', (trx) => getPreferences(trx, owner))).toEqual(
      withChat([
        { kind: 'item-stale', email: true },
        { kind: 'item.unowned', email: true },
        { kind: 'support-session-opened', email: true },
        // U8: on by default too (functional spec, U7 Notify changes).
        { kind: 'connection-failed', email: true },
        { kind: 'connection-recovered', email: true },
        { kind: 'upload-unreadable', email: true },
        { kind: 'extraction-waiting', email: true },
      ]),
    );
    await f.inOrg('acme', (trx) =>
      setPreferences(trx, owner, [{ kind: 'item-stale', email: false }]),
    );
    await f.inOrg('acme', (trx) =>
      setPreferences(trx, owner, [
        { kind: 'item-stale', email: false },
        { kind: 'item.unowned', email: false },
      ]),
    );
    await f.inOrg('acme', (trx) =>
      setPreferences(trx, owner, [{ kind: 'item.unowned', email: true }]),
    );
    expect(await f.inOrg('acme', (trx) => getPreferences(trx, owner))).toEqual(
      withChat([
        { kind: 'item-stale', email: false },
        { kind: 'item.unowned', email: true },
        { kind: 'support-session-opened', email: true },
        { kind: 'connection-failed', email: true },
        { kind: 'connection-recovered', email: true },
        { kind: 'upload-unreadable', email: true },
        { kind: 'extraction-waiting', email: true },
      ]),
    );
    const { rows } = await f.su('SELECT count(*)::int AS n FROM notification_preferences');
    expect(rows[0]!.n).toBe(2);
  });

  it('keeps notifications and preferences inside the organisation', async () => {
    await insert(owner);
    await f.inOrg('acme', (trx) =>
      setPreferences(trx, owner, [{ kind: 'item-stale', email: false }]),
    );
    const inGlobex = await f.inOrg('globex', (trx) => listInbox(trx, owner, {}));
    expect(inGlobex.notifications).toEqual([]);
    expect(
      (await f.inOrg('globex', (trx) => getPreferences(trx, owner))).every((p) => p.email),
    ).toBe(true);
  });
});
