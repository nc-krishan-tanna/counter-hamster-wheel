import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProblemError } from '../../src/domain/errors.ts';
import type { SandboxChange } from '../../src/simulation/index.ts';
import type { KgItem } from '../kg-fixture.ts';
import { T0, u17Fixture, type U17Fixture } from './setup.ts';

/**
 * U17 plan Steps 16 and 17 (AC3.8.3; BR4.1 to BR4.4): turning a sandbox into proposals through
 * the real proposal path, in one transaction that also closes the sandbox.
 */
describe('conversion', () => {
  let f: U17Fixture;
  let a: KgItem;
  let b: KgItem;
  let c: KgItem;
  let d: KgItem;
  let e: KgItem;
  let g: KgItem;

  beforeAll(async () => {
    f = await u17Fixture();
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.stub.mode = 'ok';
    f.stub.respond = undefined;
    f.stub.reply = { contradictions: [] };
    f.clock.now = new Date(T0);
    await f.su('DELETE FROM sandbox_sessions');
    // The fixture's own approved proposals stay; only open ones come from conversions.
    await f.su(`DELETE FROM proposals WHERE status = 'open'`);
    await f.removeModel();
    await f.configureModel('acme');
    // Fresh items for every test: links and versions cannot be undone.
    const make = (title: string) =>
      f.item('acme', { type: 'process', title, content: `${title} text` });
    [a, b, c, d, e, g] = (await Promise.all(['A', 'B', 'C', 'D', 'E', 'G'].map(make))) as [
      KgItem,
      KgItem,
      KgItem,
      KgItem,
      KgItem,
      KgItem,
    ];
    await f.link('acme', d, e);
  });

  const contributor = () => f.principal('acme', 'Contributor');
  const owners = () => [{ kind: 'user' as const, ref_id: f.s.acme.ownerId }];
  const all = (): SandboxChange[] => [
    {
      action: 'create',
      typeKey: 'glossary-term',
      title: 'New term',
      content: 'Defined.',
      owners: owners(),
      links: [a.itemId],
    },
    { action: 'update', itemId: a.itemId, typeKey: 'process', content: 'A changed text' },
    { action: 'link', itemId: b.itemId, typeKey: 'process', links: [c.itemId] },
    { action: 'unlink', itemId: d.itemId, typeKey: 'process', links: [e.itemId] },
    { action: 'archive', itemId: g.itemId, typeKey: 'process' },
  ];
  const sandbox = (changes: SandboxChange[] = all()) =>
    f.simulation().createSandbox(contributor(), { changes });
  const convert = (
    sandboxId: string,
    body: unknown = { reason: 'We want this' },
    key = randomUUID(),
    who = contributor(),
  ) => f.simulation().convertSandbox(who, sandboxId, body, key);
  const refusal = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemError);
      return error as ProblemError;
    }
    throw new Error('expected a refusal');
  };
  const proposalRows = async () =>
    (
      await f.su(
        `SELECT proposal_id, kind, item_id, base_version_id, changes, reason, proposer_id, idempotency_key, status
           FROM proposals WHERE status = 'open' ORDER BY idempotency_key`,
      )
    ).rows;
  const sandboxCount = async () =>
    Number((await f.su('SELECT count(*) AS n FROM sandbox_sessions')).rows[0]!.n);

  it('AC3.8.3, BR4.1: each changed item becomes one open proposal with the reason and the creator, mapped by action', async () => {
    const s = await sandbox();
    const key = randomUUID();
    const out = await convert(s.sandboxId, { reason: '  We want this  ' }, key);
    expect(out.proposals).toHaveLength(5);
    const rows = await proposalRows();
    expect(rows.map((r) => r.kind)).toEqual([
      'create',
      'change',
      'add-link',
      'remove-link',
      'change',
    ]);
    expect(rows.map((r) => r.idempotency_key)).toEqual([0, 1, 2, 3, 4].map((i) => `${key}:${i}`));
    for (const r of rows) {
      expect(r).toMatchObject({
        reason: 'We want this',
        proposer_id: f.s.acme.contributorId,
        status: 'open',
      });
    }
    expect(rows[0]).toMatchObject({ item_id: s.changes[0]!.newItemId, base_version_id: null });
    expect(rows[0]!.changes).toMatchObject({
      title: 'New term',
      type: 'glossary-term',
      content: 'Defined.',
      owners: owners(),
      addLinks: [{ toItemId: a.itemId, linkType: 'relates-to' }],
    });
    expect(rows[1]).toMatchObject({
      item_id: a.itemId,
      base_version_id: a.versionId,
      changes: { content: 'A changed text' },
    });
    expect(rows[2]).toMatchObject({
      item_id: b.itemId,
      changes: { addLinks: [{ toItemId: c.itemId, linkType: 'relates-to' }] },
    });
    expect(rows[3]).toMatchObject({
      item_id: d.itemId,
      changes: { removeLinks: [{ toItemId: e.itemId, linkType: 'relates-to' }] },
    });
    expect(rows[4]).toMatchObject({ item_id: g.itemId, changes: { status: 'archived' } });
    expect(out.proposals.map((p) => p.proposalId)).toEqual(rows.map((r) => r.proposal_id));
  });

  it('AC3.8.3, BR4.2: returns the stored assessment unchanged beside the proposals, without assessing again', async () => {
    const s = await sandbox([all()[1]!]);
    f.stub.requests.length = 0;
    const out = await convert(s.sandboxId);
    expect(out.assessment).toEqual(s.assessment);
    expect(f.stub.requests).toHaveLength(0);
  });

  it('BR4.3: closes the sandbox and its runs in the same step, and no item, version or link is written', async () => {
    const s = await sandbox();
    await f.su(
      `INSERT INTO scenario_runs (sandbox_id, organisation_id, process_item_id, prompt, status)
       VALUES ($1, $2, $3, 'p', 'unavailable')`,
      [s.sandboxId, f.s.acme.organisationId, a.itemId],
    );
    const before = await f.counts();
    await convert(s.sandboxId);
    expect(await sandboxCount()).toBe(0);
    expect((await f.su('SELECT 1 FROM scenario_runs')).rows).toEqual([]);
    expect(await f.counts()).toEqual({ ...before, proposals: before.proposals + 5 });
  });

  it('BR4.3: a refusal from the proposal path for any item rolls everything back and leaves the sandbox', async () => {
    const bad = [
      all()[1]!,
      {
        action: 'create' as const,
        typeKey: 'glossary-term',
        title: 'Orphan',
        content: 'Owned by nobody real.',
        owners: [{ kind: 'user' as const, ref_id: randomUUID() }],
      },
    ];
    const s = await sandbox(bad);
    const problem = await refusal(convert(s.sandboxId));
    expect(problem.code).toBe('validation-failed');
    expect(await proposalRows()).toEqual([]);
    expect(await sandboxCount()).toBe(1);
  });

  it('BR4.4: a changed item whose approved version moved gives 409, names it, and leaves the sandbox', async () => {
    const s = await sandbox();
    await f.version('acme', a, { title: 'A', content: 'Someone else changed it' });
    const problem = await refusal(convert(s.sandboxId));
    expect(problem).toMatchObject({ status: 409, code: 'proposal-out-of-date' });
    expect(problem.errors.map((x) => x.field)).toEqual(['changes.1.itemId']);
    expect(await proposalRows()).toEqual([]);
    expect(await sandboxCount()).toBe(1);
  });

  it('BR4.1: a missing or blank reason gives 422 and leaves the sandbox; a Reader gets 403', async () => {
    const s = await sandbox([all()[1]!]);
    for (const body of [{}, { reason: '   ' }, { reason: 5 }]) {
      const problem = await refusal(convert(s.sandboxId, body));
      expect(problem).toMatchObject({ status: 422, code: 'validation-failed' });
      expect(problem.errors.map((x) => x.field)).toEqual(['reason']);
    }
    await expect(
      convert(s.sandboxId, undefined, randomUUID(), f.principal('acme', 'Reader')),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await sandboxCount()).toBe(1);
  });

  it('BR1.2: another user, another organisation and an expired sandbox are not found', async () => {
    const s = await sandbox([all()[1]!]);
    await expect(
      convert(s.sandboxId, undefined, randomUUID(), f.principal('acme', 'Admin', f.s.acme.ownerId)),
    ).rejects.toMatchObject({ code: 'not-found' });
    await expect(
      convert(s.sandboxId, undefined, randomUUID(), f.principal('globex', 'Admin')),
    ).rejects.toMatchObject({ code: 'not-found' });
    f.advance(25 * 3_600_000);
    await expect(convert(s.sandboxId)).rejects.toMatchObject({ code: 'not-found' });
    expect(await proposalRows()).toEqual([]);
  });

  it('BR4.3: a repeat with the same Idempotency-Key returns the same proposals without the assessment; a different reason gives 409', async () => {
    const s = await sandbox();
    const key = randomUUID();
    const first = await convert(s.sandboxId, { reason: 'Same reason' }, key);
    const again = await convert(s.sandboxId, { reason: 'Same reason' }, key);
    expect(again.proposals.map((p) => p.proposalId)).toEqual(
      first.proposals.map((p) => p.proposalId),
    );
    expect(again.assessment).toBeUndefined();
    expect(await proposalRows()).toHaveLength(5);
    const other = await refusal(convert(s.sandboxId, { reason: 'A different reason' }, key));
    expect(other).toMatchObject({ status: 409, code: 'conflict' });
    expect(await proposalRows()).toHaveLength(5);
  });

  it('BR4.3: two calls at once with the same key raise each proposal once, and both answer with them', async () => {
    const s = await sandbox();
    const key = randomUUID();
    const [x, y] = await Promise.all([
      convert(s.sandboxId, undefined, key),
      convert(s.sandboxId, undefined, key),
    ]);
    expect(await proposalRows()).toHaveLength(5);
    expect(x.proposals.map((p) => p.proposalId)).toEqual(y.proposals.map((p) => p.proposalId));
    expect([x.assessment, y.assessment].filter(Boolean)).toHaveLength(1);
  });
});
