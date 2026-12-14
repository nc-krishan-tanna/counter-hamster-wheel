import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildParties,
  isSatisfied,
  openPartiesFor,
  type PartyRow,
} from '../../src/proposals/parties.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { u6Fixture, group, user, type U6Fixture } from './setup.ts';

/** Step 13, security-design.md "Parties per context rule": which owner entries must approve. */
describe('approval parties', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const build = (p: { kind: string; itemId: string; changes: object }) =>
    f.inOrg('acme', (trx) => buildParties(trx, p as Parameters<typeof buildParties>[1]));
  const asRows = (parties: Awaited<ReturnType<typeof build>>): PartyRow[] =>
    parties.map((p) => ({ ...p, partyId: randomUUID(), revision: 1, satisfiedByApprovalId: null }));
  const satisfy = (rows: PartyRow[], match: (p: PartyRow) => boolean): PartyRow[] =>
    rows.map((p) => (match(p) ? { ...p, satisfiedByApprovalId: randomUUID() } : p));
  const kinds = (parties: { ownerKind: string; ownerRef: string | null }[]) =>
    parties.map((p) => `${p.ownerKind}:${p.ownerRef ?? ''}`).sort();

  it('item-owners-only: one party per owner entry of the item, the context adds none', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const c = await f.person('Contributor');
    const { item } = await f.inContext('item-owners-only', user(c.id), [user(a.id), user(b.id)]);
    const parties = await build({ kind: 'change', itemId: item.itemId, changes: {} });
    expect(kinds(parties)).toEqual(
      kinds([
        { ownerKind: 'user', ownerRef: a.id },
        { ownerKind: 'user', ownerRef: b.id },
      ]),
    );
  });

  it('context-owners-only: the context owners are the parties, the item owners are not', async () => {
    const a = await f.person('Contributor');
    const c = await f.person('Contributor');
    const { item } = await f.inContext('context-owners-only', user(c.id), [user(a.id)]);
    const parties = await build({ kind: 'change', itemId: item.itemId, changes: {} });
    expect(kinds(parties)).toEqual([`user:${c.id}`]);
  });

  it('item-or-context-owners: the item parties plus one context party that satisfies the whole item', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const c = await f.person('Contributor');
    const { ctx, item } = await f.inContext('item-or-context-owners', user(c.id), [
      user(a.id),
      user(b.id),
    ]);
    const parties = await build({ kind: 'change', itemId: item.itemId, changes: {} });
    expect(kinds(parties)).toEqual(
      [`context:${ctx.itemId}`, `user:${a.id}`, `user:${b.id}`].sort(),
    );
    const rows = asRows(parties);
    expect(isSatisfied(rows)).toBe(false);
    expect(isSatisfied(satisfy(rows, (p) => p.ownerKind === 'context'))).toBe(true);
    expect(isSatisfied(satisfy(rows, (p) => p.ownerRef === a.id))).toBe(false);
    expect(isSatisfied(satisfy(rows, (p) => p.ownerKind === 'user'))).toBe(true);
  });

  it('with no rule anywhere, the nearest context behaves as item-or-context-owners', async () => {
    const a = await f.person('Contributor');
    const c = await f.person('Contributor');
    const { ctx, item } = await f.inContext(null, user(c.id), [user(a.id)]);
    const parties = await build({ kind: 'change', itemId: item.itemId, changes: {} });
    expect(kinds(parties)).toEqual([`context:${ctx.itemId}`, `user:${a.id}`].sort());
  });

  it('never lets an item be satisfied with no approval: nobody active gives the pool or the context', async () => {
    const gone = await f.person('Contributor');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const lone = await f.item('acme', { owners: [user(gone.id)] });
    const pool = await build({ kind: 'change', itemId: lone.itemId, changes: {} });
    expect(pool).toEqual([{ itemId: lone.itemId, ownerKind: 'pool', ownerRef: null }]);
    expect(isSatisfied(asRows(pool))).toBe(false);

    const c = await f.person('Contributor');
    const { ctx, item } = await f.inContext('item-or-context-owners', user(c.id), [user(gone.id)]);
    expect(kinds(await build({ kind: 'change', itemId: item.itemId, changes: {} }))).toEqual([
      `context:${ctx.itemId}`,
    ]);
    expect(isSatisfied([])).toBe(false);
  });

  it('counts a group once, however many members it has', async () => {
    const m1 = await f.person('Contributor');
    const m2 = await f.person('Contributor');
    const g = await f.makeGroup([m1, m2]);
    const item = await f.item('acme', { owners: [group(g)] });
    const parties = await build({ kind: 'change', itemId: item.itemId, changes: {} });
    expect(parties).toEqual([{ itemId: item.itemId, ownerKind: 'group', ownerRef: g }]);
    const rows = asRows(parties);
    expect(
      (await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, m1.id))).map((p) => p.ownerRef),
    ).toEqual([g]);
    expect(
      (await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, m2.id))).map((p) => p.ownerRef),
    ).toEqual([g]);
  });

  it('a link proposal has the parties of both ends and needs both satisfied', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const from = await f.item('acme', { owners: [user(a.id)] });
    const to = await f.item('acme', { owners: [user(b.id)] });
    const parties = await build({
      kind: 'add-link',
      itemId: from.itemId,
      changes: { addLinks: [{ toItemId: to.itemId, linkType: 'relates-to' }] },
    });
    expect(parties).toEqual(
      expect.arrayContaining([
        { itemId: from.itemId, ownerKind: 'user', ownerRef: a.id },
        { itemId: to.itemId, ownerKind: 'user', ownerRef: b.id },
      ]),
    );
    const rows = asRows(parties);
    expect(isSatisfied(satisfy(rows, (p) => p.itemId === from.itemId))).toBe(false);
    expect(isSatisfied(satisfy(rows, () => true))).toBe(true);
  });

  it('one person who satisfies several parties approves them all, and not the ones they cannot', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const g = await f.makeGroup([a]);
    const item = await f.item('acme', { owners: [user(a.id), group(g), user(b.id)] });
    const rows = asRows(await build({ kind: 'change', itemId: item.itemId, changes: {} }));
    const mine = await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, a.id));
    expect(kinds(mine)).toEqual([`group:${g}`, `user:${a.id}`].sort());
    const done = satisfy(rows, (p) => mine.some((m) => m.partyId === p.partyId));
    expect(await f.inOrg('acme', (trx) => openPartiesFor(trx, done, a.id))).toEqual([]);
    expect(isSatisfied(done)).toBe(false);
  });

  it('a create has the parties of its proposed owners and its context; an unowned one has the pool', async () => {
    const a = await f.person('Contributor');
    const c = await f.person('Contributor');
    const ctx = await f.item('acme', { type: 'context', owners: [user(c.id)] });
    const owned = await build({
      kind: 'create',
      itemId: randomUUID(),
      changes: {
        owners: [user(a.id)],
        addLinks: [{ toItemId: ctx.itemId, linkType: 'in-context' }],
      },
    });
    expect(kinds(owned)).toEqual([`context:${ctx.itemId}`, `user:${a.id}`].sort());
    const unowned = await build({ kind: 'create', itemId: randomUUID(), changes: {} });
    expect(unowned).toMatchObject([{ ownerKind: 'pool', ownerRef: null }]);
  });

  it('a re-assess request has one party: the owners of the context', async () => {
    const c = await f.person('Contributor');
    const ctx = await f.item('acme', { type: 'context', owners: [user(c.id)] });
    const parties = await build({ kind: 'reassess', itemId: ctx.itemId, changes: {} });
    expect(parties).toEqual([{ itemId: ctx.itemId, ownerKind: 'context', ownerRef: ctx.itemId }]);
    const rows = asRows(parties);
    expect((await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, c.id))).length).toBe(1);
    const other = await f.person('Contributor');
    expect(await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, other.id))).toEqual([]);
  });

  it('a proposal that existed before migration 0023 (no stored parties) gets the full rule on first action: one item owner cannot apply it', async () => {
    const a = await f.person('Contributor');
    const c = await f.person('Contributor');
    const { item } = await f.inContext('context-owners-only', user(c.id), [user(a.id)]);
    const p = await f.raise(f.contributor(), item, { title: 'Changed' });
    await f.su(`DELETE FROM approval_parties WHERE proposal_id = $1`, [p.proposalId]);
    const ifMatch = etagOf(
      await f.inOrg('acme', async (trx) => (await getProposal(trx, p.proposalId))!),
    );
    await expect(
      decide(f.db, a, { proposalId: p.proposalId, outcome: 'approve', ifMatch }),
    ).rejects.toMatchObject({ code: 'not-an-approver' });
    const done = await decide(f.db, c, { proposalId: p.proposalId, outcome: 'approve', ifMatch });
    expect(done.proposal.status).toBe('approved');
  });

  it('the pool is satisfied by Approvers and Admins and nobody else', async () => {
    const approver = await f.person('Approver');
    const contributor = await f.person('Contributor');
    const rows = asRows([{ itemId: randomUUID(), ownerKind: 'pool', ownerRef: null }]);
    expect(await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, approver.id))).toHaveLength(1);
    expect(await f.inOrg('acme', (trx) => openPartiesFor(trx, rows, contributor.id))).toEqual([]);
  });
});
