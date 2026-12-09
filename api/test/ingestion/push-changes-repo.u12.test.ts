import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as repo from '../../src/ingestion/repo.ts';
import { u8Fixture, type U8Fixture } from './fixture.ts';

const T0 = new Date('2026-12-09T10:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const upsert = (n: number, scopeId = 'channel:C0GENERAL1') => ({
  type: 'upsert' as const,
  externalId:
    `thread:C0GENERAL1:17652708${String(n).padStart(2, '0')}.000${String(n).padStart(3, '0')}`.slice(
      0,
      400,
    ),
  scopeId,
});
const many = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    type: 'upsert' as const,
    externalId: `doc-${from + i}`,
    scopeId: 'channel:C1',
  }));

/** U12 BR5.7 (security design, The U8 push changes): the pending push changes in the repository. */
describe('pending push changes in the repository', () => {
  let f: U8Fixture;

  beforeAll(async () => {
    f = await u8Fixture();
    await f.kind();
  });
  afterAll(() => f.close());
  beforeEach(() => f.resetIngestion());

  const rows = (connectionId: string) =>
    f
      .su(
        `SELECT external_id, change_type, scope_id, received_at FROM push_pending_changes WHERE connection_id = $1 ORDER BY received_at, external_id`,
        [connectionId],
      )
      .then((r) => r.rows);

  it('savePushChanges upserts by external id: a later change replaces type, scope and received time', async () => {
    const c = await f.connection('acme');
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, [upsert(1), upsert(2)], at(0)));
    await f.inOrg('acme', (trx) =>
      repo.savePushChanges(
        trx,
        c,
        [{ type: 'delete', externalId: upsert(1).externalId, scopeId: 'channel:C0OTHER01' }],
        at(5),
      ),
    );
    expect(await rows(c)).toEqual([
      {
        external_id: upsert(2).externalId,
        change_type: 'upsert',
        scope_id: 'channel:C0GENERAL1',
        received_at: at(0),
      },
      {
        external_id: upsert(1).externalId,
        change_type: 'delete',
        scope_id: 'channel:C0OTHER01',
        received_at: at(5),
      },
    ]);
  });

  it('a change for the same document twice in one push keeps the last; a delete without a scope is kept', async () => {
    const c = await f.connection('acme');
    const dropped = await f.inOrg('acme', (trx) =>
      repo.savePushChanges(
        trx,
        c,
        [upsert(1), { type: 'delete', externalId: upsert(1).externalId }],
        at(0),
      ),
    );
    expect(dropped).toBe(0);
    expect(await rows(c)).toEqual([
      {
        external_id: upsert(1).externalId,
        change_type: 'delete',
        scope_id: null,
        received_at: at(0),
      },
    ]);
  });

  it('keeps at most 1,000 per connection, dropping the oldest and saying how many', async () => {
    const c = await f.connection('acme');
    const other = await f.connection('acme');
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, other, many(0, 5), at(0)));
    expect(
      await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, many(0, 1_000), at(0))),
    ).toBe(0);
    expect(
      await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, many(1_000, 3), at(1))),
    ).toBe(3);
    const kept = await rows(c);
    expect(kept).toHaveLength(1_000);
    expect(kept.filter((r) => (r.received_at as Date).getTime() === at(1).getTime())).toHaveLength(
      3,
    );
    expect(await rows(other)).toHaveLength(5);
  });

  it('two concurrent saves leave at most 1,000 rows', async () => {
    const c = await f.connection('acme');
    await Promise.all([
      f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, many(0, 700), at(0))),
      f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, many(700, 700), at(1))),
    ]);
    expect(await rows(c)).toHaveLength(1_000);
  });

  it('readPushChanges returns the rows received at or before upTo, oldest first', async () => {
    const c = await f.connection('acme');
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, [upsert(3)], at(2)));
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, [upsert(1)], at(0)));
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, [upsert(2)], at(9)));
    expect(await f.inOrg('acme', (trx) => repo.readPushChanges(trx, c, at(2)))).toEqual([
      {
        type: 'upsert',
        externalId: upsert(1).externalId,
        scopeId: 'channel:C0GENERAL1',
        receivedAt: at(0),
      },
      {
        type: 'upsert',
        externalId: upsert(3).externalId,
        scopeId: 'channel:C0GENERAL1',
        receivedAt: at(2),
      },
    ]);
    expect(await f.inOrg('globex', (trx) => repo.readPushChanges(trx, c, at(9)))).toEqual([]);
  });

  it('clearPushChanges deletes exactly those rows; a row replaced after upTo survives', async () => {
    const c = await f.connection('acme');
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, [upsert(1), upsert(2)], at(0)));
    await f.inOrg('acme', (trx) => repo.savePushChanges(trx, c, [upsert(2)], at(5)));
    expect(await f.inOrg('acme', (trx) => repo.clearPushChanges(trx, c, at(1)))).toBe(1);
    expect((await rows(c)).map((r) => r.external_id)).toEqual([upsert(2).externalId]);
  });
});
