import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { u3Api, type U3Api } from './u3-harness.ts';

/** BR1.1, BR3.1: the active item and link types, and items of an organisation type. */
describe('type routes', () => {
  let f: U3Api;
  beforeAll(async () => {
    f = await u3Api();
    await f.t.pool('superuser').query(
      `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, proposal_id, approved_by, approved_at)
       VALUES ($1, 'supplier', 1, 'Supplier', false, $2, $3, $4, now())`,
      [
        f.s.acme.organisationId,
        JSON.stringify([{ key: 'vat', label: 'VAT', kind: 'text', required: true }]),
        randomUUID(),
        f.s.acme.ownerId,
      ],
    );
  });
  afterAll(() => f.close());

  it('GET /v1/item-types lists built-in and organisation types with their fields', async () => {
    const body = (await f.get('acme', '/v1/item-types')).json();
    const keys = body.itemTypes.map((t: { typeKey: string }) => t.typeKey);
    expect(keys).toEqual(expect.arrayContaining(['context', 'process', 'supplier']));
    expect(body.itemTypes.find((t: { typeKey: string }) => t.typeKey === 'supplier')).toMatchObject(
      {
        builtIn: false,
        fields: [{ key: 'vat', required: true }],
      },
    );
  });

  it('GET /v1/link-types lists active link types, not the retired applies-to', async () => {
    const keys = (await f.get('acme', '/v1/link-types'))
      .json()
      .linkTypes.map((t: { linkTypeKey: string }) => t.linkTypeKey);
    expect(keys).toEqual(expect.arrayContaining(['in-context', 'governs', 'supersedes']));
    expect(keys).not.toContain('applies-to');
  });

  it('accepts an organisation type in a proposal and refuses its missing required field', async () => {
    const missing = await f.propose('acme', {
      kind: 'create',
      reason: 'r',
      changes: {
        title: 'Acme Ltd',
        type: 'supplier',
        content: 'c',
        owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
      },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json).toMatchObject({ errors: [{ field: 'typeFields.vat' }] });
    const item = await f.create('acme', { type: 'supplier', typeFields: { vat: 'GB123' } });
    expect((await f.get('acme', `/v1/items?type=supplier`)).json().items).toEqual([
      expect.objectContaining({ itemId: item.itemId }),
    ]);
  });
});
