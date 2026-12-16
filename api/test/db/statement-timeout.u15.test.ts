import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { statementTimeoutMs, withOrganisation } from '../../src/db/with-organisation.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** U15 PD3 (NFR2.5): a database deadline for MCP tools, set per transaction. */
describe('U15 statement timeout scope', () => {
  let f: U2Fixture;
  const org = () => f.s.acme.organisationId;

  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f?.close());

  const insertThenSleep = (key: string, seconds: number) =>
    withOrganisation(f.db, org(), async (trx) => {
      await sql`INSERT INTO rate_limit_counters (key, window_start, count) VALUES (${key}, now(), 1)`.execute(
        trx,
      );
      await sql`SELECT pg_sleep(${seconds})`.execute(trx);
    });

  const counted = async (key: string) =>
    (await f.su('SELECT 1 FROM rate_limit_counters WHERE key = $1', [key])).rows.length;

  it('cancels a slow statement inside the scope and rolls the transaction back', async () => {
    const key = randomBytes(32).toString('hex');
    await expect(statementTimeoutMs.run(200, () => insertThenSleep(key, 1))).rejects.toMatchObject({
      code: '57014',
    });
    expect(await counted(key)).toBe(0);
  });

  it('does not limit the same call outside the scope', async () => {
    const key = randomBytes(32).toString('hex');
    await insertThenSleep(key, 0.3);
    expect(await counted(key)).toBe(1);
  });

  it('keeps read-only transactions working (SET TRANSACTION first)', async () => {
    const rows = await statementTimeoutMs.run(200, () =>
      withOrganisation(
        f.db,
        org(),
        async (trx) =>
          (await sql<{ t: string }>`SELECT current_setting('statement_timeout') AS t`.execute(trx))
            .rows,
        { readOnly: true },
      ),
    );
    expect(rows[0]?.t).toBe('200ms');
  });
});
