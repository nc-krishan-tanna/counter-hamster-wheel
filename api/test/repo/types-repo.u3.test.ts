import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activeTypeDefinitions,
  insertItemTypeVersion,
  itemTypeAt,
  latestItemType,
  latestLinkType,
} from '../../src/knowledge-graph/repo/types.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';

/** BR1.1, BR1.3, BR3.1: item and link types, versioned per organisation. */
describe('types repository', () => {
  let f: KgFixture;
  beforeAll(async () => {
    f = await kgFixture();
    const add = (version: number, status: string, fields: object[]) =>
      f.su(
        `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, status, proposal_id, approved_by, approved_at)
         VALUES ($1, 'supplier', $2, 'Supplier', false, $3, $4, $5, $6, now())`,
        [f.orgId('acme'), version, JSON.stringify(fields), status, randomUUID(), f.s.acme.ownerId],
      );
    await add(1, 'active', []);
    await add(2, 'active', [{ key: 'vat', label: 'VAT', kind: 'text', required: true }]);
    await f.su(
      `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, status, proposal_id, approved_by, approved_at)
       VALUES ($1, 'old-thing', 1, 'Old', false, '[]', 'retired', $2, $3, now())`,
      [f.orgId('acme'), randomUUID(), f.s.acme.ownerId],
    );
  });
  afterAll(() => f.close());

  it('lists the latest version of each active type, built-in and organisation', async () => {
    const defs = await f.inOrg('acme', (trx) => activeTypeDefinitions(trx));
    const supplier = defs.itemTypes.find((t) => t.typeKey === 'supplier');
    expect(supplier).toMatchObject({ version: 2, builtIn: false, fields: [{ key: 'vat' }] });
    expect(defs.itemTypes.map((t) => t.typeKey)).toContain('context');
    expect(defs.itemTypes.map((t) => t.typeKey)).not.toContain('old-thing');
    expect(defs.linkTypes.map((t) => t.linkTypeKey)).toContain('in-context');
    expect(defs.linkTypes.map((t) => t.linkTypeKey)).not.toContain('applies-to');
  });

  it('reads the latest version of a type even when it is retired', async () => {
    expect(await f.inOrg('acme', (trx) => latestItemType(trx, 'old-thing'))).toMatchObject({
      status: 'retired',
      version: 1,
    });
    expect(await f.inOrg('acme', (trx) => latestLinkType(trx, 'applies-to'))).toMatchObject({
      status: 'retired',
      builtIn: true,
    });
  });

  it('reads a given type version and nothing for an unknown type', async () => {
    expect(await f.inOrg('acme', (trx) => itemTypeAt(trx, 'supplier', 1))).toMatchObject({
      fields: [],
    });
    expect(await f.inOrg('acme', (trx) => latestItemType(trx, 'nope'))).toBeUndefined();
  });

  it("never shows another organisation's types", async () => {
    expect(await f.inOrg('globex', (trx) => latestItemType(trx, 'supplier'))).toBeUndefined();
  });

  it('adds a type version as the api role', async () => {
    await f.inOrg('acme', (trx) =>
      insertItemTypeVersion(trx, {
        typeKey: 'supplier',
        version: 3,
        name: 'Supplier',
        fields: [],
        status: 'retired',
        proposalId: randomUUID(),
        approvedBy: f.s.acme.ownerId,
        approvedAt: new Date(),
      }),
    );
    expect(await f.inOrg('acme', (trx) => latestItemType(trx, 'supplier'))).toMatchObject({
      version: 3,
      status: 'retired',
    });
  });
});
