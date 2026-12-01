import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  linkWorkspace,
  recordChatIdentity,
  resolveChatIdentity,
} from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR4.3 to BR4.6. */
describe('chat identities', () => {
  let f: DomainU2;
  const ws = { platform: 'slack' as const, externalWorkspaceId: 'T-ACME' };
  beforeAll(async () => {
    f = await domainU2();
    await linkWorkspace(f.deps, f.admin, ws);
  });
  afterAll(() => f.close());

  it('refuses a workspace already linked to another organisation, without naming it', async () => {
    const globexAdmin = f.person('globex', f.s.globex.ownerId, 'Admin');
    const error = await linkWorkspace(f.deps, globexAdmin, ws).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'conflict' });
    expect(JSON.stringify(error)).not.toContain('acme');
  });

  it('matches a recorded chat user to an active account by email at each request', async () => {
    const org = f.s.acme.organisationId;
    await recordChatIdentity(f.deps, org, {
      ...ws,
      externalUserId: 'U1',
      email: f.s.acme.contributorEmail,
    });
    expect(await resolveChatIdentity(f.deps, org, { ...ws, externalUserId: 'U1' })).toBe(
      f.s.acme.contributorId,
    );
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [f.s.acme.contributorId]);
    expect(await resolveChatIdentity(f.deps, org, { ...ws, externalUserId: 'U1' })).toBeNull();
    await f.su(`UPDATE "user" SET status = 'active' WHERE id = $1`, [f.s.acme.contributorId]);
  });

  it('gives no match for an email with no account here', async () => {
    const org = f.s.acme.organisationId;
    await recordChatIdentity(f.deps, org, {
      ...ws,
      externalUserId: 'U2',
      email: f.s.globex.ownerEmail,
    });
    expect(await resolveChatIdentity(f.deps, org, { ...ws, externalUserId: 'U2' })).toBeNull();
    expect(
      await resolveChatIdentity(f.deps, org, { ...ws, externalUserId: 'U-unknown' }),
    ).toBeNull();
  });

  it('says a link needs refreshing after 24 hours', async () => {
    const org = f.s.acme.organisationId;
    const old = { ...f.deps, now: () => new Date(Date.now() - 25 * 3_600_000) };
    const fresh = await recordChatIdentity(old, org, {
      ...ws,
      externalUserId: 'U3',
      email: 'u3@x.example',
    });
    expect(fresh.needsRefresh).toBe(false);
    const again = await recordChatIdentity(f.deps, org, { ...ws, externalUserId: 'U3' });
    expect(again.needsRefresh).toBe(true);
  });

  it('refuses to record for a workspace not linked to this organisation', async () => {
    await expect(
      recordChatIdentity(f.deps, f.s.globex.organisationId, {
        ...ws,
        externalUserId: 'U9',
        email: 'x@x.example',
      }),
    ).rejects.toMatchObject({ code: 'not-found' });
  });
});
