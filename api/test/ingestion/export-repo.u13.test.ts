import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as exportsRepo from '../../src/ingestion/export-repo.ts';
import { u8Fixture, type U8Fixture } from './fixture.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** U13 BR5.1, BR5.3, BR5.4, BR6.1 (entities ExportImport; security design, Run lifecycle). */
describe('export import repository', () => {
  let f: U8Fixture;
  let c: string;
  const person = 'person-generated-1';

  beforeAll(async () => {
    f = await u8Fixture();
    await f.kind();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    c = await f.connection('acme', { account: null });
  });

  const create = (now = new Date(), by = person, connectionId = c) =>
    f.inOrg('acme', (trx) =>
      exportsRepo.createImport(trx, { connectionId, personId: by, sizeBytes: 1024 }, now),
    );
  const age = (id: string, at: Date) =>
    f.su(`UPDATE export_imports SET created_at = $2, updated_at = $2 WHERE id = $1`, [id, at]);

  it('creates a scanning row, at most one open per person and three per connection', async () => {
    const first = await create();
    expect(first).toMatchObject({ kind: 'created' });
    if (first.kind !== 'created') throw new Error('not created');
    expect(await f.row('export_imports', { id: first.id })).toMatchObject({
      status: 'scanning',
      uploaded_by: person,
      size_bytes: '1024',
      object_key: null,
    });
    expect(await create()).toEqual({ kind: 'cap' });
    expect((await create(new Date(), 'person-2')).kind).toBe('created');
    expect((await create(new Date(), 'person-3')).kind).toBe('created');
    expect(await create(new Date(), 'person-4')).toEqual({ kind: 'cap' });
  });

  it("fails the person's own open rows older than 2 hours before counting", async () => {
    const now = new Date();
    const old = await create(new Date(now.getTime() - 3 * HOUR));
    if (old.kind !== 'created') throw new Error('not created');
    await age(old.id, new Date(now.getTime() - 3 * HOUR));
    const next = await create(now);
    expect(next.kind).toBe('created');
    expect(await f.row('export_imports', { id: old.id })).toMatchObject({ status: 'failed' });
    expect((await f.row('export_imports', { id: old.id }))!.finished_at).not.toBeNull();
  });

  it('two concurrent creates by one person give one row and one cap', async () => {
    const results = await Promise.all([create(), create()]);
    expect(results.map((r) => r.kind).sort()).toEqual(['cap', 'created']);
    const { rows } = await f.su(`SELECT count(*)::int AS n FROM export_imports`);
    expect(rows[0]!.n).toBe(1);
  });

  it('moves only along the allowed edges; a terminal row never changes', async () => {
    const r = await create();
    if (r.kind !== 'created') throw new Error('not created');
    const move = (from: exportsRepo.Status[], to: exportsRepo.Status, fields = {}) =>
      f.inOrg('acme', (trx) => exportsRepo.moveStatus(trx, r.id, from, to, fields));
    // An edge outside the table moves nothing even when `from` matches.
    expect(await move(['scanning'], 'done')).toBe(false);
    expect(await move(['choosing'], 'importing')).toBe(false);
    expect(await move(['scanning'], 'choosing', { projectsFound: [] })).toBe(true);
    expect((await f.row('export_imports', { id: r.id }))!.finished_at).toBeNull();
    expect(await move(['choosing'], 'importing', { projectsChosen: ['project:g-p-1'] })).toBe(true);
    expect(await move(['importing'], 'failed')).toBe(true);
    const failed = await f.row('export_imports', { id: r.id });
    expect(failed).toMatchObject({ status: 'failed', projects_chosen: ['project:g-p-1'] });
    expect(failed!.finished_at).not.toBeNull();
    expect(await move(['importing', 'failed'] as exportsRepo.Status[], 'done')).toBe(false);
    expect(await f.row('export_imports', { id: r.id })).toMatchObject({ status: 'failed' });
  });

  it('keeps problems to 1,000 with an overflow count, and sets counts and refusals', async () => {
    const r = await create();
    if (r.kind !== 'created') throw new Error('not created');
    const problems = Array.from({ length: 1_250 }, (_, i) => ({
      conversationId: `conv-${i}`,
      reason: 'bad-time',
    }));
    await f.inOrg('acme', (trx) =>
      exportsRepo.moveStatus(trx, r.id, ['scanning'], 'refused', {
        refusedReason: 'the zip is damaged',
        problems,
      }),
    );
    const row = await f.row('export_imports', { id: r.id });
    expect(row!.refused_reason).toBe('the zip is damaged');
    expect((row!.problems as { items: unknown[] }).items).toHaveLength(1_000);
    expect((row!.problems as { more: number }).more).toBe(250);
    expect(exportsRepo.keepProblems([])).toEqual({ items: [], more: 0 });
  });

  it('lists and reads imports organisation-scoped', async () => {
    const r = await create();
    if (r.kind !== 'created') throw new Error('not created');
    expect(
      await f
        .inOrg('acme', (trx) => exportsRepo.listImports(trx, c))
        .then((l) => l.map((i) => i.id)),
    ).toEqual([r.id]);
    expect(await f.inOrg('acme', (trx) => exportsRepo.getImport(trx, r.id))).toMatchObject({
      id: r.id,
      connectionId: c,
      status: 'scanning',
      sizeBytes: 1024,
      uploadedBy: person,
    });
    expect(await f.inOrg('globex', (trx) => exportsRepo.getImport(trx, r.id))).toBeUndefined();
    expect(await f.inOrg('globex', (trx) => exportsRepo.listImports(trx, c))).toEqual([]);
  });

  it('finds stale scanning and importing rows after 2 hours and choosing rows after 7 days', async () => {
    const now = new Date();
    const ids: Record<string, string> = {};
    for (const [name, by] of [
      ['oldScan', 'p1'],
      ['newScan', 'p2'],
      ['oldChoose', 'p3'],
    ] as const) {
      const r = await create(now, by);
      if (r.kind !== 'created') throw new Error('not created');
      ids[name] = r.id;
    }
    const c2 = await f.connection('acme', { account: null });
    for (const [name, by] of [
      ['newChoose', 'p4'],
      ['oldImport', 'p5'],
    ] as const) {
      const r = await create(now, by, c2);
      if (r.kind !== 'created') throw new Error('not created');
      ids[name] = r.id;
    }
    await f.su(`UPDATE export_imports SET status = 'choosing' WHERE id = ANY($1)`, [
      [ids.oldChoose, ids.newChoose],
    ]);
    await f.su(`UPDATE export_imports SET status = 'importing' WHERE id = $1`, [ids.oldImport]);
    await age(ids.oldScan!, new Date(now.getTime() - 2 * HOUR - 1000));
    await age(ids.oldImport!, new Date(now.getTime() - 3 * HOUR));
    await age(ids.newChoose!, new Date(now.getTime() - 6 * DAY));
    await age(ids.oldChoose!, new Date(now.getTime() - 7 * DAY - 1000));
    const stale = await f.inOrg('acme', (trx) => exportsRepo.staleImports(trx, now));
    expect(stale.map((s) => s.id).sort()).toEqual(
      [ids.oldScan, ids.oldImport, ids.oldChoose].sort(),
    );
  });
});
