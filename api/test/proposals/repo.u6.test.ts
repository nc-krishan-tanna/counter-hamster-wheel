import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deleteDraft,
  deleteParties,
  findReassessLink,
  getDraft,
  getSupportSettings,
  insertApproval,
  insertChangeRequest,
  insertDraft,
  insertGap,
  insertParties,
  insertReassessLink,
  insertSupport,
  listApprovals,
  listChangeRequests,
  listDrafts,
  listGaps,
  listParties,
  listSupports,
  resolveGap,
  satisfyParties,
  saveSupportSettings,
  updateDraft,
} from '../../src/proposals/repo.ts';
import { listProposalsPage } from '../../src/repo/proposals.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 11: write and read every U6 table, replace parties, and the inbox with keyset paging. */
describe('U6 repository', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const proposalOn = async (owner = f.admin()) => {
    const item = await f.item('acme', { owners: [user(owner.id)] });
    return { item, proposal: await f.raise(f.contributor(), item) };
  };

  it('writes and reads parties, and replaces them for a new revision', async () => {
    const { item, proposal } = await proposalOn();
    const a = f.admin().id;
    await f.inOrg('acme', async (trx) => {
      await insertParties(trx, proposal.proposalId, 1, [
        { itemId: item.itemId, ownerKind: 'user', ownerRef: a },
        { itemId: item.itemId, ownerKind: 'pool', ownerRef: null },
      ]);
      // The same party twice is one row.
      await insertParties(trx, proposal.proposalId, 1, [
        { itemId: item.itemId, ownerKind: 'pool', ownerRef: null },
      ]);
    });
    const first = await f.inOrg('acme', (trx) => listParties(trx, proposal.proposalId, 1));
    expect(first.filter((p) => p.ownerKind === 'pool')).toHaveLength(1);
    await f.inOrg('acme', async (trx) => {
      await deleteParties(trx, proposal.proposalId, 1);
      await insertParties(trx, proposal.proposalId, 2, [
        { itemId: item.itemId, ownerKind: 'user', ownerRef: a },
      ]);
    });
    expect(await f.inOrg('acme', (trx) => listParties(trx, proposal.proposalId, 1))).toEqual([]);
    expect(await f.inOrg('acme', (trx) => listParties(trx, proposal.proposalId, 2))).toHaveLength(
      1,
    );
  });

  it('writes approvals once per approver and revision and marks a party satisfied', async () => {
    const { item, proposal } = await proposalOn();
    const admin = f.admin().id;
    const approvalId = await f.inOrg('acme', async (trx) => {
      await insertParties(trx, proposal.proposalId, 1, [
        { itemId: item.itemId, ownerKind: 'user', ownerRef: admin },
      ]);
      const id = await insertApproval(trx, {
        proposalId: proposal.proposalId,
        revision: 1,
        approverId: admin,
        isSelfApproval: false,
        isOverride: false,
        comment: 'ok',
        satisfied: [{ itemId: item.itemId, ownerKind: 'user', ownerRef: admin }],
      });
      const [party] = await listParties(trx, proposal.proposalId, 1);
      await satisfyParties(trx, [party!.partyId], id);
      return id;
    });
    const parties = await f.inOrg('acme', (trx) => listParties(trx, proposal.proposalId, 1));
    expect(parties[0]?.satisfiedByApprovalId).toBe(approvalId);
    const approvals = await f.inOrg('acme', (trx) => listApprovals(trx, proposal.proposalId, 1));
    expect(approvals).toMatchObject([{ approverId: admin, comment: 'ok', isOverride: false }]);
    await expect(
      f.inOrg('acme', (trx) =>
        insertApproval(trx, {
          proposalId: proposal.proposalId,
          revision: 1,
          approverId: admin,
          isSelfApproval: false,
          isOverride: false,
          satisfied: [],
        }),
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('keeps change requests in order and one support per person', async () => {
    const { proposal } = await proposalOn();
    const admin = f.admin().id;
    await f.inOrg('acme', async (trx) => {
      await insertChangeRequest(trx, {
        proposalId: proposal.proposalId,
        revision: 1,
        requestedBy: admin,
        reason: 'First',
      });
      await insertChangeRequest(trx, {
        proposalId: proposal.proposalId,
        revision: 1,
        requestedBy: admin,
        reason: 'Second',
      });
    });
    const requests = await f.inOrg('acme', (trx) => listChangeRequests(trx, proposal.proposalId));
    expect(requests.map((r) => r.reason)).toEqual(['First', 'Second']);

    const s = {
      proposalId: proposal.proposalId,
      userId: admin,
      role: 'admin' as const,
      teamId: null,
      comment: 'yes',
    };
    expect(await f.inOrg('acme', (trx) => insertSupport(trx, s))).toBe(true);
    expect(await f.inOrg('acme', (trx) => insertSupport(trx, s))).toBe(false);
    expect(await f.inOrg('acme', (trx) => listSupports(trx, proposal.proposalId))).toMatchObject([
      { userId: admin, role: 'admin', comment: 'yes' },
    ]);
  });

  it('links a re-assess request once per original proposal', async () => {
    const { item, proposal } = await proposalOn();
    const link = {
      originalProposalId: proposal.proposalId,
      contextItemId: item.itemId,
      reassessProposalId: proposal.proposalId,
    };
    expect(await f.inOrg('acme', (trx) => insertReassessLink(trx, link))).toBe(true);
    expect(await f.inOrg('acme', (trx) => insertReassessLink(trx, link))).toBe(false);
    expect(
      await f.inOrg('acme', (trx) => findReassessLink(trx, proposal.proposalId)),
    ).toMatchObject({
      contextItemId: item.itemId,
    });
  });

  it('keeps drafts private to their creator, editable and deletable', async () => {
    const mine = f.contributor().id;
    const theirs = f.admin().id;
    const draft = await f.inOrg('acme', (trx) =>
      insertDraft(trx, mine, { kind: 'create', changes: { title: 'Half done' }, reason: null }),
    );
    expect(await f.inOrg('acme', (trx) => getDraft(trx, theirs, draft.draftId))).toBeUndefined();
    const edited = await f.inOrg('acme', (trx) =>
      updateDraft(trx, mine, draft.draftId, {
        kind: 'create',
        changes: { title: 'Better' },
        reason: 'why',
      }),
    );
    expect(edited).toMatchObject({ changes: { title: 'Better' }, reason: 'why' });
    expect(
      await f.inOrg('acme', (trx) =>
        updateDraft(trx, theirs, draft.draftId, { kind: 'create', changes: {} }),
      ),
    ).toBeUndefined();
    expect((await f.inOrg('acme', (trx) => listDrafts(trx, mine))).map((d) => d.draftId)).toContain(
      draft.draftId,
    );
    expect(await f.inOrg('acme', (trx) => deleteDraft(trx, theirs, draft.draftId))).toBe(false);
    expect(await f.inOrg('acme', (trx) => deleteDraft(trx, mine, draft.draftId))).toBe(true);
  });

  it('stores a gap request once per key and resolves it', async () => {
    const by = f.contributor().id;
    const g = {
      raisedBy: by,
      question: 'Who signs off?',
      nearestContextId: null,
      idempotencyKey: randomUUID(),
    };
    const first = await f.inOrg('acme', (trx) => insertGap(trx, g));
    expect(first).toMatchObject({ status: 'open', question: 'Who signs off?' });
    expect(await f.inOrg('acme', (trx) => insertGap(trx, g))).toBeUndefined();
    await f.inOrg('acme', (trx) =>
      resolveGap(trx, first!.gapRequestId, {
        status: 'dismissed',
        by: f.admin().id,
        reason: 'Known',
      }),
    );
    const dismissed = await f.inOrg('acme', (trx) => listGaps(trx, 'dismissed', 10));
    expect(dismissed).toMatchObject([
      { gapRequestId: first!.gapRequestId, resolutionReason: 'Known' },
    ]);
  });

  it('reads default settings and saves new ones', async () => {
    expect(await f.inOrg('globex', (trx) => getSupportSettings(trx))).toEqual({
      supporterCount: 5,
      activePeoplePercent: 10,
    });
    await f.inOrg('globex', (trx) =>
      saveSupportSettings(
        trx,
        { supporterCount: 2, activePeoplePercent: 50 },
        f.admin('globex').id,
      ),
    );
    expect(await f.inOrg('globex', (trx) => getSupportSettings(trx))).toEqual({
      supporterCount: 2,
      activePeoplePercent: 50,
    });
  });

  it('pages the inbox by keyset, and "mine" is what waits for the caller, for a person and for a group', async () => {
    const owner = await f.person('Contributor');
    const member = await f.person('Contributor');
    const groupId = await f.makeGroup([member]);
    const byPerson = await f.item('acme', { owners: [user(owner.id)] });
    const byGroup = await f.item('acme', { owners: [{ kind: 'group', ref_id: groupId }] });
    const p1 = await f.raise(f.contributor(), byPerson);
    const p2 = await f.raise(f.contributor(), byGroup);
    await f.inOrg('acme', async (trx) => {
      await insertParties(trx, p1.proposalId, 1, [
        { itemId: byPerson.itemId, ownerKind: 'user', ownerRef: owner.id },
      ]);
      await insertParties(trx, p2.proposalId, 1, [
        { itemId: byGroup.itemId, ownerKind: 'group', ownerRef: groupId },
      ]);
    });
    const mineFor = (who: typeof owner) =>
      f.inOrg('acme', (trx) => listProposalsPage(trx, { viewer: who, mine: true, limit: 50 }));
    expect((await mineFor(owner)).map((p) => p.proposalId)).toEqual([p1.proposalId]);
    expect((await mineFor(member)).map((p) => p.proposalId)).toEqual([p2.proposalId]);
    expect(await mineFor(f.contributor())).toEqual([]);

    const all = await f.inOrg('acme', (trx) =>
      listProposalsPage(trx, { viewer: f.admin(), limit: 2 }),
    );
    expect(all).toHaveLength(3); // limit + 1: the caller trims and keeps the last as the cursor
    const next = await f.inOrg('acme', (trx) =>
      listProposalsPage(trx, {
        viewer: f.admin(),
        limit: 2,
        after: { at: all[1]!.at, id: all[1]!.proposalId },
      }),
    );
    expect(next.every((p) => !all.slice(0, 2).some((q) => q.proposalId === p.proposalId))).toBe(
      true,
    );
  });
});
