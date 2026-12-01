import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linkWorkspace, recordChatIdentity } from '../../src/identity/index.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from './u2-harness.ts';

/** NFR5.12: the chatbot acts for a chat user only on the internal address. */
describe('acting for a chat identity', () => {
  let f: U2Api;
  beforeAll(async () => {
    f = await u2Api();
    await linkWorkspace(f.deps, f.admin, { platform: 'slack', externalWorkspaceId: 'T-A' });
    await linkWorkspace(f.deps, f.person('globex', f.s.globex.ownerId, 'Admin'), {
      platform: 'slack',
      externalWorkspaceId: 'T-B',
    });
    await recordChatIdentity(f.deps, f.s.acme.organisationId, {
      platform: 'slack',
      externalWorkspaceId: 'T-A',
      externalUserId: 'U1',
      email: f.s.acme.contributorEmail,
    });
  });
  afterAll(() => f.close());

  const internal = (org: string, acting: string, token = SYSTEM_TOKENS.chatbot) =>
    f.call({
      url: '/v1/me',
      host: 'api:3000',
      token,
      headers: { 'x-organisation-id': org, 'x-acting-chat-identity': acting },
    });

  it('acts as the matched person', async () => {
    const res = await internal(f.s.acme.organisationId, 'slack:T-A:U1');
    expect(res.json()).toMatchObject({ id: f.s.acme.contributorId, role: 'Contributor' });
  });

  it('answers not-found when the workspace is linked to another organisation', async () => {
    expect((await internal(f.s.acme.organisationId, 'slack:T-B:U1')).statusCode).toBe(404);
  });

  it('answers forbidden for an unmatched chat user', async () => {
    expect((await internal(f.s.acme.organisationId, 'slack:T-A:U-unknown')).json().code).toBe(
      'forbidden',
    );
  });

  it('ignores the header on the public address, and refuses the worker credential for it', async () => {
    const pub = await f.call({
      url: '/v1/me',
      org: 'acme',
      token: SYSTEM_TOKENS.chatbot,
      headers: { 'x-acting-chat-identity': 'slack:T-A:U1' },
    });
    expect(pub.statusCode).toBe(401);
    expect(
      (await internal(f.s.acme.organisationId, 'slack:T-A:U1', SYSTEM_TOKENS.worker)).statusCode,
    ).toBe(401);
  });
});
