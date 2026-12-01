import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertActivity, listActivity } from '../../src/settings/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('admin activity repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
    for (let i = 0; i < 5; i += 1) {
      await f.inOrg('acme', (trx) =>
        insertActivity(trx, {
          actorId: f.s.acme.ownerId,
          action: 'role-change',
          subjectRef: `user:${i}`,
          changedFields: { role: { from: 'Reader', to: 'Contributor' } },
        }),
      );
    }
  });
  afterAll(() => f.close());

  it('pages entries newest first with a cursor', async () => {
    const first = await f.inOrg('acme', (trx) => listActivity(trx, { limit: 2 }));
    expect(first.entries.map((e) => e.subjectRef)).toEqual(['user:4', 'user:3']);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await f.inOrg('acme', (trx) =>
      listActivity(trx, { limit: 2, cursor: first.nextCursor ?? undefined }),
    );
    expect(second.entries.map((e) => e.subjectRef)).toEqual(['user:2', 'user:1']);
    const last = await f.inOrg('acme', (trx) =>
      listActivity(trx, { limit: 2, cursor: second.nextCursor ?? undefined }),
    );
    expect(last.entries.map((e) => e.subjectRef)).toEqual(['user:0']);
    expect(last.nextCursor).toBeNull();
  });

  it('keeps ids and values only, as written', async () => {
    const { entries } = await f.inOrg('acme', (trx) => listActivity(trx, { limit: 1 }));
    expect(entries[0]).toMatchObject({
      actorId: f.s.acme.ownerId,
      action: 'role-change',
      changedFields: { role: { from: 'Reader', to: 'Contributor' } },
      occurredAt: expect.any(Date),
    });
  });

  it('shows another organisation none of these entries', async () => {
    expect((await f.inOrg('globex', (trx) => listActivity(trx, { limit: 50 }))).entries).toEqual(
      [],
    );
  });

  it('treats a malformed cursor as the first page', async () => {
    const page = await f.inOrg('acme', (trx) => listActivity(trx, { limit: 1, cursor: 'garbage' }));
    expect(page.entries.map((e) => e.subjectRef)).toEqual(['user:4']);
  });
});
