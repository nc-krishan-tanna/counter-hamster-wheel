import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KnowledgeGraphReader, KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** BR6.6 (FR1.6): temporary contexts with an end date or a condition, for the scheduled check. */
describe('temporary contexts', () => {
  let f: KgFixture;
  let ended: KgItem, conditional: KgItem, open: KgItem, rule: KgItem;
  const asOf = new Date('2026-12-01T12:00:00Z');
  const list = () => f.inOrg('acme', (trx) => KnowledgeGraphReader.temporaryContexts(trx, asOf));

  beforeAll(async () => {
    f = await kgFixture();
    ended = await f.item('acme', {
      title: 'Q4 freeze',
      type: 'context',
      validUntil: '2026-11-30',
      approvalRule: 'context-owners-only',
    });
    conditional = await f.item('acme', {
      title: 'Launch',
      type: 'context',
      stillRelevantWhile: 'Until the product launches',
    });
    open = await f.item('acme', { title: 'Later', type: 'context', validUntil: '2027-01-31' });
    rule = await f.item('acme', { title: 'No new hires' });
    await f.link('acme', rule, ended, 'in-context');
  });
  afterAll(() => f.close());

  it('lists contexts past their end date and those with a condition', async () => {
    const rows = await list();
    expect(rows.map((r) => [r.itemId, r.pastEndDate])).toEqual([
      [ended.itemId, true],
      [conditional.itemId, false],
    ]);
    expect(rows.map((r) => r.itemId)).not.toContain(open.itemId);
  });

  it('keeps the rule of a context past its end date until it is archived', async () => {
    const before = await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.approversFor(trx, { itemId: rule.itemId }),
    );
    expect(before).toMatchObject({ rule: 'context-owners-only', governingContextId: ended.itemId });
    const p = await f.proposal('acme', { item: ended, changes: { status: 'archived' } });
    await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, {
        proposalId: p.proposalId,
        approvedBy: f.s.acme.ownerId,
      }),
    );
    const after = await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.approversFor(trx, { itemId: rule.itemId }),
    );
    expect(after).toMatchObject({ rule: 'item-owners-only', governingContextId: null });
    expect((await list()).map((r) => r.itemId)).not.toContain(ended.itemId);
  });

  it('refuses temporary-context fields on a non-context and a condition over 2,000 characters', async () => {
    const p = await f.proposal('acme', {
      item: rule,
      changes: { validUntil: '2027-01-01', stillRelevantWhile: 'x' },
    });
    await expect(
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.applyApprovedChange(trx, {
          proposalId: p.proposalId,
          approvedBy: f.s.acme.ownerId,
        }),
      ),
    ).rejects.toMatchObject({
      errors: [{ field: 'validUntil' }, { field: 'stillRelevantWhile' }],
    });
    const q = await f.proposal('acme', {
      item: open,
      changes: { stillRelevantWhile: 'y'.repeat(2001), validUntil: '31/01/2027' },
    });
    await expect(
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.applyApprovedChange(trx, {
          proposalId: q.proposalId,
          approvedBy: f.s.acme.ownerId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'validation-failed' });
  });
});
