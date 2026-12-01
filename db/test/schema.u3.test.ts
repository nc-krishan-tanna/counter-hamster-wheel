import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import {
  insertApprovedItem,
  insertLink,
  seedOrganisations,
  type ItemFixture,
  type Seeded,
} from '../../test/fixtures.ts';

const EXPECTED: Record<string, string[]> = {
  item_types: [
    'organisation_id',
    'type_key',
    'version',
    'name',
    'built_in',
    'fields',
    'status',
    'proposal_id',
    'approved_by',
    'approved_at',
  ],
  link_types: [
    'organisation_id',
    'link_type_key',
    'version',
    'name',
    'built_in',
    'status',
    'proposal_id',
    'approved_by',
    'approved_at',
  ],
  ownership_changes: [
    'ownership_change_id',
    'organisation_id',
    'item_id',
    'removed_owner',
    'reason',
    'became_unowned',
    'occurred_at',
  ],
  review_confirmations: [
    'confirmation_id',
    'organisation_id',
    'item_id',
    'version_id',
    'confirmed_by',
    'confirmed_at',
  ],
  item_search: ['organisation_id', 'item_id', 'document'],
};

const BUILT_IN_TYPES = [
  'business-rule-or-policy',
  'context',
  'decision',
  'glossary-term',
  'person',
  'process',
  'system',
  'team',
];

