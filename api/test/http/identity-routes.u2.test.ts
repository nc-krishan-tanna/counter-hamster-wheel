import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u2Api, type U2Api } from './u2-harness.ts';

/** C1 identity tag (U2): people, invitations, groups, service accounts, chat, personal data. */
describe('identity routes', () => {
  let f: U2Api;
  let admin: string;
  let contributor: string;
  beforeAll(async () => {
    f = await u2Api();
    admin = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
  });
  afterAll(() => f.close());

  const asAdmin = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      cookie: admin,
      ...(body !== undefined ? { body } : {}),
    });

  it('GET /v1/me returns the caller with the effective role', async () => {
    const me = await f.call({ url: '/v1/me', cookie: contributor });
    expect(me.json()).toMatchObject({
      kind: 'user',
      id: f.s.acme.contributorId,
      role: 'Contributor',
    });
    const agent = await f.call({ url: '/v1/me', token: f.s.acme.agent.token });
    expect(agent.json()).toMatchObject({ kind: 'service-account', role: 'Contributor' });
  });

  it('GET /v1/users lists people for Admins only', async () => {
    const res = await asAdmin('GET', '/v1/users?limit=1');
    expect(res.statusCode).toBe(200);
    expect(res.json().users).toHaveLength(1);
    expect(res.json().nextCursor).toEqual(expect.any(String));
    expect((await f.call({ url: '/v1/users', cookie: contributor })).statusCode).toBe(403);
  });

  it('PATCH /v1/users/{userId} changes a role, applied on the next request', async () => {
    const res = await asAdmin('PATCH', `/v1/users/${f.s.acme.contributorId}`, { role: 'Approver' });
    expect(res.statusCode).toBe(200);
    expect((await f.call({ url: '/v1/me', cookie: contributor })).json().role).toBe('Approver');
    await asAdmin('PATCH', `/v1/users/${f.s.acme.contributorId}`, { role: 'Contributor' });
    expect(
      (await asAdmin('PATCH', `/v1/users/${f.s.acme.ownerId}`, { role: 'Reader' })).json().code,
    ).toBe('conflict');
  });

  it('POST /v1/invitations, resend and DELETE', async () => {
    const created = await asAdmin('POST', '/v1/invitations', {
      email: 'route@x.example',
      role: 'Reader',
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().invitationId;
    expect((await asAdmin('POST', `/v1/invitations/${id}/resend`)).statusCode).toBe(200);
    expect((await asAdmin('DELETE', `/v1/invitations/${id}`)).statusCode).toBe(204);
    expect(
      (await asAdmin('POST', '/v1/invitations', { email: 'not-an-email', role: 'Reader' }))
        .statusCode,
    ).toBe(422);
    expect(
      (
        await f.call({
          method: 'POST',
          url: '/v1/invitations',
          cookie: contributor,
          body: { email: 'a@x.example', role: 'Reader' },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('groups: GET, POST, PATCH, DELETE', async () => {
    const created = await asAdmin('POST', '/v1/groups', {
      name: 'Legal',
      role: 'Contributor',
      memberUserIds: [f.s.acme.ownerId],
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().groupId;
    expect(
      (await f.call({ url: '/v1/groups', cookie: contributor }))
        .json()
        .groups.map((g: { name: string }) => g.name),
    ).toContain('Legal');
    expect(
      (await asAdmin('PATCH', `/v1/groups/${id}`, { name: 'Legal team' })).json(),
    ).toMatchObject({ name: 'Legal team' });
    expect((await asAdmin('DELETE', `/v1/groups/${id}`)).statusCode).toBe(204);
  });

  it('service accounts: POST shows the token once; DELETE revokes it', async () => {
    const created = await asAdmin('POST', '/v1/service-accounts', { name: 'Bot', role: 'Reader' });
    expect(created.statusCode).toBe(201);
    const { serviceAccountId, token } = created.json();
    expect((await f.call({ url: '/v1/me', token })).statusCode).toBe(200);
    expect((await asAdmin('DELETE', `/v1/service-accounts/${serviceAccountId}`)).statusCode).toBe(
      204,
    );
    expect((await f.call({ url: '/v1/me', token })).statusCode).toBe(401);
    expect(
      (await asAdmin('POST', '/v1/service-accounts', { name: 'Bot', role: 'Admin' })).statusCode,
    ).toBe(422);
  });

  it('POST /v1/chat-workspaces takes platform keys now, not a workspace id (U16)', async () => {
    const res = await asAdmin('POST', '/v1/chat-workspaces', {
      platform: 'slack',
      externalWorkspaceId: 'T-ROUTE',
    });
    expect(res.statusCode).toBe(422);
  });

  it('personal data: export and erasure only while on', async () => {
    expect((await asAdmin('POST', `/v1/users/${f.s.acme.contributorId}/export`)).statusCode).toBe(
      403,
    );
    await asAdmin('PUT', '/v1/settings/organisation', { personalDataRequests: true });
    const exported = await asAdmin('POST', `/v1/users/${f.s.acme.contributorId}/export`);
    expect(exported.json().account.userId).toBe(f.s.acme.contributorId);
    expect((await asAdmin('POST', `/v1/users/${f.s.acme.contributorId}/erasure`)).statusCode).toBe(
      409,
    );
  });
});
