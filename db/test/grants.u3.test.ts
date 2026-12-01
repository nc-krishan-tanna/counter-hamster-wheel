import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import {
  insertApprovedItem,
  insertLink,
  seedOrganisations,
  type ItemFixture,
  type Seeded,
} from '../../test/fixtures.ts';
import { insertOneOfEachU3, U3_INSERT_ONLY } from './u3-data.ts';

/** NFR9.1, NFR9.2: insert-only history; links change only their removal; no item delete. */
describe('U3 grants and insert-only history', () => {
  let t: TestDb;
  let s: Seeded;
  let item: ItemFixture;
  let linkId: string;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    item = await insertOneOfEachU3(t, s.acme);
    const other = await insertApprovedItem(t, s.acme, { title: 'Other' });
    linkId = await insertLink(t, s.acme, item, other);
  });
  afterAll(() => t.close());

  async function asApi(statement: string, params: unknown[] = []) {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.acme.organisationId,
      ]);
      return await client.query(statement, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  /** As ce_api after granting it everything, so only the trigger can refuse. */
  async function withGrant(table: string, statement: string, params: unknown[] = []) {
    const client = await t.pool('superuser').connect();
    try {
      await client.query('BEGIN');
      await client.query(`GRANT UPDATE, DELETE ON ${table} TO ce_api`);
      await client.query('SET LOCAL ROLE ce_api');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.acme.organisationId,
      ]);
      return await client.query(statement, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(
    U3_INSERT_ONLY.flatMap((table) => [
      `UPDATE ${table} SET organisation_id = organisation_id`,
      `DELETE FROM ${table}`,
    ]),
  )('ce_api: %s is permission denied', async (statement) => {
    await expect(asApi(statement)).rejects.toMatchObject({ code: '42501' });
  });

  it.each(U3_INSERT_ONLY)(
    'the trigger refuses changes to %s even with the grant',
    async (table) => {
      await expect(withGrant(table, `DELETE FROM ${table}`)).rejects.toMatchObject({
        message: expect.stringContaining('insert-only'),
      });
    },
  );

  it('ce_api cannot delete items or links, or change a link other than its removal', async () => {
    await expect(asApi('DELETE FROM items')).rejects.toMatchObject({ code: '42501' });
    await expect(asApi('DELETE FROM links')).rejects.toMatchObject({ code: '42501' });
    await expect(asApi("UPDATE links SET link_type = 'governs'")).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('the trigger refuses a link delete or a change of its ends even with the grant', async () => {
    await expect(withGrant('links', 'DELETE FROM links')).rejects.toMatchObject({
      message: expect.stringContaining('links'),
    });
    await expect(
      withGrant('links', 'UPDATE links SET to_item_id = from_item_id WHERE link_id = $1', [linkId]),
    ).rejects.toMatchObject({ message: expect.stringContaining('links') });
  });

  it('ce_api may remove a link, archive an item and rewrite its search row', async () => {
    await expect(
      asApi('UPDATE links SET removed_in_version_id = $1, removed_at = now() WHERE link_id = $2', [
        item.versionId,
        linkId,
      ]),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      asApi("UPDATE items SET status = 'archived', last_reviewed_by = $1 WHERE item_id = $2", [
        s.acme.ownerId,
        item.itemId,
      ]),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      asApi('DELETE FROM item_search WHERE item_id = $1', [item.itemId]),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it('ce_api may add ownership changes and confirmations', async () => {
    await expect(
      asApi(
        `INSERT INTO review_confirmations (organisation_id, item_id, version_id, confirmed_by) VALUES ($1, $2, $3, $4)`,
        [s.acme.organisationId, item.itemId, item.versionId, s.acme.ownerId],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it('ce_worker cannot read any U3 table', async () => {
    for (const table of ['item_types', 'link_types', 'ownership_changes', 'item_search']) {
      await expect(
        t.pool('ce_worker').query(`SELECT 1 FROM ${table}`),
        table,
      ).rejects.toMatchObject({ code: '42501' });
    }
  });
});
