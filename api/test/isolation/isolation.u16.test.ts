import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '@ce/db/ai-key-seal';
import { refused, type PlatformChecker } from '../../src/chat/platform-check.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

const GOOD = { botToken: 'xoxb-good', signingSecret: 'sign-secret' };
/** Both organisations connect the same Slack workspace id on purpose: only one may hold it. */
const checker: PlatformChecker = {
  async checkSlack(c) {
    if (c.botToken !== 'xoxb-good')
      throw refused('credentials.botToken', 'Slack refused this bot token.');
    return { workspaceId: 'T-ACME', name: 'Acme Slack' };
  },
  async checkTeams() {
    throw refused('credentials.appId', 'not used here');
  },
};

/**
 * NFR14.1, NFR14.3 (security design, Isolation): every U16 route and table, acting as organisation
 * B (Globex) on organisation A's (Acme) chat apps, identities and notifications, gets nothing back
 * and changes nothing.
 */
describe('U16 organisations kept apart', () => {
  let f: U2Api;
  let acme: string;
  let globex: string;
  let linkId: string;
  let notice: string;

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT string_agg(chat_workspace_link_id::text || status || coalesce(sealed_credentials::text, ''), ',' ORDER BY 1) FROM chat_workspace_links WHERE organisation_id = $1) AS links,
                (SELECT count(*) FROM admin_activity WHERE organisation_id = $1) AS activity,
                (SELECT count(*) FROM chat_identity_links WHERE organisation_id = $1) AS identities,
                (SELECT count(*) FROM notifications WHERE organisation_id = $1 AND chat_delivered_at IS NOT NULL) AS delivered`,
        [f.s.acme.organisationId],
      )
    ).rows[0];
  let before: unknown;
  const unchanged = async () => expect(await snapshot()).toEqual(before);
  const asGlobex = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      org: 'globex',
      cookie: globex,
      ...(body !== undefined ? { body } : {}),
    });
  const asChatbot = (method: string, url: string, org: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      host: 'api',
      token: SYSTEM_TOKENS.chatbot,
      headers: { 'x-organisation-id': org },
      ...(body !== undefined ? { body } : {}),
    });

  beforeAll(async () => {
    f = await u2Api({
      chat: { checker, keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`) },
    });
    acme = await f.ownerCookie('acme');
    globex = await f.ownerCookie('globex');
  });
  beforeEach(async () => {
    await f.su(`DELETE FROM chat_identity_links`);
    await f.su(`DELETE FROM chat_workspace_links`);
    const made = await f.call({
      method: 'POST',
      url: '/v1/chat-workspaces',
      cookie: acme,
      body: { platform: 'slack', credentials: GOOD },
    });
    linkId = made.json().chatWorkspace.chatWorkspaceLinkId;
    await f.su(
      `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email, dm_reference, refreshed_at)
       VALUES ($1, $2, 'U1', $3, '{"channelId":"D1"}', now())`,
      [f.s.acme.organisationId, linkId, f.s.acme.contributorEmail],
    );
    notice = (
      await f.su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id)
         VALUES ($1, $2, 'item-stale', 'item', gen_random_uuid()) RETURNING notification_id`,
        [f.s.acme.organisationId, f.s.acme.contributorId],
      )
    ).rows[0]?.notification_id as string;
    before = await snapshot();
  });
  afterAll(() => f.close());

  it('isolation: GET /v1/chat-workspaces', async () => {
    expect((await asGlobex('GET', '/v1/chat-workspaces')).json().chatWorkspaces).toEqual([]);
    await unchanged();
  });

  it('isolation: POST /v1/chat-workspaces', async () => {
    // Globex cannot take the workspace Acme holds, and nothing of Acme's moves.
    const res = await asGlobex('POST', '/v1/chat-workspaces', {
      platform: 'slack',
      credentials: GOOD,
    });
    expect(res.statusCode).toBe(409);
    expect(JSON.stringify(res.json())).not.toContain('xoxb-good');
    await unchanged();
  });

  it('isolation: PUT /v1/chat-workspaces/{chatWorkspaceId}/credentials', async () => {
    expect(
      (await asGlobex('PUT', `/v1/chat-workspaces/${linkId}/credentials`, GOOD)).statusCode,
    ).toBe(404);
    await unchanged();
  });

  it('isolation: DELETE /v1/chat-workspaces/{chatWorkspaceId}', async () => {
    expect((await asGlobex('DELETE', `/v1/chat-workspaces/${linkId}`)).statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /internal/chat/organisations/by-address/{address}', async () => {
    // The address picks the organisation; Globex's address never returns Acme's keys.
    const res = await f.call({
      url: '/internal/chat/organisations/by-address/globex?platform=slack',
      host: 'api',
      token: SYSTEM_TOKENS.chatbot,
    });
    expect(res.statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: POST /internal/chat/identities', async () => {
    const res = await asChatbot('POST', '/internal/chat/identities', f.s.globex.organisationId, {
      platform: 'slack',
      externalWorkspaceId: 'T-ACME',
      externalUserId: 'U1',
      email: f.s.acme.contributorEmail,
    });
    expect(res.statusCode).toBe(404);
    await unchanged();
  });

  it('isolation: GET /internal/chat/notifications/{id}', async () => {
    // The job is Globex's; the notification is Acme's: nothing is read, nothing is sent.
    expect(
      (await asChatbot('GET', `/internal/chat/notifications/${notice}`, f.s.globex.organisationId))
        .statusCode,
    ).toBe(404);
    await unchanged();
  });

  it('isolation: POST /internal/chat/notifications/{id}/chat-delivered', async () => {
    expect(
      (
        await asChatbot(
          'POST',
          `/internal/chat/notifications/${notice}/chat-delivered`,
          f.s.globex.organisationId,
        )
      ).statusCode,
    ).toBe(404);
    await unchanged();
  });

  it('isolation: POST /internal/chat/workspaces/{id}/health', async () => {
    expect(
      (
        await asChatbot(
          'POST',
          `/internal/chat/workspaces/${linkId}/health`,
          f.s.globex.organisationId,
          { status: 'failing' },
        )
      ).statusCode,
    ).toBe(404);
    await unchanged();
  });

  /** B's session sees none of A's rows in the table and can change or remove none (row-level security). */
  async function tableIsolated(table: 'chat_workspace_links' | 'chat_identity_links') {
    const client = await f.t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        f.s.globex.organisationId,
      ]);
      const ofA = `WHERE organisation_id = '${f.s.acme.organisationId}'`;
      expect((await client.query(`SELECT 1 FROM ${table} ${ofA}`)).rows).toEqual([]);
      expect(
        (await client.query(`UPDATE ${table} SET organisation_id = organisation_id ${ofA}`))
          .rowCount,
      ).toBe(0);
      expect((await client.query(`DELETE FROM ${table} ${ofA}`)).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  it('isolation: table chat_workspace_links', () => tableIsolated('chat_workspace_links'));
  it('isolation: table chat_identity_links', () => tableIsolated('chat_identity_links'));

  it('isolation: job notification.deliver', async () => {
    // B's job for A's notification: the chatbot's read is 404, so nothing is sent and nothing marked.
    const read = await asChatbot(
      'GET',
      `/internal/chat/notifications/${notice}`,
      f.s.globex.organisationId,
    );
    expect(read.statusCode).toBe(404);
    await unchanged();
  });
});
