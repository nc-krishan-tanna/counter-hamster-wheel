import { randomUUID } from 'node:crypto';
import type { ApprovalRule, OwnerRef } from '@ce/db/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalPartiesFor, KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** U6 security design (Parties per context rule) and functional spec (C7, additive): U3's changes. */
describe('U3 additive changes for U6', () => {
  let f: KgFixture;
  const user = (id: string): OwnerRef => ({ kind: 'user', ref_id: id });
  const group = (id: string): OwnerRef => ({ kind: 'group', ref_id: id });
  const partiesOf = (target: Parameters<typeof approvalPartiesFor>[1]) =>
    f.inOrg('acme', (trx) => approvalPartiesFor(trx, target));

  async function makeGroup(members: { id: string }[]) {
    const groupId = randomUUID();
    await f.su(`INSERT INTO groups (group_id, organisation_id, name) VALUES ($1, $2, $3)`, [
      groupId,
      f.orgId('acme'),
      `g-${groupId}`,
    ]);
    for (const m of members)
      await f.su(
        `INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)`,
        [f.orgId('acme'), groupId, m.id],
      );
    return groupId;
  }
  /** An item in a context that carries `rule` and is owned by `ctxOwner`. */
  async function inContext(rule: ApprovalRule | null, ctxOwner: OwnerRef, owners: OwnerRef[]) {
    const ctx = await f.item('acme', { type: 'context', owners: [ctxOwner], approvalRule: rule });
    const item = await f.item('acme', { owners });
    await f.link('acme', item, ctx, 'in-context');
    return { ctx, item };
  }

  beforeAll(async () => {
    f = await kgFixture();
  });
  afterAll(() => f.close());

  it('returns each owner entry with its active people, groups expanded', async () => {
    const a = await f.addPerson('acme');
    const b = await f.addPerson('acme');
    const g = await makeGroup([b]);
    const item = await f.item('acme', { owners: [user(a.id), group(g)] });
    const parties = await partiesOf({ itemId: item.itemId });
    expect(parties.itemParties).toEqual([
      { ownerKind: 'user', ownerRef: a.id, people: [a.id] },
      { ownerKind: 'group', ownerRef: g, people: [b.id] },
    ]);
    expect(parties.contextParties).toEqual([]);
    expect(parties.unowned).toBe(false);
  });

  it('drops entries with nobody active: an emptied group, a deactivated person, an agent', async () => {
    const live = await f.addPerson('acme');
    const gone = await f.addPerson('acme');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const emptied = await makeGroup([gone]);
    const agent = f.s.acme.agent.serviceAccountId;
    const item = await f.item('acme', {
      owners: [user(live.id), user(gone.id), group(emptied), { kind: 'agent', ref_id: agent }],
    });
    const parties = await partiesOf({ itemId: item.itemId });
    expect(parties.itemParties.map((p) => p.ownerRef)).toEqual([live.id]);
    const onlyGone = await f.item('acme', { owners: [user(gone.id)] });
    expect(await partiesOf({ itemId: onlyGone.itemId })).toMatchObject({
      itemParties: [],
      unowned: true,
    });
  });

  it('returns the context for the no-rule fallback and its owners as context parties', async () => {
    const a = await f.addPerson('acme');
    const c = await f.addPerson('acme');
    const { ctx, item } = await inContext(null, user(c.id), [user(a.id)]);
    const parties = await partiesOf({ itemId: item.itemId });
    expect(parties).toMatchObject({
      rule: 'item-or-context-owners',
      governingContextId: null,
      contextItemId: ctx.itemId,
    });
    expect(parties.itemParties.map((p) => p.ownerRef)).toEqual([a.id]);
    expect(parties.contextParties.map((p) => p.ownerRef)).toEqual([c.id]);
    // A create names its context and its proposed owners.
    const create = await partiesOf({ owners: [user(a.id)], contextId: ctx.itemId });
    expect(create.contextItemId).toBe(ctx.itemId);
  });

  it.each(['item-owners-only', 'context-owners-only', 'item-or-context-owners'] as const)(
    'agrees with approversFor on people, rule and governing context under %s',
    async (rule) => {
      const a = await f.addPerson('acme');
      const c = await f.addPerson('acme');
      const { ctx, item } = await inContext(rule, user(c.id), [user(a.id)]);
      const [parties, approvers] = await f.inOrg('acme', async (trx) => [
        await approvalPartiesFor(trx, { itemId: item.itemId }),
        await KnowledgeGraphWriter.approversFor(trx, { itemId: item.itemId }),
      ]);
      const people = [...parties.itemParties, ...parties.contextParties].flatMap((p) => p.people);
      expect([...new Set(people)].sort()).toEqual(approvers!.approvers);
      expect(parties).toMatchObject({
        rule: approvers!.rule,
        governingContextId: approvers!.governingContextId,
      });
      expect(parties.contextItemId).toBe(ctx.itemId);
      expect(parties.itemParties.length > 0).toBe(rule !== 'context-owners-only');
      expect(parties.contextParties.length > 0).toBe(rule !== 'item-owners-only');
    },
  );

  describe('applyApprovedChange', () => {
    const apply = (input: Parameters<typeof KnowledgeGraphWriter.applyApprovedChange>[1]) =>
      f.inOrg('acme', (trx) => KnowledgeGraphWriter.applyApprovedChange(trx, input));
    const version = async (versionId: string) =>
      (
        await f.su(
          `SELECT approved_by, flags, version_number, title, owners FROM item_versions WHERE version_id = $1`,
          [versionId],
        )
      ).rows[0]!;

    it('takes a list of approvals: the last approver is approved_by and a self-approval is flagged', async () => {
      const a = await f.addPerson('acme');
      const b = await f.addPerson('acme');
      const item = await f.item('acme', { owners: [user(a.id), user(b.id)] });
      const p = await f.proposal('acme', {
        item,
        changes: { title: 'Two owners agreed' },
        proposerId: a.id,
      });
      const { versionId } = await apply({
        proposalId: p.proposalId,
        approvedBy: b.id,
        approvals: [{ approverId: a.id, isSelfApproval: true }, { approverId: b.id }],
      });
      expect(await version(versionId!)).toMatchObject({
        approved_by: b.id,
        flags: ['self-approved'],
        title: 'Two owners agreed',
      });
    });

    it('refuses a list whose last approval is not approvedBy', async () => {
      const a = await f.addPerson('acme');
      const b = await f.addPerson('acme');
      const item = await f.item('acme', { owners: [user(a.id)] });
      const p = await f.proposal('acme', { item, changes: { title: 'x' } });
      await expect(
        apply({
          proposalId: p.proposalId,
          approvedBy: a.id,
          approvals: [{ approverId: a.id }, { approverId: b.id }],
        }),
      ).rejects.toThrow(/last approval/);
    });

    it('applies on top of the current version only when confirmedReplaces names it', async () => {
      const a = await f.addPerson('acme');
      const item = await f.item('acme', { owners: [user(a.id)], title: 'Old' });
      const p = await f.proposal('acme', { item, changes: { content: 'Replacement text' } });
      const moved: KgItem = await f.version('acme', item, {
        owners: [user(a.id)],
        title: 'Moved on',
      });
      await expect(apply({ proposalId: p.proposalId, approvedBy: a.id })).rejects.toMatchObject({
        code: 'proposal-out-of-date',
      });
      await expect(
        apply({ proposalId: p.proposalId, approvedBy: a.id, confirmedReplaces: item.versionId }),
      ).rejects.toMatchObject({ code: 'proposal-out-of-date' });
      const { versionId } = await apply({
        proposalId: p.proposalId,
        approvedBy: a.id,
        confirmedReplaces: moved.versionId,
      });
      // The current version's title is kept; the proposal's content replaces it.
      expect(await version(versionId!)).toMatchObject({ version_number: 3, title: 'Moved on' });
    });

    it('lets a create have no owners (BR1.5) but still refuses to leave an owned item with none', async () => {
      const p = await f.proposal('acme', {
        kind: 'create',
        changes: { title: 'Nobody owns me', type: 'process', content: 'Text' },
      });
      const { versionId, itemId } = await apply({
        proposalId: p.proposalId,
        approvedBy: f.s.acme.ownerId,
      });
      expect((await version(versionId!)).owners).toEqual([]);
      const owners = await f.inOrg('acme', (trx) => KnowledgeGraphWriter.owners(trx, [itemId!]));
      expect(owners.get(itemId!)).toEqual({ owners: [], unowned: true });

      const gone = await f.addPerson('acme');
      const owned = await f.item('acme', { owners: [user(gone.id)] });
      await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
      const change = await f.proposal('acme', { item: owned, changes: { title: 'Retitled' } });
      await expect(
        apply({ proposalId: change.proposalId, approvedBy: f.s.acme.ownerId }),
      ).rejects.toMatchObject({ code: 'validation-failed' });
    });
  });
});
