import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { createConfirmations } from '../../src/freshness/index.ts';
import { KnowledgeGraphReader } from '../../src/knowledge-graph/index.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

/** W3 (BR3.1, BR3.2): "still correct" confirmations. */
describe('confirm still correct', () => {
  let f: U7Fixture;
  let confirmations: ReturnType<typeof createConfirmations>;

  beforeAll(async () => {
    f = await u7Fixture();
    confirmations = createConfirmations({ db: f.db });
  });
  afterAll(() => f.close());
  beforeEach(() => f.reset());

  const person = async (role: string) => {
    const p = await f.addPerson('acme', role);
    const principal: Principal = {
      kind: 'user',
      id: p.id,
      role,
      organisationId: f.orgId('acme'),
    };
    return principal;
  };
  const staleOwnedBy = (owners: { kind: 'user' | 'group' | 'agent'; ref_id: string }[]) =>
    f.item('acme', { approvedAt: daysAgo(31), reviewPeriodDays: 30, owners });
  const code = (p: Promise<unknown>) =>
    p.then(
      () => 'allowed',
      (e: { code?: string }) => e.code,
    );

  it('AC5.4.1: the owner confirms a stale item, which is then fresh with its review date reset', async () => {
    const owner = await person('Contributor');
    const item = await staleOwnedBy([{ kind: 'user', ref_id: owner.id }]);
    const before = Date.now();
    const result = await confirmations.confirm(owner, item.itemId);
    expect(result.itemId).toBe(item.itemId);
    expect(result.lastReviewedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(result.dueAt.getTime()).toBe(result.lastReviewedAt.getTime() + 30 * DAY);
    const view = await withOrganisation(f.db, f.orgId('acme'), (trx) =>
      KnowledgeGraphReader.readItem(trx, item.itemId, { role: 'Contributor' }),
    );
    expect(view?.freshness).toBe('fresh');
    expect(view?.lastReviewedBy).toBe(owner.id);
  });

  it('AC5.4.2: the item history shows who confirmed and when', async () => {
    const owner = await person('Contributor');
    const item = await staleOwnedBy([{ kind: 'user', ref_id: owner.id }]);
    const result = await confirmations.confirm(owner, item.itemId);
    const history = await withOrganisation(f.db, f.orgId('acme'), (trx) =>
      KnowledgeGraphReader.history(trx, item.itemId),
    );
    expect(history).toContainEqual(
      expect.objectContaining({ kind: 'confirmation', by: owner.id, at: result.lastReviewedAt }),
    );
  });

  it('AC5.4.3: a Reader is refused, even when listed as an owner', async () => {
    const reader = await person('Reader');
    const item = await staleOwnedBy([{ kind: 'user', ref_id: reader.id }]);
    expect(await code(confirmations.confirm(reader, item.itemId))).toBe('forbidden');
  });

  it('a member of an owning group may confirm; a non-owner Contributor may not', async () => {
    const member = await person('Contributor');
    const outsider = await person('Contributor');
    const group = await f.group('acme', [member.id]);
    const item = await staleOwnedBy([{ kind: 'group', ref_id: group }]);
    expect(await code(confirmations.confirm(outsider, item.itemId))).toBe('forbidden');
    expect(await code(confirmations.confirm(member, item.itemId))).toBe('allowed');
  });

  it('a non-owner Approver may not confirm an owned item', async () => {
    const owner = await person('Contributor');
    const approver = await person('Approver');
    const item = await staleOwnedBy([{ kind: 'user', ref_id: owner.id }]);
    expect(await code(confirmations.confirm(approver, item.itemId))).toBe('forbidden');
  });

  it('on an unowned item an Approver and an Admin may, and a Contributor may not', async () => {
    const gone = await person('Contributor');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const item = await staleOwnedBy([{ kind: 'user', ref_id: gone.id }]);
    expect(await code(confirmations.confirm(await person('Contributor'), item.itemId))).toBe(
      'forbidden',
    );
    expect(await code(confirmations.confirm(await person('Approver'), item.itemId))).toBe(
      'allowed',
    );
    expect(await code(confirmations.confirm(await person('Admin'), item.itemId))).toBe('allowed');
  });

  it('an unknown, malformed, archived or other-organisation item is not found before any role check', async () => {
    const reader = await person('Reader');
    const archived = await staleOwnedBy([{ kind: 'user', ref_id: reader.id }]);
    await f.version('acme', archived, { status: 'archived' });
    const theirs = await f.item('globex', { approvedAt: daysAgo(31), reviewPeriodDays: 30 });
    for (const id of [randomUUID(), 'not-a-uuid', archived.itemId, theirs.itemId])
      expect(await code(confirmations.confirm(reader, id))).toBe('not-found');
  });

  it('a service account is refused', async () => {
    const owner = await person('Contributor');
    const item = await staleOwnedBy([{ kind: 'user', ref_id: owner.id }]);
    const agent: Principal = { ...owner, kind: 'service-account', id: randomUUID() };
    expect(await code(confirmations.confirm(agent, item.itemId))).toBe('forbidden');
  });
});
