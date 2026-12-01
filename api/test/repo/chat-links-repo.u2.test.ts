import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deleteChatIdentityLinks,
  findChatIdentityLink,
  findWorkspaceLink,
  insertWorkspaceLink,
  upsertChatIdentityLink,
} from '../../src/identity/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('chat links repository', () => {
  let f: U2Fixture;
  let workspaceLinkId: string;
  beforeAll(async () => {
    f = await u2Fixture();
    const link = await f.inOrg('acme', (trx) =>
      insertWorkspaceLink(trx, {
        platform: 'slack',
        externalWorkspaceId: 'T-ACME',
        linkedBy: f.s.acme.ownerId,
      }),
    );
    workspaceLinkId = link.chatWorkspaceLinkId;
  });
  afterAll(() => f.close());

  it('finds the workspace link of this organisation only', async () => {
    expect(await f.inOrg('acme', (trx) => findWorkspaceLink(trx, 'slack', 'T-ACME'))).toMatchObject(
      {
        chatWorkspaceLinkId: workspaceLinkId,
      },
    );
    expect(
      await f.inOrg('globex', (trx) => findWorkspaceLink(trx, 'slack', 'T-ACME')),
    ).toBeUndefined();
  });

  it('creates a chat identity link, then refreshes it in place', async () => {
    const t0 = new Date('2026-11-01T00:00:00Z');
    const t1 = new Date('2026-11-02T01:00:00Z');
    await f.inOrg('acme', (trx) =>
      upsertChatIdentityLink(trx, {
        chatWorkspaceLinkId: workspaceLinkId,
        externalUserId: 'U1',
        email: 'a@x.example',
        now: t0,
      }),
    );
    await f.inOrg('acme', (trx) =>
      upsertChatIdentityLink(trx, {
        chatWorkspaceLinkId: workspaceLinkId,
        externalUserId: 'U1',
        email: 'b@x.example',
        now: t1,
      }),
    );
    expect(await f.inOrg('acme', (trx) => findChatIdentityLink(trx, 'slack', 'U1'))).toMatchObject({
      email: 'b@x.example',
      refreshedAt: t1,
      externalWorkspaceId: 'T-ACME',
    });
  });

  it('deletes the links holding an email (erasure)', async () => {
    await f.inOrg('acme', (trx) =>
      upsertChatIdentityLink(trx, {
        chatWorkspaceLinkId: workspaceLinkId,
        externalUserId: 'U2',
        email: 'erase@x.example',
        now: new Date(),
      }),
    );
    expect(await f.inOrg('acme', (trx) => deleteChatIdentityLinks(trx, 'erase@x.example'))).toBe(1);
    expect(
      await f.inOrg('acme', (trx) => findChatIdentityLink(trx, 'slack', 'U2')),
    ).toBeUndefined();
  });

  it("does not find another organisation's chat identity", async () => {
    expect(
      await f.inOrg('globex', (trx) => findChatIdentityLink(trx, 'slack', 'U1')),
    ).toBeUndefined();
  });
});
