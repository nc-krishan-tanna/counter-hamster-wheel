import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKeyring } from '@ce/db/ai-key-seal';
import {
  createLink,
  getDmReference,
  listLinks,
  markChatDelivered,
  notificationForDelivery,
  openCredentials,
  removeLink,
  replaceKeys,
  sealCredentials,
  setDmReference,
  setLinkStatus,
} from '../../src/chat/repo.ts';
import type { ServiceDeps } from '../../src/deps.ts';
import { chatLinksForAddress } from '../../src/tenancy/index.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);
const slackKeys = { botToken: `xoxb-${randomUUID()}`, signingSecret: randomUUID() };

/** Step 4 (BR4, BR5, BR6): chat link, identity reference and delivery record data access. */
describe('chat data access', () => {
  let f: U2Fixture;
  let deps: ServiceDeps;
  beforeAll(async () => {
    f = await u2Fixture();
    deps = { sys: f.sys } as ServiceDeps;
  });
  afterAll(() => f.close());

  const add = (org: 'acme' | 'globex', ws: string, keys = slackKeys) =>
    f.inOrg(org, async (trx) => {
      const id = randomUUID();
      const organisationId = f.s[org].organisationId;
      await createLink(trx, {
        id,
        platform: 'slack',
        externalWorkspaceId: ws,
        displayName: 'Acme Slack',
        linkedBy: f.s[org].ownerId,
        sealed: sealCredentials(ring, organisationId, id, keys),
      });
      return id;
    });

  it('creates a link, lists it without keys and opens the sealed keys again', async () => {
    const id = await add('acme', 'T-LIST');
    const links = await f.inOrg('acme', (trx) => listLinks(trx));
    const mine = links.find((l) => l.chatWorkspaceLinkId === id);
    expect(mine).toMatchObject({
      platform: 'slack',
      displayName: 'Acme Slack',
      status: 'active',
      credentialFieldsSet: ['botToken', 'signingSecret'],
    });
    expect(JSON.stringify(links)).not.toContain(slackKeys.botToken);
    const { rows } = await f.su(
      `SELECT sealed_credentials FROM chat_workspace_links WHERE chat_workspace_link_id = $1`,
      [id],
    );
    expect(JSON.stringify(rows)).not.toContain(slackKeys.botToken);
    expect(
      openCredentials(ring, f.s.acme.organisationId, id, rows[0]!.sealed_credentials as never),
    ).toEqual(slackKeys);
  });

  it('refuses to open keys bound to another link or organisation', async () => {
    const id = await add('acme', 'T-BOUND');
    const { rows } = await f.su(
      `SELECT sealed_credentials FROM chat_workspace_links WHERE chat_workspace_link_id = $1`,
      [id],
    );
    const sealed = rows[0]!.sealed_credentials as never;
    expect(() => openCredentials(ring, f.s.acme.organisationId, randomUUID(), sealed)).toThrow();
    expect(() => openCredentials(ring, f.s.globex.organisationId, id, sealed)).toThrow();
  });

  it('replaces the keys while the link id stays the same', async () => {
    const id = await add('acme', 'T-REPLACE');
    const fresh = { botToken: 'xoxb-new', signingSecret: 'new-secret' };
    await f.inOrg('acme', (trx) =>
      replaceKeys(trx, id, sealCredentials(ring, f.s.acme.organisationId, id, fresh)),
    );
    const { rows } = await f.su(
      `SELECT sealed_credentials FROM chat_workspace_links WHERE chat_workspace_link_id = $1`,
      [id],
    );
    expect(
      openCredentials(ring, f.s.acme.organisationId, id, rows[0]!.sealed_credentials as never),
    ).toEqual(fresh);
  });

  it('finds links by organisation address and platform as the system role, keyed links only', async () => {
    await add('acme', 'T-ADDR');
    await f.su(
      `INSERT INTO chat_workspace_links (organisation_id, platform, external_workspace_id, linked_by)
       VALUES ($1, 'slack', 'T-NOKEYS', $2)`,
      [f.s.acme.organisationId, f.s.acme.ownerId],
    );
    const links = await chatLinksForAddress(deps, 'acme', 'slack');
    expect(links.map((l) => l.externalWorkspaceId)).toEqual(expect.arrayContaining(['T-ADDR']));
    expect(links.map((l) => l.externalWorkspaceId)).not.toContain('T-NOKEYS');
    expect(links.every((l) => l.organisationId === f.s.acme.organisationId)).toBe(true);
    expect(await chatLinksForAddress(deps, 'acme', 'teams')).toEqual([]);
    expect(await chatLinksForAddress(deps, 'nobody', 'slack')).toEqual([]);
  });

  it('removes a link together with its identity links', async () => {
    const id = await add('acme', 'T-REMOVE');
    await f.su(
      `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email)
       VALUES ($1, $2, 'UREMOVE', 'r@x.example')`,
      [f.s.acme.organisationId, id],
    );
    expect(await f.inOrg('globex', (trx) => removeLink(trx, id))).toBe(false);
    expect(await f.inOrg('acme', (trx) => removeLink(trx, id))).toBe(true);
    const { rows } = await f.su(
      `SELECT 1 FROM chat_identity_links WHERE chat_workspace_link_id = $1`,
      [id],
    );
    expect(rows).toEqual([]);
    expect(await f.inOrg('acme', (trx) => removeLink(trx, id))).toBe(false);
  });

  it('sets the link status and says whether it changed', async () => {
    const id = await add('acme', 'T-STATUS');
    expect(await f.inOrg('acme', (trx) => setLinkStatus(trx, id, 'failing'))).toBe(true);
    expect(await f.inOrg('acme', (trx) => setLinkStatus(trx, id, 'failing'))).toBe(false);
    expect(await f.inOrg('globex', (trx) => setLinkStatus(trx, id, 'active'))).toBe(false);
  });

  it("records and reads a person's direct-message reference", async () => {
    const id = await add('acme', 'T-DM');
    await f.su(
      `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email)
       VALUES ($1, $2, 'UDM', 'dm@x.example')`,
      [f.s.acme.organisationId, id],
    );
    const ref = { channelId: 'D123' };
    expect(await f.inOrg('acme', (trx) => getDmReference(trx, 'slack', 'T-DM', 'UDM'))).toBeNull();
    await f.inOrg('acme', (trx) => setDmReference(trx, 'slack', 'T-DM', 'UDM', ref));
    expect(await f.inOrg('acme', (trx) => getDmReference(trx, 'slack', 'T-DM', 'UDM'))).toEqual(
      ref,
    );
    expect(
      await f.inOrg('globex', (trx) => getDmReference(trx, 'slack', 'T-DM', 'UDM')),
    ).toBeNull();
  });

  describe('delivery', () => {
    let notificationId: string;
    let recipient: { id: string; email: string };
    beforeAll(async () => {
      const id = await add('acme', 'T-DELIVER');
      recipient = await f.addPerson('acme', 'Contributor', 'deliver@acme.example');
      await f.su(
        `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email, dm_reference)
         VALUES ($1, $2, 'UDEL', $3, '{"channelId":"D9"}')`,
        [f.s.acme.organisationId, id, recipient.email],
      );
      const { rows } = await f.su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id)
         VALUES ($1, $2, 'chat-app-failing', 'chat-workspace', $3) RETURNING notification_id`,
        [f.s.acme.organisationId, recipient.id, id],
      );
      notificationId = rows[0]!.notification_id as string;
    });

    it('reads a notification for delivery with its recipient chat identity, for its organisation only', async () => {
      const row = await f.inOrg('acme', (trx) => notificationForDelivery(trx, notificationId));
      expect(row).toMatchObject({
        platform: 'slack',
        externalWorkspaceId: 'T-DELIVER',
        externalUserId: 'UDEL',
        dmReference: { channelId: 'D9' },
        delivered: false,
        kind: 'chat-app-failing',
      });
      expect(
        await f.inOrg('globex', (trx) => notificationForDelivery(trx, notificationId)),
      ).toBeUndefined();
    });

    it('marks a notification delivered once; a second mark does nothing', async () => {
      expect(await f.inOrg('globex', (trx) => markChatDelivered(trx, notificationId))).toBe(false);
      expect(await f.inOrg('acme', (trx) => markChatDelivered(trx, notificationId))).toBe(true);
      expect(await f.inOrg('acme', (trx) => markChatDelivered(trx, notificationId))).toBe(false);
      const row = await f.inOrg('acme', (trx) => notificationForDelivery(trx, notificationId));
      expect(row?.delivered).toBe(true);
    });
  });
});
