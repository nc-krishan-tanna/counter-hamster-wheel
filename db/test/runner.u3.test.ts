import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';

/** U3 test runner smoke test: a migrated database answers as ce_api with full-text search on. */
describe('U3 test runner', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(() => t.close());

  it('runs full-text search functions as ce_api', async () => {
    const { rows } = await t
      .pool('ce_api')
      .query(
        "SELECT to_tsvector('english', 'Discounts') @@ websearch_to_tsquery('english', 'discount') AS hit",
      );
    expect(rows).toEqual([{ hit: true }]);
  });
});
