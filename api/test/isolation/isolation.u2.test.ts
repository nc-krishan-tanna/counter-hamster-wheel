import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invite } from '../../src/identity/index.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

/**
 * NFR14.3: every U2 route and job type acts as organisation B (Globex) on organisation A's (Acme)
 * people, invitations, groups, settings and logs, and gets nothing back and changes nothing.
 */
describe('U2 organisations kept apart', () => {
  let f: U2Api;
  let globex: string;
  let acmeInvitation: string;
  let before: unknown;
  beforeAll(async () => {
    f = await u2Api();
    globex = await f.ownerCookie('globex');
    acmeInvitation = (
      await invite(f.deps, f.admin, { email: 'acme-only@x.example', role: 'Reader' })
    ).invitationId;
  });
  beforeEach(async () => {
    before = await snapshot();
  });
  afterAll(() => f.close());

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT string_agg(id || role || status || email, ',' ORDER BY id) FROM "user" WHERE organisation_id = $1) AS users,
                (SELECT string_agg(invitation_id::text || status || expires_at::text, ',') FROM invitations WHERE organisation_id = $1) AS invitations,
                (SELECT string_agg(g.group_id::text || g.name || g.role, ',') FROM groups g WHERE organisation_id = $1) AS groups,
                (SELECT string_agg(status, ',') FROM service_accounts WHERE organisation_id = $1) AS agents,
                (SELECT row_to_json(s)::text FROM organisation_settings s WHERE organisation_id = $1) AS settings,
                (SELECT count(*) FROM admin_activity WHERE organisation_id = $1) AS activity`,
        [f.s.acme.organisationId],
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
  const acmeUser = () => f.s.acme.contributorId;

  it('isolation: GET /v1/me', async () => {
    expect((await asGlobex('GET', '/v1/me')).json().id).toBe(f.s.globex.ownerId);
  });
  it('isolation: GET /v1/users', async () => {
    const ids = (await asGlobex('GET', '/v1/users'))
      .json()
      .users.map((u: { userId: string }) => u.userId);
    expect(ids).not.toContain(acmeUser());
  });
  it('isolation: PATCH /v1/users/{userId}', async () => {
    expect(
      (await asGlobex('PATCH', `/v1/users/${acmeUser()}`, { role: 'Reader' })).statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/users/{userId}/export', async () => {
    await f.su(
      `UPDATE organisation_settings SET personal_data_requests = true WHERE organisation_id = $1`,
      [f.s.globex.organisationId],
    );
    expect((await asGlobex('POST', `/v1/users/${acmeUser()}/export`)).statusCode).toBe(404);
  });
  it('isolation: POST /v1/users/{userId}/erasure', async () => {
    expect((await asGlobex('POST', `/v1/users/${acmeUser()}/erasure`)).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/invitations', async () => {
    const res = await asGlobex('POST', '/v1/invitations', {
      email: f.s.acme.contributorEmail,
      role: 'Admin',
    });
    expect(res.json().code).toBe('conflict');
    expect(JSON.stringify(res.json())).not.toContain('acme');
    await unchanged();
  });
  it('isolation: POST /v1/invitations/{invitationId}/resend', async () => {
    expect((await asGlobex('POST', `/v1/invitations/${acmeInvitation}/resend`)).statusCode).toBe(
      404,
    );
    await unchanged();
  });
  it('isolation: DELETE /v1/invitations/{invitationId}', async () => {
    expect((await asGlobex('DELETE', `/v1/invitations/${acmeInvitation}`)).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: GET /v1/groups', async () => {
    const ids = (await asGlobex('GET', '/v1/groups'))
      .json()
      .groups.map((g: { groupId: string }) => g.groupId);
    expect(ids).toEqual([f.s.globex.groupId]);
  });
  it('isolation: POST /v1/groups', async () => {
    expect(
      (
        await asGlobex('POST', '/v1/groups', {
          name: 'X',
          role: 'Admin',
          memberUserIds: [acmeUser()],
        })
      ).statusCode,
    ).toBe(422);
    await unchanged();
  });
  it('isolation: PATCH /v1/groups/{groupId}', async () => {
    expect(
      (await asGlobex('PATCH', `/v1/groups/${f.s.acme.groupId}`, { role: 'Admin' })).statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: DELETE /v1/groups/{groupId}', async () => {
    expect((await asGlobex('DELETE', `/v1/groups/${f.s.acme.groupId}`)).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/service-accounts', async () => {
    expect(
      (await asGlobex('POST', '/v1/service-accounts', { name: 'b', role: 'Reader' })).statusCode,
    ).toBe(201);
    await unchanged();
  });
  it('isolation: DELETE /v1/service-accounts/{serviceAccountId}', async () => {
    expect(
      (await asGlobex('DELETE', `/v1/service-accounts/${f.s.acme.agent.serviceAccountId}`))
        .statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/chat-workspaces', async () => {
    await f.call({
      method: 'POST',
      url: '/v1/chat-workspaces',
      cookie: await f.ownerCookie('acme'),
      body: { platform: 'teams', externalWorkspaceId: 'W-ACME' },
    });
    before = await snapshot();
    expect(
      (
        await asGlobex('POST', '/v1/chat-workspaces', {
          platform: 'teams',
          externalWorkspaceId: 'W-ACME',
        })
      ).json().code,
    ).toBe('conflict');
    await unchanged();
  });
  it('isolation: GET /v1/organisation', async () => {
    expect((await asGlobex('GET', '/v1/organisation')).json().organisationId).toBe(
      f.s.globex.organisationId,
    );
  });
  it('isolation: GET /v1/organisation/public', async () => {
    expect((await f.call({ url: '/v1/organisation/public', org: 'globex' })).json().name).toBe(
      'Globex',
    );
  });
  it('isolation: GET /v1/organisation/support-access', async () => {
    expect((await asGlobex('GET', '/v1/organisation/support-access')).json().entries).toEqual([]);
  });
  it('isolation: GET /v1/organisation/admin-activity', async () => {
    const entries = (await asGlobex('GET', '/v1/organisation/admin-activity')).json().entries;
    expect(JSON.stringify(entries)).not.toContain(acmeInvitation);
  });
  it('isolation: GET /v1/settings/organisation', async () => {
    await f.su(
      `UPDATE organisation_settings SET primary_colour = '#123456' WHERE organisation_id = $1`,
      [f.s.acme.organisationId],
    );
    expect((await asGlobex('GET', '/v1/settings/organisation')).json().primaryColour).toBeNull();
  });
  it('isolation: PUT /v1/settings/organisation', async () => {
    before = await snapshot();
    await asGlobex('PUT', '/v1/settings/organisation', { defaultReviewPeriodDays: 7 });
    await unchanged();
  });
  it('isolation: POST /v1/signup', async () => {
    const res = await f.call({
      method: 'POST',
      url: '/v1/signup',
      host: 'localhost',
      body: { organisationName: 'A', address: 'acme', adminName: 'x', adminEmail: 'new@x.example' },
    });
    expect(res.json().code).toBe('address-taken');
    await unchanged();
  });
  it('isolation: POST /v1/setup', async () => {
    expect(
      (
        await asGlobex('POST', '/v1/setup', {
          name: 'x',
          email: 'x@x.example',
          password: 'long enough password',
        })
      ).statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: job email.send', async () => {
    // The worker's lookup for A's invitation, made as organisation B, finds nothing.
    const res = await f.call({
      url: `/internal/emails/invitation/${acmeInvitation}`,
      host: 'api:3000',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.s.globex.organisationId },
    });
    expect(res.statusCode).toBe(404);
  });
  it('isolation: job user.deactivated', async () => {
    const p = await f.addPerson('globex', 'Reader');
    await f.call({
      method: 'PATCH',
      url: `/v1/users/${p.id}`,
      org: 'globex',
      cookie: globex,
      body: { status: 'deactivated' },
    });
    const jobs = await f.jobs('user.deactivated');
    expect(jobs.at(-1)).toMatchObject({
      organisationId: f.s.globex.organisationId,
      payload: { userId: p.id },
    });
    await unchanged();
  });
});
