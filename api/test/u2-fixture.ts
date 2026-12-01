/**
 * U2 test fixture below the HTTP layer: a database of its own with acme and globex seeded, the
 * api's pool (ce_api), Tenancy's system pool (ce_system), and helpers to run inside one
 * organisation and to arrange rows as the superuser.
 */
import { randomUUID } from 'node:crypto';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { createDb, type Db } from '../src/db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../src/db/with-organisation.ts';

export type OrgName = 'acme' | 'globex';

export interface U2Fixture {
  t: TestDb;
  s: Seeded;
  db: Db;
  sys: Db;
  inOrg<T>(org: OrgName, fn: (trx: OrgTransaction) => Promise<T>): Promise<T>;
  /** Arrange rows as the superuser (row-level security does not apply). */
  su(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  /** A new active person in `org` with the given own role; returns their id and email. */
  addPerson(org: OrgName, role?: string, email?: string): Promise<{ id: string; email: string }>;
  addOperator(): Promise<string>;
  close(): Promise<void>;
}

export async function u2Fixture(): Promise<U2Fixture> {
  const t = await freshDatabase();
  const s = await seedOrganisations(t);
  const db = createDb(t.url('ce_api'));
  const sys = createDb(t.url('ce_system'), 2);
  const su = async (text: string, params: unknown[] = []) =>
    t.pool('superuser').query(text, params);
  return {
    t,
    s,
    db,
    sys,
    inOrg: (org, fn) => withOrganisation(db, s[org].organisationId, fn),
    su,
    async addPerson(org, role = 'Contributor', email = `p-${randomUUID()}@${org}.example`) {
      const id = randomUUID();
      await su(
        `INSERT INTO "user" (id, name, email, "emailVerified", organisation_id, role) VALUES ($1, $2, $3, true, $4, $5)`,
        [id, `Person ${id.slice(0, 6)}`, email, s[org].organisationId, role],
      );
      return { id, email };
    },
    async addOperator() {
      const id = randomUUID();
      await su(
        `INSERT INTO operator_user (id, name, email, "emailVerified", "twoFactorEnabled") VALUES ($1, 'Op', $2, true, true)`,
        [id, `op-${id}@ops.example`],
      );
      return id;
    },
    async close() {
      await db.destroy();
      await sys.destroy();
      await t.close();
    },
  };
}
