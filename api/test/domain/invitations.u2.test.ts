import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cancelInvitation,
  invitationForSignUp,
  invite,
  resendInvitation,
} from '../../src/identity/index.ts';
import { domainU2, type DomainU2 } from './u2-setup.ts';

/** BR3.1, BR1.3, BR1.6 and NFR Design Q1 (the plain "can't be invited" message). */
describe('invitations', () => {
  let f: DomainU2;
  beforeAll(async () => {
    f = await domainU2();
  });
  afterAll(() => f.close());

  it('invites with a 7-day expiry, records it and enqueues the email with ids only', async () => {
    const inv = await invite(f.deps, f.admin, {
      email: 'New.Person@X.example',
      role: 'Contributor',
    });
    expect(inv).toMatchObject({
      email: 'new.person@x.example',
      role: 'Contributor',
      status: 'pending',
    });
    expect(inv.expiresAt.getTime() - inv.createdAt.getTime()).toBeCloseTo(7 * 86_400_000, -4);
    const jobs = await f.jobs('email.send');
    expect(jobs.at(-1)).toMatchObject({
      organisationId: f.s.acme.organisationId,
      payload: { kind: 'invitation', subjectId: inv.invitationId },
    });
    expect(JSON.stringify(jobs)).not.toContain('new.person');
    const { rows } = await f.su(
      `SELECT action, subject_ref FROM admin_activity WHERE subject_ref = $1`,
      [`invitation:${inv.invitationId}`],
    );
    expect(rows).toEqual([{ action: 'invite', subject_ref: `invitation:${inv.invitationId}` }]);
  });

  it('refuses a non-Admin', async () => {
    await expect(
      invite(f.deps, f.contributor, { email: 'a@x.example', role: 'Reader' }),
    ).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('refuses an email used in another organisation, plainly, without naming it', async () => {
    const error = await invite(f.deps, f.admin, {
      email: f.s.globex.ownerEmail.toUpperCase(),
      role: 'Reader',
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'conflict',
      detail: "This email can't be invited; ask the person for another address.",
    });
    expect(JSON.stringify(error)).not.toContain('globex');
  });

  it('counts a pending invitation elsewhere as in use, but accepts a "+tag" address', async () => {
    const globexAdmin = f.person('globex', f.s.globex.ownerId, 'Admin');
    await invite(f.deps, globexAdmin, { email: 'theo@x.example', role: 'Reader' });
    await expect(
      invite(f.deps, f.admin, { email: 'theo@x.example', role: 'Reader' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      invite(f.deps, f.admin, { email: 'theo+acme@x.example', role: 'Reader' }),
    ).resolves.toMatchObject({
      status: 'pending',
    });
  });

  it('refuses an email that already has an account here', async () => {
    await expect(
      invite(f.deps, f.admin, { email: f.s.acme.contributorEmail, role: 'Reader' }),
    ).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('replaces a pending invitation here, resends with a new expiry, and cancels', async () => {
    const first = await invite(f.deps, f.admin, { email: 'again@x.example', role: 'Reader' });
    const second = await invite(f.deps, f.admin, { email: 'again@x.example', role: 'Approver' });
    expect(second.invitationId).not.toBe(first.invitationId);
    const resent = await resendInvitation(f.deps, f.admin, second.invitationId);
    expect(resent.expiresAt.getTime()).toBeGreaterThanOrEqual(second.expiresAt.getTime());
    await cancelInvitation(f.deps, f.admin, second.invitationId);
    expect(
      await invitationForSignUp(f.deps, f.s.acme.organisationId, 'again@x.example'),
    ).toBeUndefined();
  });

  it('accepts only a pending invitation before it expires', async () => {
    const inv = await invite(f.deps, f.admin, { email: 'soon@x.example', role: 'Approver' });
    expect(
      await invitationForSignUp(f.deps, f.s.acme.organisationId, 'SOON@x.example'),
    ).toMatchObject({
      invitationId: inv.invitationId,
      role: 'Approver',
    });
    const later = { ...f.deps, now: () => new Date(Date.now() + 8 * 86_400_000) };
    expect(
      await invitationForSignUp(later, f.s.acme.organisationId, 'soon@x.example'),
    ).toBeUndefined();
    expect(
      await invitationForSignUp(f.deps, f.s.globex.organisationId, 'soon@x.example'),
    ).toBeUndefined();
  });
});
