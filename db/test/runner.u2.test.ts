import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';

/** U2 test runner smoke test: the ce_system role exists, logs in, and reads no table (NFR14.2). */
describe('U2 test runner', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await freshDatabase();
  });
  afterAll(() => t.close());

  it('connects as ce_system', async () => {
    const { rows } = await t.pool('ce_system').query('SELECT 1 AS one, current_user AS who');
    expect(rows).toEqual([{ one: 1, who: 'ce_system' }]);
  });

  it('gives ce_system no table rights: SELECT on organisations is refused', async () => {
    await expect(t.pool('ce_system').query('SELECT 1 FROM organisations')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('creates ce_system without BYPASSRLS, superuser or role creation', async () => {
    const { rows } = await t
      .pool('superuser')
      .query(
        "SELECT rolsuper, rolcreaterole, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'ce_system'",
      );
    expect(rows).toEqual([
      { rolsuper: false, rolcreaterole: false, rolbypassrls: false, rolcanlogin: true },
    ]);
  });
});
