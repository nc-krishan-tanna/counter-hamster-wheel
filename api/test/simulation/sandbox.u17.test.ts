import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssessmentRequest } from '../../src/impact-assessment/index.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import type { SandboxChange } from '../../src/simulation/index.ts';
import type { KgItem } from '../kg-fixture.ts';
import { HOUR, T0, u17Fixture, type U17Fixture } from './setup.ts';

const MARKER = 'MARKER-17ab-never-logged';

/** U17 plan Steps 12 and 13 (AC3.8.1, AC3.8.2; BR1.1, BR1.4, BR2.1 to BR2.4; NFR5.4, NFR5.6, NFR6.1). */
describe('sandbox', () => {
  let f: U17Fixture;
  let rule: KgItem;
  let process: KgItem;
  let system: KgItem;
  let far: KgItem;

  beforeAll(async () => {
    f = await u17Fixture();
    rule = await f.item('acme', {
      type: 'business-rule-or-policy',
      title: 'Refund rule',
      content: 'Refunds within 30 days.',
    });
    process = await f.item('acme', { type: 'process', title: 'Order handling' });
    system = await f.item('acme', { type: 'system', title: 'Shop system' });
    far = await f.item('acme', { type: 'process', title: 'Unrelated process' });
    await f.link('acme', rule, process);
    await f.link('acme', process, system);
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.stub.mode = 'ok';
    f.stub.respond = undefined;
    f.stub.reply = { contradictions: [] };
    f.stub.requests.length = 0;
    f.logs.length = 0;
    f.clock.now = new Date(T0);
    await f.su('DELETE FROM sandbox_sessions');
    await f.removeModel();
    await f.configureModel('acme');
  });

  const contributor = () => f.principal('acme', 'Contributor');
  const changeRule = (over: Partial<SandboxChange> = {}): SandboxChange => ({
    action: 'update',
    itemId: rule.itemId,
    typeKey: 'business-rule-or-policy',
    title: 'Refund rule',
    content: 'Refunds within 14 days.',
    ...over,
  });
  const create = (over: Partial<SandboxChange> = {}): SandboxChange => ({
    action: 'create',
    typeKey: 'glossary-term',
    title: 'Refund',
    content: 'Money returned to the buyer.',
    owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
    ...over,
  });
  const make = (changes: unknown[], who = contributor()) =>
    f.simulation().createSandbox(who, { changes });
  const refusal = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(ProblemError);
      return error as ProblemError;
    }
    throw new Error('expected a refusal');
  };

  it('AC3.8.1: a changed rule returns the sandbox with affected items, one link further and a risk level', async () => {
    const s = await make([changeRule()]);
    expect(s).toMatchObject({
      userId: f.s.acme.contributorId,
      actorRole: 'contributor',
      createdAt: T0,
      lastUsedAt: T0,
      expiresAt: new Date(T0.getTime() + 24 * HOUR),
    });
    expect(s.assessment).toMatchObject({
      status: 'complete',
      directlyAffected: [process.itemId],
      oneLinkFurther: [system.itemId],
    });
    expect(['low', 'medium', 'high']).toContain(s.assessment.riskLevel);
    const row = await f.su(
      'SELECT user_id, actor_role FROM sandbox_sessions WHERE sandbox_id = $1',
      [s.sandboxId],
    );
    expect(row.rows).toEqual([{ user_id: f.s.acme.contributorId, actor_role: 'contributor' }]);
  });

  it("BR2.2: records each changed item's approved version, and gives each create an item id", async () => {
    const s = await make([changeRule(), create()]);
    expect(s.changes[0]).toMatchObject({ itemId: rule.itemId, baseVersionId: rule.versionId });
    expect(s.changes[1]?.baseVersionId).toBeUndefined();
    expect(s.changes[1]?.newItemId).toMatch(/^[0-9a-f-]{36}$/);
    const other = await make([create()]);
    expect(other.changes[0]?.newItemId).not.toBe(s.changes[1]?.newItemId);
  });

  it('BR2.1: accepts 1 to 20 changes with the title and content limits, refuses one past each', async () => {
    const twenty = await f.simulation().createSandbox(contributor(), {
      changes: Array.from({ length: 20 }, (_, i) => create({ title: `Term ${i}` })),
    });
    expect(twenty.changes).toHaveLength(20);
    await make([create({ title: 't'.repeat(200), content: 'c'.repeat(20_000) })]);

    const none = await refusal(make([]));
    expect(none).toMatchObject({ code: 'validation-failed', status: 422 });
    const many = await refusal(make(Array.from({ length: 21 }, () => create())));
    expect(many.errors[0]?.field).toMatch(/^changes/);
    const title = await refusal(make([create({ title: 't'.repeat(201) })]));
    expect(title.errors.map((e) => e.field)).toContain('changes.0.title');
    const content = await refusal(make([create({ content: 'c'.repeat(20_001) })]));
    expect(content.errors.map((e) => e.field)).toContain('changes.0.content');
  });

  it('BR2.1: one change per item, owners on a create, a known item and type, and links to real items', async () => {
    const twice = await refusal(make([changeRule(), changeRule({ content: 'Another text' })]));
    expect(twice.errors.map((e) => e.field)).toEqual(['changes.1.itemId']);

    const noOwners = await refusal(make([create({ owners: [] })]));
    expect(noOwners.errors.map((e) => e.field)).toEqual(['changes.0.owners']);

    const unknown = await refusal(make([changeRule({ itemId: randomUUID() })]));
    expect(unknown.errors.map((e) => e.field)).toEqual(['changes.0.itemId']);
    const notAnId = await refusal(make([changeRule({ itemId: 'not-an-id' })]));
    expect(notAnId.errors.map((e) => e.field)).toEqual(['changes.0.itemId']);

    const badType = await refusal(make([create({ typeKey: 'memo' })]));
    expect(badType.errors.map((e) => e.field)).toEqual(['changes.0.typeKey']);

    const badLink = await refusal(
      make([{ action: 'link', itemId: rule.itemId, typeKey: 'x-y', links: [randomUUID()] }]),
    );
    expect(badLink.errors.map((e) => e.field)).toEqual(['changes.0.links']);
    const noLinks = await refusal(
      make([{ action: 'unlink', itemId: rule.itemId, typeKey: 'x-y' }]),
    );
    expect(noLinks.errors.map((e) => e.field)).toEqual(['changes.0.links']);
    const emptyUpdate = await refusal(
      make([{ action: 'update', itemId: rule.itemId, typeKey: 'x-y' }]),
    );
    expect(emptyUpdate.errors.map((e) => e.field)).toEqual(['changes.0.title']);
  });

  it('BR1.1: a Reader and an agent cannot make a sandbox; Approver and Admin can and are stored as such', async () => {
    await expect(make([changeRule()], f.principal('acme', 'Reader'))).rejects.toMatchObject({
      code: 'forbidden',
    });
    const agent = { ...contributor(), kind: 'service-account' as const };
    await expect(make([changeRule()], agent)).rejects.toMatchObject({ code: 'forbidden' });
    const approver = await f.person('acme', 'Approver');
    const admin = await f.person('acme', 'Admin');
    expect((await make([changeRule()], approver)).actorRole).toBe('approver');
    expect((await make([changeRule()], admin)).actorRole).toBe('admin');
  });

  it("BR1.4, BR2.3: assesses once with the creator's role, subject sandbox and the changes as given", async () => {
    const real = f.assessment();
    const assess = vi.fn((r: AssessmentRequest) => real.assess(r));
    const approver = await f.person('acme', 'Approver');
    const s = await f.simulation({ assessment: { assess } }).createSandbox(approver, {
      changes: [changeRule()],
    });
    expect(assess).toHaveBeenCalledTimes(1);
    expect(assess.mock.calls[0]?.[0]).toMatchObject({
      organisationId: f.s.acme.organisationId,
      subject: 'sandbox',
      subjectId: s.sandboxId,
      actorRole: 'approver',
      changes: [{ action: 'update', itemId: rule.itemId, content: 'Refunds within 14 days.' }],
    });
  });

  it('BR2.3: a model that is down still makes the sandbox with the "unavailable" result and no retry', async () => {
    await f.removeModel();
    const s = await make([changeRule()]);
    expect(s.assessment).toMatchObject({
      status: 'contradiction-check-unavailable',
      directlyAffected: [process.itemId],
    });
    expect(s.assessment.riskLevel).toBeUndefined();

    await f.configureModel('acme');
    f.stub.mode = '500';
    f.stub.requests.length = 0;
    const again = await make([changeRule({ content: 'Refunds within 14 days or never.' })]);
    expect(again.assessment.status).toBe('contradiction-check-unavailable');
    expect(f.stub.requests).toHaveLength(1);
  });

  it('BR2.4, AC3.8.2: writes nothing to items, versions, links or proposals', async () => {
    const before = await f.counts();
    await make([
      changeRule(),
      create(),
      { action: 'archive', itemId: far.itemId, typeKey: 'process' },
    ]);
    expect(await f.counts()).toEqual(before);
  });

  it('BR2.1: an item that is already archived cannot be changed in a sandbox', async () => {
    const gone = await f.item('acme', {
      type: 'process',
      title: 'Old process',
      status: 'archived',
    });
    const refused = await refusal(
      make([{ action: 'update', itemId: gone.itemId, typeKey: 'process', title: 'Back again' }]),
    );
    expect(refused.errors.map((e) => e.field)).toEqual(['changes.0.itemId']);
  });

  it('BR1.3: an item of another organisation reads as unknown, so it cannot be named', async () => {
    const theirs = await f.item('globex', { type: 'process', title: 'Their process' });
    const refused = await refusal(
      make([{ action: 'update', itemId: theirs.itemId, typeKey: 'process', title: 'Mine now' }]),
    );
    expect(refused.errors.map((e) => e.field)).toEqual(['changes.0.itemId']);
  });

  it('NFR6.1: a marker in a change appears in no log line, metric or error', async () => {
    await make([changeRule({ title: `T ${MARKER}`, content: `C ${MARKER}` })]);
    const bad = await refusal(make([create({ typeKey: `Bad ${MARKER}`, title: MARKER })]));
    const wrong = await refusal(make([changeRule({ itemId: `nope-${MARKER}` })]));
    expect(JSON.stringify(f.logs)).not.toContain(MARKER);
    expect(await f.registry.metrics()).not.toContain(MARKER);
    expect(JSON.stringify([bad.errors, bad.detail, bad.message])).not.toContain(MARKER);
    expect(JSON.stringify([wrong.errors, wrong.detail, wrong.message])).not.toContain(MARKER);
  });

  it('counts each sandbox in ce_sandbox_created_total', async () => {
    const value = async () =>
      (await f.registry.getSingleMetric('ce_sandbox_created_total')?.get())?.values[0]?.value ?? 0;
    const before = await value();
    await make([changeRule()]);
    expect((await value()) - before).toBe(1);
  });
});
