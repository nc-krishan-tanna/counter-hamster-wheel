import { randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '@ce/db/ai-key-seal';
import type { Principal } from '../../src/access/principal.ts';
import { createChatAdmin, healthUpdate } from '../../src/chat/services.ts';
import { createPlatformChecker } from '../../src/chat/platform-check.ts';
import { queueReminderEmails } from '../../src/freshness/emails.ts';
import { createNotify } from '../../src/notifications/index.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';

const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);
const GOOD = { botToken: 'xoxb-good', signingSecret: 'sign-secret' };

/** Stand-in Slack Web API and Microsoft token endpoint (the real checker talks to these). */
async function platforms() {
  const calls: string[] = [];
  const app: FastifyInstance = Fastify();
  app.post('/slack/auth.test', async (request) => {
    calls.push('auth.test');
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (token === 'xoxb-good') return { ok: true, team_id: 'T-SLACK-1', team: 'Acme Slack' };
    if (token === 'xoxb-other') return { ok: true, team_id: 'T-SLACK-2', team: 'Other' };
    return { ok: false, error: 'invalid_auth' };
  });
  app.post('/ms/:tenant/oauth2/v2.0/token', async (request, reply) => {
    calls.push(`token:${(request.params as { tenant: string }).tenant}`);
    const form = new URLSearchParams(request.body as string);
    if (form.get('client_id') === 'app-good' && form.get('client_secret') === 'pw-good')
      return { access_token: 'ignored', expires_in: 3600 };
    reply.code(401);
    return { error: 'invalid_client', error_description: 'AADSTS7000215: bad secret' };
  });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, b, d) =>
    d(null, b),
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  return { app, calls, slackApiUrl: `${base}/slack`, microsoftLoginUrl: `${base}/ms` };
}

