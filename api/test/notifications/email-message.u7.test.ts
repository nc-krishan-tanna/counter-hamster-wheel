import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { notificationEmail } from '../../src/notifications/index.ts';
import { u7Fixture, type U7Fixture } from './setup.ts';

const ORIGIN = 'https://acme.localhost';

/** W2 step 4 (BR2.3, BR2.4; NFR6.2): the email of one notification, read at send time. */
describe('notification email message', () => {
  let f: U7Fixture;
  let owner: string;
  let ownerEmail: string;
  let item: string;

  beforeAll(async () => {
    f = await u7Fixture();
    owner = f.s.acme.ownerId;
    ownerEmail = f.s.acme.ownerEmail;
    item = (await f.item('acme', { title: 'Refund rule', content: 'Secret refund content' }))
      .itemId;
  });
  afterAll(() => f.close());
  beforeEach(() => f.reset());

  const notice = (recipientId: string, kind: string, subjectRef: string) =>
    f.inOrg('acme', (trx) => f.notify.notify(trx, recipientId, kind, subjectRef));
  const message = (id: string) =>
    f.inOrg('acme', (trx) => notificationEmail(trx, id, { origin: ORIGIN }));

  it('names the item, says it needs review and links to it, and nothing else', async () => {
    const id = (await notice(owner, 'item-stale', `item:${item}`))!;
    const m = await message(id);
    expect(Object.keys(m!).sort()).toEqual(['subject', 'text', 'to', 'url']);
    expect(m!.to).toBe(ownerEmail);
    expect(m!.subject).toContain('Refund rule');
    expect(m!.subject).toContain('needs review');
    expect(m!.text).toContain(`${ORIGIN}/#/items/${item}`);
    expect(m!.text).not.toContain('Secret refund content');
    expect(m!.text).not.toMatch(/more in your inbox/);
  });

  it('ends with "and 2 more in your inbox" when two more reminders wait', async () => {
    const id = (await notice(owner, 'item-stale', `item:${item}`))!;
    await f.su('UPDATE notifications SET more_waiting = 2 WHERE notification_id = $1', [id]);
    expect((await message(id))!.text.trimEnd()).toMatch(/and 2 more in your inbox$/);
  });

  it('has its own text for an unowned item and for a support session (end time, no operator)', async () => {
    const unowned = (await notice(owner, 'item.unowned', `item:${item}`))!;
    const u = (await message(unowned))!;
    expect(u.subject).toContain('Refund rule');
    expect(u.text).toMatch(/no (active )?owner/);
    expect(u.text).toContain(`${ORIGIN}/#/items/${item}`);
    const session = await f.supportSession('acme');
    const { rows } = await f.su(
      `SELECT expires_at, operator_id FROM support_sessions WHERE support_session_id = $1`,
      [session],
    );
    const opened = (await notice(owner, 'support-session-opened', `support-session:${session}`))!;
    const s = (await message(opened))!;
    expect(s.subject).toMatch(/support session/i);
    expect(s.text).toContain(
      `${(rows[0]!.expires_at as Date).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    );
    expect(s.text).not.toContain(rows[0]!.operator_id as string);
    expect(s.text).not.toContain('Customer asked for help');
  });

  it('answers null when the notification is gone, the person is no longer active, or email was switched off since', async () => {
    expect(await message(randomUUID())).toBeNull();
    expect(await message('not-a-uuid')).toBeNull();
    const person = await f.addPerson('acme', 'Approver');
    const id = (await notice(person.id, 'item.unowned', `item:${item}`))!;
    expect(await message(id)).not.toBeNull();
    await f.su(
      `INSERT INTO notification_preferences (organisation_id, user_id, kind, email, updated_at) VALUES ($1, $2, 'item.unowned', false, now())`,
      [f.s.acme.organisationId, person.id],
    );
    expect(await message(id)).toBeNull();
    const other = (await notice(person.id, 'item-stale', `item:${item}`))!;
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [person.id]);
    expect(await message(other)).toBeNull();
    // Another organisation's lookup finds nothing.
    expect(
      await f.inOrg('globex', (trx) => notificationEmail(trx, other, { origin: ORIGIN })),
    ).toBeNull();
  });

  it("answers null for a service account's notice and for an item archived since", async () => {
    const bot = await f.serviceAccount('acme');
    expect(await message((await notice(bot, 'item.unowned', `item:${item}`))!)).toBeNull();
    const archived = await f.item('acme', { title: 'Old rule' });
    const id = (await notice(owner, 'item-stale', `item:${archived.itemId}`))!;
    // Archiving is a new version with status archived (U3 BR4.1).
    await f.version('acme', archived, { title: 'Old rule', status: 'archived' });
    expect(await message(id)).toBeNull();
  });
});
