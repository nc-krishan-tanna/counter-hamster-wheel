import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cancelPendingInvitation,
  clearInvitationEmails,
  findInvitation,
  insertInvitation,
  invitationsForEmail,
  pendingInvitationFor,
  updateInvitation,
} from '../../src/identity/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('invitations repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());

  const week = () => new Date(Date.now() + 7 * 86_400_000);
  const invite = (email: string, org: 'acme' | 'globex' = 'acme') =>
    f.inOrg(org, (trx) =>
      insertInvitation(trx, {
        email,
        role: 'Reader',
        invitedBy: f.s[org].ownerId,
        expiresAt: week(),
      }),
    );

  it('inserts a pending invitation in the current organisation', async () => {
    const inv = await invite('new@x.example');
    expect(inv).toMatchObject({ email: 'new@x.example', role: 'Reader', status: 'pending' });
    expect(await f.inOrg('acme', (trx) => findInvitation(trx, inv.invitationId))).toMatchObject({
      invitationId: inv.invitationId,
    });
  });

  it("does not find another organisation's invitation", async () => {
    const inv = await invite('other@x.example', 'globex');
    expect(await f.inOrg('acme', (trx) => findInvitation(trx, inv.invitationId))).toBeUndefined();
  });

  it('finds the pending, unexpired invitation for an email, and not an expired one', async () => {
    const inv = await invite('pend@x.example');
    const now = new Date();
    expect(
      await f.inOrg('acme', (trx) => pendingInvitationFor(trx, 'pend@x.example', now)),
    ).toMatchObject({ invitationId: inv.invitationId });
    const later = new Date(Date.now() + 8 * 86_400_000);
    expect(
      await f.inOrg('acme', (trx) => pendingInvitationFor(trx, 'pend@x.example', later)),
    ).toBeUndefined();
  });

  it('cancels the pending invitation for an email so a new one can replace it', async () => {
    await invite('again@x.example');
    await f.inOrg('acme', (trx) => cancelPendingInvitation(trx, 'again@x.example'));
    await expect(invite('again@x.example')).resolves.toMatchObject({ status: 'pending' });
  });

  it('updates status, expiry and the accepting person', async () => {
    const inv = await invite('acc@x.example');
    const updated = await f.inOrg('acme', (trx) =>
      updateInvitation(trx, inv.invitationId, {
        status: 'accepted',
        acceptedUserId: f.s.acme.contributorId,
      }),
    );
    expect(updated).toMatchObject({ status: 'accepted', acceptedUserId: f.s.acme.contributorId });
  });

  it('clears the email on every invitation sent to an address (erasure)', async () => {
    const inv = await invite('gone@x.example');
    await f.inOrg('acme', (trx) => cancelPendingInvitation(trx, 'gone@x.example'));
    await f.inOrg('acme', (trx) => clearInvitationEmails(trx, 'gone@x.example'));
    expect(await f.inOrg('acme', (trx) => findInvitation(trx, inv.invitationId))).toMatchObject({
      email: null,
    });
    expect(await f.inOrg('acme', (trx) => invitationsForEmail(trx, 'gone@x.example'))).toEqual([]);
  });
});
