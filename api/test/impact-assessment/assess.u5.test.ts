import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssessmentRequest, ProposedChange } from '../../src/impact-assessment/types.ts';
import { KnowledgeGraphReader } from '../../src/knowledge-graph/index.ts';
import type { KgItem } from '../kg-fixture.ts';
import { honest, u5Fixture, type U5Fixture } from './setup.ts';

const MARKER = 'MARKER-5f1c-never-logged';

/**
 * C7 `assess` (W1; BR2.1 to BR2.4, BR4.1 to BR4.3, BR5.1, BR5.3; AC2.9.3, AC2.10.1 to AC2.10.3;
 * NFR6.1) against U3's real reader and U4's gateway on the stub provider.
 */
describe('assess', () => {
  let f: U5Fixture;
  let fifteen: KgItem;
  let process: KgItem;
  let system: KgItem;
  let context: KgItem;

  beforeAll(async () => {
    f = await u5Fixture();
    fifteen = await f.item('acme', {
      type: 'business-rule-or-policy',
      title: 'Standard discount',
      content: `Customers receive a 15% discount on orders over 100 euros. ${MARKER}`,
    });
    process = await f.item('acme', { type: 'process', title: 'Order handling' });
    system = await f.item('acme', { type: 'system', title: 'Shop system' });
    await f.link('acme', process, system);
    context = await f.item('acme', {
      type: 'context',
      title: 'Pricing context',
      approvalRule: 'context-owners-only',
    });
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.stub.mode = 'ok';
    f.stub.respond = undefined;
    f.stub.reply = { contradictions: [] };
    f.stub.requests.length = 0;
    f.logs.length = 0;
    await f.removeModel();
    await f.configureModel('acme');
  });
  afterEach(() => vi.restoreAllMocks());

  const request = (
    changes: ProposedChange[],
    over: Partial<AssessmentRequest> = {},
  ): AssessmentRequest => ({
    organisationId: f.s.acme.organisationId,
    subject: 'draft',
    actorRole: 'contributor',
    changes,
    ...over,
  });
  const twenty: ProposedChange = {
    action: 'create',
    typeKey: 'business-rule-or-policy',
    title: 'Standard discount',
    content: 'Customers receive a 20% discount on orders over 100 euros.',
  };
  let touchProcess: ProposedChange;
  beforeAll(() => {
    touchProcess = {
      action: 'update',
      itemId: process.itemId,
      typeKey: 'process',
      title: 'Order handling',
      content: 'Orders are packed the same day.',
    };
  });
  const dropped = async () =>
    (await f.registry.getSingleMetric('assessment_contradictions_dropped_total')?.get())?.values[0]
      ?.value ?? 0;

  it('AC2.10.1, AC2.10.3: the 15% rule, unlinked, is found through search and flagged by id; at least Medium', async () => {
    f.stub.respond = honest;
    const a = await f.assessment().assess(request([twenty]));
    expect(a.status).toBe('complete');
    expect(a.contradictions).toEqual([
      { itemId: fifteen.itemId, explanation: 'Discount 15% conflicts.' },
    ]);
    expect(['medium', 'high']).toContain(a.riskLevel);
    expect(a.reasons.some((r) => r.startsWith('The change contradicts 1 approved item'))).toBe(
      true,
    );
    expect(f.stub.requests).toHaveLength(1);
  });

  it('AC2.10.2: no conflict, none shown', async () => {
    f.stub.respond = honest;
    const a = await f.assessment().assess(request([touchProcess]));
    expect(a).toMatchObject({ status: 'complete', contradictions: [] });
    expect(a.directlyAffected).toEqual([system.itemId]);
  });

  it('BR2.2: drops an entry naming an item that was not sent, and counts it', async () => {
    const before = await dropped();
    f.stub.reply = {
      contradictions: [
        { itemId: randomUUID(), explanation: 'made up' },
        { itemId: system.itemId, explanation: 'real' },
      ],
    };
    const a = await f.assessment().assess(request([touchProcess]));
    expect(a.contradictions).toEqual([{ itemId: system.itemId, explanation: 'real' }]);
    expect((await dropped()) - before).toBe(1);
  });

  it('cuts each explanation to 500 characters', async () => {
    f.stub.reply = { contradictions: [{ itemId: system.itemId, explanation: 'e'.repeat(900) }] };
    const a = await f.assessment().assess(request([touchProcess]));
    expect(a.contradictions[0]?.explanation).toHaveLength(500);
  });

  it('AC2.9.3, BR5.1: model not configured gives "unavailable" with only the direct items', async () => {
    await f.removeModel();
    const a = await f.assessment().assess(request([touchProcess]));
    expect(a).toEqual({
      status: 'contradiction-check-unavailable',
      reasons: [],
      directlyAffected: [system.itemId],
      oneLinkFurther: [],
      contradictions: [],
      assessedAt: expect.any(Date),
    });
  });

  it('a gateway that throws gives the unavailable result, not an error', async () => {
    const gateway = {
      forOrganisation: () => ({ complete: () => Promise.reject(new Error('db down')) }),
    } as never;
    const a = await f.assessment({ gateway }).assess(request([touchProcess]));
    expect(a.status).toBe('contradiction-check-unavailable');
    expect(a.directlyAffected).toEqual([system.itemId]);
  });

  it('BR2.3: invalid model output gives the same unavailable result', async () => {
    f.stub.reply = { wrong: 'shape' };
    const a = await f.assessment().assess(request([touchProcess]));
    expect(a.status).toBe('contradiction-check-unavailable');
    expect(a.riskLevel).toBeUndefined();
    expect(a.directlyAffected).toEqual([system.itemId]);
  });

  it('no candidates means no model call and a complete result (a context with its own rule is High)', async () => {
    const a = await f
      .assessment()
      .assess(request([{ action: 'archive', itemId: context.itemId, typeKey: 'context' }]));
    expect(f.stub.requests).toHaveLength(0);
    expect(a).toMatchObject({ status: 'complete', riskLevel: 'high', contradictions: [] });
  });

  it('BR4.1: copies subjectRevision and stamps assessedAt from the clock', async () => {
    const at = new Date('2026-12-02T09:00:00Z');
    const a = await f
      .assessment({ now: () => at })
      .assess(
        request([touchProcess], { subject: 'proposal', subjectId: 'p-1', subjectRevision: 7 }),
      );
    expect(a).toMatchObject({ subjectRevision: 7, assessedAt: at });
  });

  it('the deadline is checked between U3 reads: past it, the unavailable result and no model call', async () => {
    let t = Date.parse('2026-12-02T09:00:00Z');
    const clock = () => new Date((t += 10));
    const search = vi.spyOn(KnowledgeGraphReader, 'search');
    const a = await f.assessment({ now: clock, deadlineMs: 25 }).assess(request([touchProcess]));
    expect(a.status).toBe('contradiction-check-unavailable');
    expect(a.directlyAffected).toEqual([system.itemId]);
    expect(search).not.toHaveBeenCalled();
    expect(f.stub.requests).toHaveLength(0);
  });

  it('a slow model past the deadline gives the unavailable result', async () => {
    f.stub.mode = 'slow';
    f.stub.delayMs = 3000;
    const started = Date.now();
    const a = await f.assessment({ deadlineMs: 1500 }).assess(request([touchProcess]));
    expect(a.status).toBe('contradiction-check-unavailable');
    expect(Date.now() - started).toBeLessThan(2900);
  });

  it('U3 reads run in their own transaction, closed before the model call', async () => {
    f.stub.mode = 'slow';
    f.stub.delayMs = 800;
    const pending = f.assessment().assess(request([touchProcess]));
    await vi.waitFor(() => expect(f.stub.requests).toHaveLength(1), { timeout: 5000 });
    const { rows } = await f.su(
      `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND usename = 'ce_api' AND state LIKE 'idle in transaction%'`,
      [f.t.name],
    );
    expect(rows[0]?.n).toBe(0);
    expect((await pending).status).toBe('complete');
  });

  it('BR4.2: stores nothing, whatever the subject', async () => {
    const counts = async () =>
      (
        await f.su(
          `SELECT (SELECT count(*) FROM items) i, (SELECT count(*) FROM item_versions) v, (SELECT count(*) FROM links) l,
                  (SELECT count(*) FROM proposals) p, (SELECT count(*) FROM risk_settings) r, (SELECT count(*) FROM admin_activity) a`,
        )
      ).rows[0];
    const before = await counts();
    f.stub.respond = honest;
    for (const subject of ['proposal', 'draft', 'sandbox'] as const)
      await f.assessment().assess(request([twenty, touchProcess], { subject }));
    expect(await counts()).toEqual(before);
  });

  it('NFR6.1: item content reaches no log line, metric or error', async () => {
    f.stub.respond = honest;
    await f.assessment().assess(request([twenty]));
    expect(f.stub.requests).toHaveLength(1);
    expect(JSON.stringify(f.stub.requests[0]?.body)).toContain(MARKER);
    expect(JSON.stringify(f.logs)).not.toContain(MARKER);
    expect(await f.registry.metrics()).not.toContain(MARKER);
    expect(f.logs.some((l) => l.msg === 'assessment')).toBe(true);
    const refused = await f
      .assessment()
      .assess(request([{ ...twenty, title: `${MARKER}${'x'.repeat(250)}` }]))
      .catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'validation-failed' });
    expect(JSON.stringify(refused)).not.toContain(MARKER);
    expect(String((refused as Error).message)).not.toContain(MARKER);
  });

  it('measures duration by subject and status, with no organisation label', async () => {
    await f.assessment().assess(request([touchProcess], { subject: 'sandbox' }));
    const text = await f.registry.metrics();
    expect(text).toMatch(
      /assessment_duration_seconds_count\{subject="sandbox",status="complete"\} \d+/,
    );
    expect(text).not.toContain(f.s.acme.organisationId);
  });
});