/** U3 data model (Step 4; entities ItemType, LinkType, OwnershipChange, ReviewConfirmation). */
describe('U3 schema', () => {
  let t: TestDb;
  let s: Seeded;
  let a: ItemFixture;
  let b: ItemFixture;
  const su = (text: string, p: unknown[] = []) => t.pool('ce_migrate').query(text, p);

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    a = await insertApprovedItem(t, s.acme, { title: 'A' });
    b = await insertApprovedItem(t, s.acme, { title: 'B' });
  });
  afterAll(() => t.close());

  it('has every new table with exactly its planned columns', async () => {
    const { rows } = await t
      .pool('superuser')
      .query<{ table_name: string; column_name: string }>(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' ORDER BY ordinal_position",
      );
    for (const [table, columns] of Object.entries(EXPECTED)) {
      expect(
        rows.filter((r) => r.table_name === table).map((r) => r.column_name),
        table,
      ).toEqual(columns);
    }
  });

  it('extends items, item_versions and links with the planned columns', async () => {
    const { rows } = await t
      .pool('superuser')
      .query<{ table_name: string; column_name: string }>(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('items', 'item_versions', 'links')",
      );
    const of = (table: string) =>
      rows.filter((r) => r.table_name === table).map((r) => r.column_name);
    expect(of('items')).toEqual(expect.arrayContaining(['type', 'last_reviewed_by']));
    expect(of('item_versions')).toEqual(
      expect.arrayContaining([
        'type_version',
        'type_fields',
        'applies_to',
        'review_period_days',
        'status',
        'approval_rule',
        'valid_until',
        'still_relevant_while',
        'proposed_by',
        'reason',
      ]),
    );
    expect(of('links')).toEqual(expect.arrayContaining(['added_at', 'removed_at']));
  });

  it('seeds the eight built-in item types and the link types for every organisation', async () => {
    const { rows } = await su(
      `SELECT type_key FROM item_types WHERE organisation_id = $1 AND built_in ORDER BY 1`,
      [s.acme.organisationId],
    );
    expect(rows.map((r) => r.type_key)).toEqual(BUILT_IN_TYPES);
    const links = await su(
      `SELECT link_type_key, status FROM link_types WHERE organisation_id = $1 ORDER BY 1`,
      [s.globex.organisationId],
    );
    expect(links.rows).toEqual([
      { link_type_key: 'applies-to', status: 'retired' },
      { link_type_key: 'depends-on', status: 'active' },
      { link_type_key: 'governs', status: 'active' },
      { link_type_key: 'in-context', status: 'active' },
      { link_type_key: 'owned-by', status: 'active' },
      { link_type_key: 'part-of', status: 'active' },
      { link_type_key: 'relates-to', status: 'active' },
      { link_type_key: 'supersedes', status: 'active' },
    ]);
  });

  it('gives an organisation created later its built-in types too', async () => {
    const { rows } = await su(
      `INSERT INTO organisations (name, address) VALUES ('Initech', 'initech') RETURNING organisation_id`,
    );
    const types = await su(`SELECT count(*)::int AS n FROM item_types WHERE organisation_id = $1`, [
      rows[0]!.organisation_id,
    ]);
    expect(types.rows).toEqual([{ n: 8 }]);
  });

  it('refuses an item whose type the organisation does not have', async () => {
    await expect(
      su(`UPDATE items SET type = 'not-a-type' WHERE item_id = $1`, [a.itemId]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('accepts an organisation-defined item type once it exists', async () => {
    await su(
      `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, proposal_id, approved_by, approved_at)
       VALUES ($1, 'supplier', 1, 'Supplier', false, '[]', $2, $3, now())`,
      [s.acme.organisationId, randomUUID(), s.acme.ownerId],
    );
    await expect(
      su(`UPDATE items SET type = 'supplier' WHERE item_id = $1`, [b.itemId]),
    ).resolves.toBeTruthy();
    await su(`UPDATE items SET type = 'glossary-term' WHERE item_id = $1`, [b.itemId]);
  });

  it('refuses a link of a type the organisation does not have', async () => {
    await expect(insertLink(t, s.acme, a, b, 'no-such-link')).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('allows one live in-context link per item', async () => {
    await insertLink(t, s.acme, a, b, 'in-context');
    const c = await insertApprovedItem(t, s.acme, { title: 'C' });
    await expect(insertLink(t, s.acme, a, c, 'in-context')).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('stamps added_at on a new link and removed_at when it is removed', async () => {
    const id = await insertLink(t, s.acme, b, a, 'relates-to');
    await su(`UPDATE links SET removed_in_version_id = $1 WHERE link_id = $2`, [b.versionId, id]);
    const { rows } = await su(`SELECT added_at, removed_at FROM links WHERE link_id = $1`, [id]);
    expect(rows[0]!.added_at).toBeInstanceOf(Date);
    expect(rows[0]!.removed_at).toBeInstanceOf(Date);
  });

  it('fills a version from its proposal and the organisation settings when not given', async () => {
    const { rows } = await su(
      `SELECT proposed_by, reason, review_period_days, type_version, status FROM item_versions WHERE version_id = $1`,
      [a.versionId],
    );
    expect(rows).toEqual([
      {
        proposed_by: s.acme.ownerId,
        reason: 'fixture',
        review_period_days: 90,
        type_version: 1,
        status: 'active',
      },
    ]);
  });

  it.each([
    ['review_period_days', '0'],
    ['review_period_days', '3651'],
    ['approval_rule', "'anyone'"],
    ['status', "'deleted'"],
    ['still_relevant_while', "repeat('x', 2001)"],
  ])('refuses a version with %s = %s', async (column, value) => {
    const proposal = randomUUID();
    await su(
      `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, idempotency_key, request_hash)
       VALUES ($1, $2, 'change', $3, $4, '{}', 'r', 'person', 'user', $5, $6, 'h')`,
      [proposal, s.acme.organisationId, a.itemId, a.versionId, s.acme.ownerId, proposal],
    );
    await expect(
      su(
        `INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, owners, sources, proposal_id, approved_by, approved_at, ${column})
         VALUES ($1, $2, $3, 99, 't', 'c', '[{"kind":"user","ref_id":"x"}]', '[{"kind":"system","title":"x"}]', $4, $5, now(), ${value})`,
        [randomUUID(), s.acme.organisationId, a.itemId, proposal, s.acme.ownerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('allows the admin-override flag and archived items', async () => {
    await expect(
      su(
        `SELECT 1 FROM pg_constraint WHERE conname = 'item_versions_flags_check' AND pg_get_constraintdef(oid) LIKE '%admin-override%'`,
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      su(`UPDATE items SET status = 'archived' WHERE item_id = $1`, [b.itemId]),
    ).resolves.toBeTruthy();
    await su(`UPDATE items SET status = 'active' WHERE item_id = $1`, [b.itemId]);
  });

  it('has the organisation-first link, version and search indexes', async () => {
    const { rows } = await su(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
        AND indexname IN ('links_from_live_idx', 'links_to_live_idx', 'item_versions_approved_idx', 'links_one_context', 'item_search_document_idx')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.indexname)).toEqual([
      'item_search_document_idx',
      'item_versions_approved_idx',
      'links_from_live_idx',
      'links_one_context',
      'links_to_live_idx',
    ]);
    expect(rows.find((r) => r.indexname === 'item_search_document_idx')!.indexdef).toContain('gin');
    expect(rows.find((r) => r.indexname === 'links_from_live_idx')!.indexdef).toContain(
      '(organisation_id, from_item_id) WHERE (removed_in_version_id IS NULL)',
    );
  });
});
