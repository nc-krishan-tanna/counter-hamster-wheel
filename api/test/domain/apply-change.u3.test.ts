import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProposalChanges } from '@ce/db/schema';
import { KnowledgeGraphReader, KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** W1 (BR1.1 to BR1.4, BR2.1, BR3.1 to BR3.3, BR4.1, BR4.2, BR5.0, BR5.1, BR7.1, BR8.5). */
describe('applyApprovedChange', () => {
  let f: KgFixture;
  let owner: string;
  const apply = (proposalId: string, approvedBy = owner) =>
    f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, { proposalId, approvedBy }),
    );
  const create = async (changes: Partial<ProposalChanges> = {}) => {
    const p = await f.proposal('acme', {
      changes: {
        title: 'Refunds',
        type: 'process',
        content: 'Refund within 30 days.',
        owners: [{ kind: 'user', ref_id: owner }],
        ...changes,
      },
    });
    const r = await apply(p.proposalId);
    return { itemId: p.itemId, versionId: r.versionId! };
  };
  const change = async (item: KgItem, changes: ProposalChanges) =>
    apply((await f.proposal('acme', { item, changes })).proposalId);
  const fieldErrors = (e: unknown) =>
    (e as { errors: { field: string }[] }).errors.map((x) => x.field);

  beforeAll(async () => {
    f = await kgFixture();
    owner = f.s.acme.ownerId;
    await f.su(
      `UPDATE organisation_settings SET default_review_period_days = 30 WHERE organisation_id = $1`,
      [f.orgId('acme')],
    );
    await f.su(
      `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, proposal_id, approved_by, approved_at)
       VALUES ($1, 'supplier', 1, 'Supplier', false, $2, $3, $4, now())`,
      [
        f.orgId('acme'),
        JSON.stringify([
          { key: 'vat', label: 'VAT number', kind: 'text', required: true },
          { key: 'rating', label: 'Rating', kind: 'number', required: false },
        ]),
        randomUUID(),
        owner,
      ],
    );
  });
  afterAll(() => f.close());

  it('creates the item with its first version, default review period and search row', async () => {
    const item = await create({ title: 'Refund window' });
    const v = await f.su(
      `SELECT v.version_number, v.review_period_days, v.proposed_by, v.reason, i.last_reviewed_by, i.type
         FROM items i JOIN item_versions v ON v.version_id = i.current_version_id WHERE i.item_id = $1`,
      [item.itemId],
    );
    expect(v.rows[0]).toMatchObject({
      version_number: 1,
      review_period_days: 30,
      proposed_by: f.s.acme.contributorId,
      reason: 'Because it changed',
      last_reviewed_by: owner,
      type: 'process',
    });
    const hits = await f.inOrg('acme', (trx) => KnowledgeGraphReader.search(trx, 'refund window'));
    expect(hits.map((h) => h.itemId)).toContain(item.itemId);
  });

  it('refuses an unknown type and checks type fields against the type version', async () => {
    await expect(create({ type: 'spaceship' })).rejects.toMatchObject({
      code: 'validation-failed',
    });
    const missing = await create({ type: 'supplier' }).catch((e: unknown) => e);
    expect(fieldErrors(missing)).toEqual(['typeFields.vat']);
    const wrongKind = await create({
      type: 'supplier',
      typeFields: { vat: 'GB1', rating: 'high', colour: 'red' },
    }).catch((e: unknown) => e);
    expect(fieldErrors(wrongKind).sort()).toEqual(['typeFields.colour', 'typeFields.rating']);
    const ok = await create({ type: 'supplier', typeFields: { vat: 'GB1', rating: 4 } });
    const { rows } = await f.su(`SELECT type_version FROM item_versions WHERE version_id = $1`, [
      ok.versionId,
    ]);
    expect(rows).toEqual([{ type_version: 1 }]);
  });

  it('refuses a proposal whose base version moved and writes nothing', async () => {
    const item = await create();
    const stale = await f.proposal('acme', { item, changes: { title: 'Second' } });
    await change(item, { title: 'First' });
    await expect(apply(stale.proposalId)).rejects.toMatchObject({ code: 'proposal-out-of-date' });
    const { rows } = await f.su(`SELECT count(*)::int AS n FROM item_versions WHERE item_id = $1`, [
      item.itemId,
    ]);
    expect(rows).toEqual([{ n: 2 }]);
  });

  it('adds a link both ends see, and refuses self, duplicate, retired-type and archived links', async () => {
    const a = await create({ title: 'A' });
    const b = await create({ title: 'B' });
    await change(a, { addLinks: [{ toItemId: b.itemId, linkType: 'depends-on' }] });
    const links = (id: string) => f.inOrg('acme', (trx) => KnowledgeGraphReader.links(trx, id));
    expect((await links(b.itemId)).map((l) => [l.itemId, l.direction])).toEqual([
      [a.itemId, 'incoming'],
    ]);
    const a2 = await f.current(a.itemId);
    for (const [link, field] of [
      [{ toItemId: a.itemId, linkType: 'relates-to' }, 'addLinks[0].toItemId'],
      [{ toItemId: b.itemId, linkType: 'depends-on' }, 'addLinks[0]'],
      [{ toItemId: b.itemId, linkType: 'applies-to' }, 'addLinks[0].linkType'],
    ] as const) {
      const e = await change(a2, { addLinks: [link] }).catch((x: unknown) => x);
      expect(fieldErrors(e), field).toEqual([field]);
    }
    const gone = await create({ title: 'Gone' });
    await change(gone, { status: 'archived' });
    const e = await change(a2, {
      addLinks: [{ toItemId: gone.itemId, linkType: 'relates-to' }],
    }).catch((x: unknown) => x);
    expect(fieldErrors(e)).toEqual(['addLinks[0].toItemId']);
  });

  it('archives an item: out of search, shown archived on the other end, and changed no more', async () => {
    const keep = await create({ title: 'Keeper' });
    const old = await create({ title: 'Obsolete rule' });
    await change(keep, { addLinks: [{ toItemId: old.itemId, linkType: 'supersedes' }] });
    await change(old, { status: 'archived' });
    const hits = await f.inOrg('acme', (trx) => KnowledgeGraphReader.search(trx, 'obsolete'));
    expect(hits).toEqual([]);
    const links = await f.inOrg('acme', (trx) => KnowledgeGraphReader.links(trx, keep.itemId));
    expect(links.map((l) => [l.itemId, l.state])).toEqual([[old.itemId, 'archived']]);
    await expect(change(await f.current(old.itemId), { title: 'Back' })).rejects.toMatchObject({
      code: 'validation-failed',
    });
  });

  it('checks applies-to entries and refuses a Reader as owner', async () => {
    const reader = await f.addPerson('acme', 'Reader');
    const e = await create({
      appliesTo: {
        include: [
          { kind: 'role', ref: 'Approver' },
          { kind: 'role', ref: 'Boss' },
          { kind: 'group', ref: f.s.acme.groupId },
        ],
        except: [{ kind: 'role', ref: 'Reader' } as never],
      },
      owners: [{ kind: 'user', ref_id: reader.id }],
    }).catch((x: unknown) => x);
    expect(fieldErrors(e).sort()).toEqual([
      'appliesTo.except[0]',
      'appliesTo.include[1]',
      'owners',
    ]);
  });

  it('drops an owner deactivated since the proposal, so they are never copied back', async () => {
    const priya = await f.addPerson('acme', 'Contributor');
    const item = await create({
      owners: [
        { kind: 'user', ref_id: priya.id },
        { kind: 'user', ref_id: owner },
      ],
    });
    const p = await f.proposal('acme', { item, changes: { title: 'Renamed' } });
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [priya.id]);
    const r = await apply(p.proposalId);
    const { rows } = await f.su(`SELECT owners FROM item_versions WHERE version_id = $1`, [
      r.versionId,
    ]);
    expect(rows[0]!.owners).toEqual([{ kind: 'user', ref_id: owner }]);
  });
});