/** Step 5 (BR5.1 to BR5.7, BR6.1 to BR6.5): chat apps, health and chat notification publishing. */
describe('chat services', () => {
  let f: U7Fixture;
  let stand: Awaited<ReturnType<typeof platforms>>;
  let admin: Principal;
  let service: ReturnType<typeof createChatAdmin>;

  beforeAll(async () => {
    f = await u7Fixture();
    stand = await platforms();
    admin = { kind: 'user', id: f.s.acme.ownerId, role: 'Admin', organisationId: f.orgId('acme') };
    service = createChatAdmin({
      services: {
        db: f.db,
        sys: f.sys,
        queue: f.queue,
        notify: f.notify,
        now: () => new Date(),
      } as never,
      keyring: ring,
      checker: createPlatformChecker(stand),
    });
  });
  afterAll(async () => {
    await stand.app.close();
    await f.close();
  });
  beforeEach(async () => {
    await f.reset();
    await f.su(`DELETE FROM chat_identity_links`);
    await f.su(`DELETE FROM chat_workspace_links`);
    stand.calls.length = 0;
  });

  it('connects Slack: checks the keys with auth.test and takes the workspace id and name from it', async () => {
    const { chatWorkspace, created } = await service.connect(admin, {
      platform: 'slack',
      credentials: GOOD,
    });
    expect(created).toBe(true);
    expect(stand.calls).toEqual(['auth.test']);
    expect(chatWorkspace).toMatchObject({
      platform: 'slack',
      displayName: 'Acme Slack',
      status: 'active',
      credentialFieldsSet: ['botToken', 'signingSecret'],
    });
    const { rows } = await f.su(`SELECT external_workspace_id FROM chat_workspace_links`);
    expect(rows).toEqual([{ external_workspace_id: 'T-SLACK-1' }]);
    const activity = await f.su(`SELECT action FROM admin_activity WHERE action LIKE 'chat-app.%'`);
    expect(activity.rows).toEqual([{ action: 'chat-app.connected' }]);
  });

  it('refuses bad Slack keys with a field error and stores nothing', async () => {
    await expect(
      service.connect(admin, { platform: 'slack', credentials: { ...GOOD, botToken: 'nope' } }),
    ).rejects.toMatchObject({
      status: 422,
      errors: [expect.objectContaining({ field: 'credentials.botToken' })],
    });
    expect((await f.su(`SELECT 1 FROM chat_workspace_links`)).rows).toEqual([]);
  });

  it('connects Teams with a token request to the tenant and keeps the tenant id', async () => {
    const { chatWorkspace } = await service.connect(admin, {
      platform: 'teams',
      credentials: { appId: 'app-good', appPassword: 'pw-good', tenantId: 'tenant-1' },
    });
    expect(stand.calls).toEqual(['token:tenant-1']);
    expect(chatWorkspace).toMatchObject({ platform: 'teams', displayName: 'Microsoft Teams' });
    const { rows } = await f.su(`SELECT external_workspace_id FROM chat_workspace_links`);
    expect(rows).toEqual([{ external_workspace_id: 'tenant-1' }]);
    await expect(
      service.connect(admin, {
        platform: 'teams',
        credentials: { appId: 'app-good', appPassword: 'wrong', tenantId: 'tenant-2' },
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('answers 409 for a workspace linked to another organisation, and 200 when this one already had it', async () => {
    await f.su(
      `INSERT INTO chat_workspace_links (organisation_id, platform, external_workspace_id, linked_by)
       VALUES ($1, 'slack', 'T-SLACK-1', $2)`,
      [f.orgId('globex'), f.s.globex.ownerId],
    );
    await expect(
      service.connect(admin, { platform: 'slack', credentials: GOOD }),
    ).rejects.toMatchObject({ status: 409, code: 'connection-conflict' });
    await f.su(`DELETE FROM chat_workspace_links`);
    const first = await service.connect(admin, { platform: 'slack', credentials: GOOD });
    const again = await service.connect(admin, { platform: 'slack', credentials: GOOD });
    expect(again.created).toBe(false);
    expect(again.chatWorkspace.chatWorkspaceLinkId).toBe(first.chatWorkspace.chatWorkspaceLinkId);
  });

  it('replaces keys keeping the link id, and refuses keys of another workspace', async () => {
    const { chatWorkspace } = await service.connect(admin, {
      platform: 'slack',
      credentials: GOOD,
    });
    const id = chatWorkspace.chatWorkspaceLinkId;
    await f.su(`UPDATE chat_workspace_links SET status = 'failing'`);
    const replaced = await service.replaceCredentials(admin, id, {
      botToken: 'xoxb-good',
      signingSecret: 'second-secret',
    });
    expect(replaced).toMatchObject({ chatWorkspaceLinkId: id, status: 'active' });
    await expect(
      service.replaceCredentials(admin, id, { botToken: 'xoxb-other', signingSecret: 'x' }),
    ).rejects.toMatchObject({ status: 422 });
    const activity = await f.su(
      `SELECT action FROM admin_activity WHERE subject_ref = $1 ORDER BY occurred_at`,
      [`chat-workspace:${id}`],
    );
    expect(activity.rows.map((r) => r.action)).toEqual([
      'chat-app.connected',
      'chat-app.keys-replaced',
    ]);
  });

  it('removes a link and clears its identities, Admin only, not found for others', async () => {
    const { chatWorkspace } = await service.connect(admin, {
      platform: 'slack',
      credentials: GOOD,
    });
    const id = chatWorkspace.chatWorkspaceLinkId;
    await f.su(
      `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email)
       VALUES ($1, $2, 'U1', 'a@x.example')`,
      [f.orgId('acme'), id],
    );
    const contributor: Principal = { ...admin, id: f.s.acme.contributorId, role: 'Contributor' };
    await expect(service.remove(contributor, id)).rejects.toMatchObject({ status: 403 });
    const globexAdmin: Principal = {
      ...admin,
      id: f.s.globex.ownerId,
      organisationId: f.orgId('globex'),
    };
    await expect(service.remove(globexAdmin, id)).rejects.toMatchObject({ status: 404 });
    await service.remove(admin, id);
    expect((await f.su(`SELECT 1 FROM chat_identity_links`)).rows).toEqual([]);
    expect((await service.list(admin)).chatWorkspaces).toEqual([]);
  });

  it('marks a link failing and tells every Admin once a day, and active again on success', async () => {
    const { chatWorkspace } = await service.connect(admin, {
      platform: 'slack',
      credentials: GOOD,
    });
    const id = chatWorkspace.chatWorkspaceLinkId;
    const deps = { db: f.db, notify: f.notify };
    await healthUpdate(deps, f.orgId('acme'), id, 'failing');
    await healthUpdate(deps, f.orgId('acme'), id, 'failing');
    const n = await f.notifications();
    expect(n.length).toBeGreaterThanOrEqual(1);
    expect(
      n.every((x) => x.kind === 'chat-app-failing' && x.subjectType === 'chat-workspace'),
    ).toBe(true);
    expect(new Set(n.map((x) => x.recipientId)).size).toBe(n.length);
    await healthUpdate(deps, f.orgId('acme'), id, 'active');
    expect((await f.su(`SELECT status FROM chat_workspace_links`)).rows).toEqual([
      { status: 'active' },
    ]);
    await expect(healthUpdate(deps, f.orgId('globex'), id, 'failing')).rejects.toMatchObject({
      status: 404,
    });
  });

  describe('chat notification publishing', () => {
    let linkId: string;
    let who: { id: string; email: string };
    let item: string;
    const notifyChat = () => createNotify({ queue: f.queue, chat: true });

    beforeEach(async () => {
      linkId = randomUUID();
      await f.su(
        `INSERT INTO chat_workspace_links (chat_workspace_link_id, organisation_id, platform, external_workspace_id, linked_by)
         VALUES ($1, $2, 'slack', $3, $4)`,
        [linkId, f.orgId('acme'), `T-${linkId}`, f.s.acme.ownerId],
      );
      who = await f.addPerson('acme', 'Contributor', `chat-${linkId}@acme.example`);
      item = (await f.item('acme', { title: 'Refund rule' })).itemId;
    });
    const giveReference = (email: string) =>
      f.su(
        `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email, dm_reference)
         VALUES ($1, $2, $3, $4, '{"channelId":"D1"}')`,
        [f.orgId('acme'), linkId, `U-${randomUUID()}`, email],
      );

    it('publishes notification.deliver with key chat:<id> when the person chose chat and has a reference', async () => {
      await giveReference(who.email);
      const id = await f.inOrg('acme', (trx) =>
        notifyChat().notify(trx, who.id, 'item.unowned', `item:${item}`),
      );
      expect(await f.jobs('notification.deliver')).toEqual([
        { organisationId: f.orgId('acme'), payload: { notificationId: id }, key: `chat:${id}` },
      ]);
    });

    it('publishes nothing without a reference, with the chat switch off, or with chat not switched on', async () => {
      await f.inOrg('acme', (trx) =>
        notifyChat().notify(trx, who.id, 'item.unowned', `item:${item}`),
      );
      await giveReference(who.email);
      await f.su(
        `INSERT INTO notification_preferences (organisation_id, user_id, kind, chat) VALUES ($1, $2, 'item.unowned', false)`,
        [f.orgId('acme'), who.id],
      );
      await f.inOrg('acme', (trx) =>
        notifyChat().notify(trx, who.id, 'item.unowned', `item:${item}`),
      );
      expect(await f.jobs('notification.deliver')).toEqual([]);
      await f.su(`DELETE FROM notification_preferences`);
      await f.su(`DELETE FROM notifications`);
      await f.inOrg('acme', (trx) =>
        createNotify({ queue: f.queue }).notify(trx, who.id, 'item.unowned', `item:${item}`),
      );
      expect(await f.jobs('notification.deliver')).toEqual([]);
    });

    it('publishes for a person who switched email off but chat on', async () => {
      await giveReference(who.email);
      await f.su(
        `INSERT INTO notification_preferences (organisation_id, user_id, kind, email, chat) VALUES ($1, $2, 'item.unowned', false, true)`,
        [f.orgId('acme'), who.id],
      );
      await f.inOrg('acme', (trx) =>
        notifyChat().notify(trx, who.id, 'item.unowned', `item:${item}`),
      );
      expect(await f.jobs('email.send')).toEqual([]);
      expect(await f.jobs('notification.deliver')).toHaveLength(1);
    });

    it('does the same for stale reminders next to their email, and not when chat is off', async () => {
      await giveReference(who.email);
      const { rows } = await f.su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id, run_date)
         VALUES ($1, $2, 'item-stale', 'item', $3, current_date) RETURNING notification_id`,
        [f.orgId('acme'), who.id, item],
      );
      const id = rows[0]!.notification_id as string;
      const today = new Date().toISOString().slice(0, 10);
      await queueReminderEmails({ db: f.db, queue: f.queue }, f.orgId('acme'), today);
      expect(await f.jobs('notification.deliver')).toEqual([]);
      await f.su(`UPDATE notifications SET email_queued_at = NULL, more_waiting = NULL`);
      await f.su(`DELETE FROM pgboss.job WHERE name = 'email.send'`);
      await queueReminderEmails({ db: f.db, queue: f.queue, chat: true }, f.orgId('acme'), today);
      expect(await f.jobs('email.send')).toHaveLength(1);
      expect(await f.jobs('notification.deliver')).toEqual([
        { organisationId: f.orgId('acme'), payload: { notificationId: id }, key: `chat:${id}` },
      ]);
    });
  });
});
