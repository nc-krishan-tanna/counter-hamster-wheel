import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProposalChanges } from '@ce/db/schema';
import { KnowledgeGraphReader, KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** W3 (BR2.3, BR2.5, BR3.3): versions, ownership changes and confirmations, with before/after. */
describe('history', () => {
  let f: KgFixture;
  let item: KgItem;
  let other: KgItem;
  let leaver: string;
  const change = async (changes: ProposalChanges, reason: string) => {
    const p = await f.proposal('acme', { item: await f.current(item.itemId), changes, reason });
    await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, {
        proposalId: p.proposalId,
        approvedBy: f.s.acme.ownerId,
      }),
    );
  };
  const history = () => f.inOrg('acme', (trx) => KnowledgeGraphReader.history(trx, item.itemId));

  beforeAll(async () => {
    f = await kgFixture();
    leaver = (await f.addPerson('acme')).id;
    item = await f.item('acme', {
      title: 'Expenses',
      why: null,
      owners: [
        { kind: 'user', ref_id: f.s.acme.ownerId },
        { kind: 'user', ref_id: leaver },
      ],
    });
    other = await f.item('acme', { title: 'Receipts' });
    await change(
      {
        title: 'Expense claims',
        why: 'Fraud control',
        reviewPeriodDays: 30,
        addLinks: [{ toItemId: other.itemId, linkType: 'depends-on' }],
      },
      'Clearer name',
    );
    await f.removeOwner('acme', await f.current(item.itemId), leaver);
    await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.recordConfirmation(trx, {
        itemId: item.itemId,
        userId: f.s.acme.ownerId,
      }),
    );
    await change(
      { removeLinks: [{ toItemId: other.itemId, linkType: 'depends-on' }] },
      'Not needed',
    );
  });
  afterAll(() => f.close());

  it('lists versions, ownership changes and confirmations newest first', async () => {
    const h = await history();
    expect(h.map((e) => e.kind)).toEqual([
      'version',
      'confirmation',
      'ownership-change',
      'version',
      'version',
    ]);
  });

  it('says who proposed and approved each version, when and why', async () => {
    const [latest] = await history();
    expect(latest).toMatchObject({
      kind: 'version',
      versionNumber: 3,
      proposedBy: f.s.acme.contributorId,
      approvedBy: f.s.acme.ownerId,
      reason: 'Not needed',
    });
    expect(latest!.at).toBeInstanceOf(Date);
  });

  it('labels each difference added, removed or changed, in words', async () => {
    const v2 = (await history()).find((e) => e.kind === 'version' && e.versionNumber === 2)!;
    expect(v2.kind === 'version' && v2.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'title',
          change: 'changed',
          before: 'Expenses',
          after: 'Expense claims',
          text: 'Title changed from "Expenses" to "Expense claims".',
        }),
        expect.objectContaining({ field: 'why', change: 'added', after: 'Fraud control' }),
        expect.objectContaining({
          field: 'reviewPeriodDays',
          change: 'changed',
          before: 90,
          after: 30,
        }),
        expect.objectContaining({
          field: 'links',
          change: 'added',
          text: 'Link "depends-on" to "Receipts" added.',
        }),
      ]),
    );
    const v3 = (await history())[0]!;
    expect(v3.kind === 'version' && v3.changes).toEqual([
      expect.objectContaining({ field: 'links', change: 'removed' }),
    ]);
  });

  it('shows the system ownership change and the confirmation with who and when', async () => {
    const h = await history();
    expect(h.find((e) => e.kind === 'ownership-change')).toMatchObject({
      by: 'system',
      removedOwner: leaver,
      reason: 'owner-deactivated',
    });
    expect(h.find((e) => e.kind === 'confirmation')).toMatchObject({ by: f.s.acme.ownerId });
  });

  it("shows a link change in the other item's history too", async () => {
    const h = await f.inOrg('acme', (trx) => KnowledgeGraphReader.history(trx, other.itemId));
    expect(h.map((e) => e.kind)).toEqual(['link-change', 'link-change', 'version']);
  });

  it('gives the first version no comparison, and nothing for an unknown item', async () => {
    const first = (await history()).at(-1)!;
    expect(first.kind === 'version' && first.changes).toEqual([]);
    expect(
      await f.inOrg('globex', (trx) => KnowledgeGraphReader.history(trx, item.itemId)),
    ).toEqual([]);
  });
});
