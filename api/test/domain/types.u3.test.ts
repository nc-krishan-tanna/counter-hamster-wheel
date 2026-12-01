import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  KnowledgeGraphReader,
  KnowledgeGraphWriter,
  type TypeChange,
} from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';

/** W6 (BR1.1 to BR1.3, BR3.1): organisation types by Admin-approved proposal, built-ins locked. */
describe('organisation types', () => {
  let f: KgFixture;
  let approver: string;
  const applyType = (typeChange: TypeChange, role = 'Admin', approvedBy = f.s.acme.ownerId) =>
    f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, {
        proposalId: randomUUID(),
        approvedBy,
        approverRole: role,
        typeChange,
      }),
    );
  const create = async (type: string, typeFields: Record<string, unknown> = {}) => {
    const p = await f.proposal('acme', {
      changes: {
        title: `A ${type}`,
        type,
        content: 'c',
        owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
        typeFields,
      },
    });
    await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, {
        proposalId: p.proposalId,
        approvedBy: f.s.acme.ownerId,
      }),
    );
    return f.current(p.itemId);
  };

  beforeAll(async () => {
    f = await kgFixture();
    approver = (await f.addPerson('acme', 'Approver')).id;
  });
  afterAll(() => f.close());

  it('only an Admin may approve a type change', async () => {
    await expect(
      applyType(
        { kind: 'item-type', key: 'supplier', name: 'Supplier', fields: [] },
        'Approver',
        approver,
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses any change to a built-in item or link type', async () => {
    await expect(
      applyType({ kind: 'item-type', key: 'process', name: 'Proc', fields: [] }),
    ).rejects.toMatchObject({ code: 'validation-failed', errors: [{ field: 'key' }] });
    await expect(
      applyType({ kind: 'link-type', key: 'governs', name: 'Rules', retire: true }),
    ).rejects.toMatchObject({ code: 'validation-failed' });
  });

  it('adds a new type version; a newly required field applies only to later changes', async () => {
    await applyType({ kind: 'item-type', key: 'supplier', name: 'Supplier', fields: [] });
    const old = await create('supplier');
    await applyType({
      kind: 'item-type',
      key: 'supplier',
      name: 'Supplier',
      fields: [{ key: 'vat', label: 'VAT', kind: 'text', required: true }],
    });
    const defs = await f.inOrg('acme', (trx) => KnowledgeGraphReader.typeDefinitions(trx));
    expect(defs.itemTypes.find((t) => t.typeKey === 'supplier')).toMatchObject({ version: 2 });
    // The existing version is not re-checked; a change to the item must now give the field.
    const p = await f.proposal('acme', { item: old, changes: { title: 'Renamed' } });
    await expect(
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.applyApprovedChange(trx, {
          proposalId: p.proposalId,
          approvedBy: f.s.acme.ownerId,
        }),
      ),
    ).rejects.toMatchObject({ errors: [{ field: 'typeFields.vat' }] });
  });

  it('retires a type: no new items of it, existing ones still change', async () => {
    await applyType({ kind: 'item-type', key: 'vendor', name: 'Vendor', fields: [] });
    const item = await create('vendor');
    await applyType({ kind: 'item-type', key: 'vendor', name: 'Vendor', fields: [], retire: true });
    await expect(create('vendor')).rejects.toMatchObject({ errors: [{ field: 'type' }] });
    const p = await f.proposal('acme', { item, changes: { title: 'Still usable' } });
    await expect(
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.applyApprovedChange(trx, {
          proposalId: p.proposalId,
          approvedBy: f.s.acme.ownerId,
        }),
      ),
    ).resolves.toMatchObject({ versionId: expect.any(String) });
    const defs = await f.inOrg('acme', (trx) => KnowledgeGraphReader.typeDefinitions(trx));
    expect(defs.itemTypes.map((t) => t.typeKey)).not.toContain('vendor');
  });

  it('adds and retires an organisation link type', async () => {
    await applyType({ kind: 'link-type', key: 'funds', name: 'Funds' });
    let defs = await f.inOrg('acme', (trx) => KnowledgeGraphReader.typeDefinitions(trx));
    expect(defs.linkTypes.map((t) => t.linkTypeKey)).toContain('funds');
    await applyType({ kind: 'link-type', key: 'funds', name: 'Funds', retire: true });
    defs = await f.inOrg('acme', (trx) => KnowledgeGraphReader.typeDefinitions(trx));
    expect(defs.linkTypes.map((t) => t.linkTypeKey)).not.toContain('funds');
  });

  it("keeps an organisation's types its own", async () => {
    const defs = await f.inOrg('globex', (trx) => KnowledgeGraphReader.typeDefinitions(trx));
    expect(defs.itemTypes.map((t) => t.typeKey)).not.toContain('supplier');
  });
});
