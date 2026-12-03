import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ServiceDeps } from '../../src/deps.ts';
import { handleUserDeactivated } from '../../src/knowledge-graph/index.ts';
import { openSupportSession } from '../../src/tenancy/index.ts';
import { u7Fixture, type U7Fixture } from './setup.ts';

/** C7 `Notify` (BR2.1, BR2.2; NFR5.5; NFR design Q1, Q2) and its two existing call sites. */
describe('Notify', () => {
  let f: U7Fixture;
  let owner: string;
  let item: string;

  beforeAll(async () => {
    f = await u7Fixture();
    owner = f.s.acme.ownerId;
    item = (await f.item('acme', { title: 'Refund rule' })).itemId;
  });
  afterAll(() => f.close());
  beforeEach(() => f.reset());

  const notify = (
    recipientId: string,
    kind: string,
    subjectRef: string,
    org: 'acme' | 'globex' = 'acme',
  ) => f.inOrg(org, (trx) => f.notify.notify(trx, recipientId, kind, subjectRef));

  it('writes each of the three kinds for an active recipient and a subject of this organisation', async () => {
    const session = await f.supportSession('acme');
    expect(await notify(owner, 'item-stale', `item:${item}`)).toMatch(/^[0-9a-f-]{36}$/);
    await notify(owner, 'item.unowned', `item:${item}`);
    await notify(owner, 'support-session-opened', `support-session:${session}`);
    expect((await f.notifications()).map((n) => [n.kind, n.subjectType, n.subjectId])).toEqual([
      ['item-stale', 'item', item],
      ['item.unowned', 'item', item],
      ['support-session-opened', 'support-session', session],
    ]);
  });

  it("refuses organisation B's recipient, item or support session, an archived item, an unknown kind and a malformed subject, writing nothing", async () => {
    const theirItem = (await f.item('globex')).itemId;
    const theirSession = await f.supportSession('globex');
    const archived = (await f.item('acme', { status: 'archived' })).itemId;
    await expect(notify(f.s.globex.ownerId, 'item-stale', `item:${item}`)).rejects.toThrow();
    await expect(notify(owner, 'item-stale', `item:${theirItem}`)).rejects.toThrow();
    await expect(
      notify(owner, 'support-session-opened', `support-session:${theirSession}`),
    ).rejects.toThrow();
    await expect(notify(owner, 'item-stale', `item:${archived}`)).rejects.toThrow();
    await expect(notify(owner, 'proposal-raised', `item:${item}`)).rejects.toMatchObject({
      code: 'invalid-notification',
    });
    for (const bad of [item, `item:not-a-uuid`, `proposal:${item}`, `item:${randomUUID()}`])
      await expect(notify(owner, 'item-stale', bad)).rejects.toThrow();
    expect(await f.notifications()).toEqual([]);
    expect(await f.jobs('email.send')).toEqual([]);
  });

  it('writes nothing and queues no email for a same-day repeat', async () => {
    const first = await notify(owner, 'item.unowned', `item:${item}`);
    expect(await notify(owner, 'item.unowned', `item:${item}`)).toBeUndefined();
    expect((await f.notifications()).map((n) => n.notificationId)).toEqual([first]);
    expect(await f.jobs('email.send')).toHaveLength(1);
  });

  it('queues email.send { kind: notification } with the notice in the same transaction', async () => {
    const id = await notify(owner, 'item.unowned', `item:${item}`);
    expect(await f.jobs('email.send')).toEqual([
      { organisationId: f.s.acme.organisationId, payload: { kind: 'notification', subjectId: id } },
    ]);
    expect((await f.notifications())[0]!.emailQueued).toBe(true);
    // A caller that rolls back leaves neither the notice nor the job.
    await expect(
      f.inOrg('acme', async (trx) => {
        await f.notify.notify(trx, owner, 'item.unowned', `item:${(await f.item('acme')).itemId}`);
        throw new Error('caller failed');
      }),
    ).rejects.toThrow('caller failed');
    expect(await f.notifications()).toHaveLength(1);
    expect(await f.jobs('email.send')).toHaveLength(1);
  });

  it('gives the inbox entry only when email is off for that kind, and to a service account', async () => {
    await f.su(
      `INSERT INTO notification_preferences (organisation_id, user_id, kind, email, updated_at) VALUES ($1, $2, 'item.unowned', false, now())`,
      [f.s.acme.organisationId, owner],
    );
    await notify(owner, 'item.unowned', `item:${item}`);
    const bot = await f.serviceAccount('acme');
    await notify(bot, 'item.unowned', `item:${item}`);
    expect((await f.notifications()).map((n) => [n.recipientId, n.emailQueued])).toEqual([
      [owner, false],
      [bot, false],
    ]);
    expect(await f.jobs('email.send')).toEqual([]);
  });

  it('refuses a deactivated person or service account as recipient (BR2.1)', async () => {
    const gone = await f.addPerson('acme', 'Approver');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const revoked = await f.serviceAccount('acme', 'deactivated');
    await expect(notify(gone.id, 'item.unowned', `item:${item}`)).rejects.toThrow();
    await expect(notify(revoked, 'item.unowned', `item:${item}`)).rejects.toThrow();
    expect(await f.notifications()).toEqual([]);
  });

  it('queues no email for item-stale at notify time (the run queues them with the cap)', async () => {
    await notify(owner, 'item-stale', `item:${item}`);
    expect((await f.notifications())[0]!.emailQueued).toBe(false);
    expect(await f.jobs('email.send')).toEqual([]);
  });

  describe('call sites with the real Notify', () => {
    const admins = async () =>
      (
        await f.su(
          `SELECT id FROM "user" WHERE organisation_id = $1 AND role = 'Admin' AND status = 'active' ORDER BY id`,
          [f.s.acme.organisationId],
        )
      ).rows.map((r) => r.id as string);
    const approvers = async () =>
      (
        await f.su(
          `SELECT id FROM "user" WHERE organisation_id = $1 AND role IN ('Approver', 'Admin') AND status = 'active' ORDER BY id`,
          [f.s.acme.organisationId],
        )
      ).rows.map((r) => r.id as string);

    it("U2's support-session opening writes an inbox entry and an email for each Admin", async () => {
      const deps = {
        db: f.db,
        sys: f.sys,
        queue: f.queue,
        notify: f.notify,
        install: { installMode: 'hosted' },
        now: () => new Date(),
      } as unknown as ServiceDeps;
      const operatorId = await f.addOperator();
      const session = await openSupportSession(
        deps,
        operatorId,
        f.s.acme.organisationId,
        'Customer asked for help',
      );
      const written = await f.notifications({ subjectId: session.supportSessionId });
      expect(written.map((n) => n.recipientId).sort()).toEqual(await admins());
      expect(written.every((n) => n.kind === 'support-session-opened' && n.emailQueued)).toBe(true);
      expect(await f.jobs('email.send')).toHaveLength(written.length);
    });

    it("U3's user.deactivated handler notifies the Approvers once, even when the job is retried", async () => {
      const leaving = await f.addPerson('acme', 'Contributor');
      const group = await f.group('acme', [leaving.id]);
      const owned = (await f.item('acme', { owners: [{ kind: 'group', ref_id: group }] })).itemId;
      await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [leaving.id]);
      const job = { organisationId: f.s.acme.organisationId, payload: { userId: leaving.id } };
      await handleUserDeactivated({ db: f.db, notify: f.notify }, job);
      await handleUserDeactivated({ db: f.db, notify: f.notify }, job);
      const written = await f.notifications({ subjectId: owned });
      expect(written.map((n) => n.recipientId).sort()).toEqual(await approvers());
      expect(written.every((n) => n.kind === 'item.unowned')).toBe(true);
    });
  });
});
