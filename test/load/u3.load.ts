/**
 * U3 load test (infrastructure design Q1; NFR4.1 size, every target in
 * ../nfr-requirements/performance-requirements.md). Seeds one organisation with 10,000 items,
 * 50,000 versions, 30,000 links and contexts 10 deep, then for each target runs a warm-up pass and
 * three timed runs (each within 60 seconds), and checks the median of the three runs' p95.
 *
 *   npx vitest run --coverage.enabled=false test/load/u3.load.ts
 *
 * A missed target fails the test, which fails the `load-u3` CI job and blocks the merge.
 *
 * U15 (PD5, NFR4.1) adds the MCP scenario: everyday agent load, 20 agents each calling
 * `search_knowledge` 30 times a minute (10 a second in all) for 2 minutes, at p95 under 1 s, with
 * no server error and no `rate-limited` result. The 300-a-minute per-agent limit is a safety cap
 * for a runaway agent, not a load this host is sized to serve from every agent at once.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrganisation } from '../../api/src/db/with-organisation.ts';
import { KnowledgeGraphReader, KnowledgeGraphWriter } from '../../api/src/knowledge-graph/index.ts';
import { apiFixture, type ApiFixture } from '../../api/test/http/harness.ts';

const ITEMS = 10_000;
const VERSIONS_PER_ITEM = 5;
const LINKS = 30_000;
const CONTEXT_DEPTH = 10;
const SAMPLES = 20;
const RUNS = 3;
const RUN_TIMEOUT_MS = 60_000;

/** Seconds: NFR2.1 to NFR2.4, NFR3.1, and the whole map from the performance design. */
const TARGETS = {
  search: 1,
  itemRead: 0.3,
  neighboursDepth2: 0.1,
  approvers: 0.05,
  apply: 0.5,
  mapFirstPage: 2,
  wholeMap: 5,
  mcpSearch: 1,
};

/** U15 PD5: the MCP read scenario. */
const MCP_AGENTS = 20;
const MCP_CALLS_PER_MINUTE = 30;
const MCP_MINUTES = 2;

const p95 = (samples: number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
};
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function timed(fn: (i: number) => Promise<unknown>, samples = SAMPLES) {
  const seconds: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const started = performance.now();
    await fn(i);
    seconds.push((performance.now() - started) / 1000);
  }
  return p95(seconds);
}

/** A warm-up pass, then the median p95 of three runs, each bounded by 60 seconds. */
async function measure(fn: (i: number) => Promise<unknown>, samples = SAMPLES) {
  await timed(fn, Math.min(samples, 3));
  const runs: number[] = [];
  for (let r = 0; r < RUNS; r += 1) {
    const run = timed((i) => fn(r * samples + i), samples);
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error('run took longer than 60 seconds')),
        RUN_TIMEOUT_MS,
      ).unref(),
    );
    runs.push(await Promise.race([run, timeout]));
  }
  return median(runs);
}

describe('U3 at 10,000 items', () => {
  let f: ApiFixture;
  let cookie: string;
  let org: string;
  let ids: string[];
  let deepest: string;
  const su = (text: string, params: unknown[] = []) => f.t.pool('superuser').query(text, params);
  const inOrg = <T>(fn: Parameters<typeof withOrganisation<T>>[2]) =>
    withOrganisation(f.db, org, fn);

  beforeAll(async () => {
    f = await apiFixture();
    cookie = await f.signIn('acme', 'owner');
    org = f.s.acme.organisationId;
    const owner = f.s.acme.ownerId;
    const words = ['invoice', 'travel', 'refund', 'payroll', 'supplier', 'discount', 'contract'];
    // Items with five versions each, approved one minute apart.
    await su(
      `WITH g AS (
         SELECT n, gen_random_uuid() AS item_id,
                (SELECT array_agg(gen_random_uuid()) FROM generate_series(1, $5) WHERE n IS NOT NULL) AS versions
           FROM generate_series(1, $3) n),
       v AS (
         SELECT g.n, g.item_id, k, g.versions[k] AS version_id, g.versions[k - 1] AS base_id,
                gen_random_uuid() AS proposal_id,
                timestamptz '2026-01-01' + (g.n * $5 + k) * interval '1 minute' AS at
           FROM g, generate_series(1, $5) k),
       p AS (
         INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         SELECT proposal_id, $1, CASE WHEN k = 1 THEN 'create' ELSE 'change' END, item_id, base_id, '{}', 'load', 'person', 'user', $2, 'approved', proposal_id::text, 'h'
           FROM v),
       i AS (
         INSERT INTO items (item_id, organisation_id, type, current_version_id, last_reviewed_at, last_reviewed_by)
         SELECT item_id, $1, 'process', versions[$5], timestamptz '2026-01-01' + (n * $5 + $5) * interval '1 minute', $2 FROM g)
       INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, owners, sources, proposal_id, approved_by, approved_at, proposed_by, reason, review_period_days, type_version)
       SELECT version_id, $1, item_id, k, ($4::text[])[1 + n % 7] || ' rule ' || n || ' v' || k,
              'Content of rule ' || n || ' about ' || ($4::text[])[1 + (n * 3) % 7],
              $6::jsonb, '[{"kind":"system","title":"load"}]', proposal_id, $2, at, $2, 'load', 90, 1
         FROM v`,
      [
        org,
        owner,
        ITEMS,
        words,
        VERSIONS_PER_ITEM,
        JSON.stringify([{ kind: 'user', ref_id: owner }]),
      ],
    );
    ids = (
      await su(`SELECT item_id FROM items WHERE organisation_id = $1 ORDER BY item_id`, [org])
    ).rows.map((r) => r.item_id as string);
    await su(
      `INSERT INTO item_search (organisation_id, item_id, document)
       SELECT i.organisation_id, i.item_id, item_search_document(v.title, v.why, v.content, v.type_fields)
         FROM items i JOIN item_versions v ON v.version_id = i.current_version_id WHERE i.organisation_id = $1`,
      [org],
    );
    // 30,000 links: three per item to the next items, in rotating built-in types.
    await su(
      `INSERT INTO links (organisation_id, from_item_id, to_item_id, link_type, added_in_version_id, added_at)
       SELECT $1, a.item_id, b.item_id,
              (ARRAY['relates-to', 'depends-on', 'part-of'])[k], a.current_version_id, timestamptz '2026-06-01'
         FROM (SELECT item_id, current_version_id, row_number() OVER (ORDER BY item_id) AS r FROM items WHERE organisation_id = $1) a
         JOIN generate_series(1, 3) k ON true
         JOIN (SELECT item_id, row_number() OVER (ORDER BY item_id) AS r FROM items WHERE organisation_id = $1) b
           ON b.r = (a.r + k * 7 - 1) % $2 + 1`,
      [org, ITEMS],
    );
    // Contexts 10 deep: items 1..10 become contexts, each in the next; item 11 sits in the first.
    await su(`UPDATE items SET type = 'context' WHERE item_id = ANY($1)`, [
      ids.slice(0, CONTEXT_DEPTH),
    ]);
    for (let d = 0; d < CONTEXT_DEPTH; d += 1) {
      const from = d === 0 ? ids[CONTEXT_DEPTH]! : ids[d - 1]!;
      const to = ids[d]!;
      await su(
        `INSERT INTO links (organisation_id, from_item_id, to_item_id, link_type, added_in_version_id, added_at)
         SELECT $1, $2, $3, 'in-context', current_version_id, timestamptz '2026-06-01' FROM items WHERE item_id = $2`,
        [org, from, to],
      );
    }
    deepest = ids[CONTEXT_DEPTH]!;
    await su('ANALYZE');
    const counts = (
      await su(
        `SELECT (SELECT count(*)::int FROM items WHERE organisation_id = $1) AS items,
                (SELECT count(*)::int FROM item_versions WHERE organisation_id = $1) AS versions,
                (SELECT count(*)::int FROM links WHERE organisation_id = $1) AS links`,
        [org],
      )
    ).rows[0];
    expect(counts).toEqual({
      items: ITEMS,
      versions: ITEMS * VERSIONS_PER_ITEM,
      links: LINKS + CONTEXT_DEPTH,
    });
  }, 600_000);
  afterAll(() => f?.close());

  it('U15 PD5: 20 agents × 30 search_knowledge calls a minute for 2 minutes, p95 under 1 s', async () => {
    const tokens: string[] = [];
    for (let a = 0; a < MCP_AGENTS; a += 1) {
      const res = await f.call({
        method: 'POST',
        url: '/v1/service-accounts',
        cookie,
        body: { name: `Load agent ${a}`, role: 'Reader' },
      });
      if (res.statusCode !== 201) throw new Error(`create agent ${res.statusCode}`);
      tokens.push((res.json() as { token: string }).token);
    }
    const words = ['invoice', 'travel refund', 'payroll rule', 'supplier contract', 'discount'];
    const interval = 60_000 / MCP_CALLS_PER_MINUTE;
    const perAgent = MCP_CALLS_PER_MINUTE * MCP_MINUTES;
    const seconds: number[] = [];
    const failures: string[] = [];
    const started = performance.now();
    const one = async (token: string, i: number) => {
      const t0 = performance.now();
      const res = await f.call({
        method: 'POST',
        url: '/mcp',
        token,
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        body: {
          jsonrpc: '2.0',
          id: i,
          method: 'tools/call',
          params: { name: 'search_knowledge', arguments: { query: words[i % 5] } },
        },
      });
      seconds.push((performance.now() - t0) / 1000);
      if (res.statusCode >= 500) failures.push(`status ${res.statusCode}`);
      else if (res.body.includes('rate-limited')) failures.push('rate-limited');
    };
    // Each agent paces its own calls; calls overlap when one is slower than the interval.
    await Promise.all(
      tokens.map(async (token, a) => {
        const calls: Promise<void>[] = [];
        for (let i = 0; i < perAgent; i += 1) {
          const due = started + (a / MCP_AGENTS + i) * interval;
          const wait = due - performance.now();
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          calls.push(one(token, i));
        }
        await Promise.all(calls);
      }),
    );
    const s = p95(seconds);
    console.log(`MCP search p95 ${s.toFixed(3)} s over ${seconds.length} calls`);
    expect(failures).toEqual([]);
    expect(seconds).toHaveLength(MCP_AGENTS * perAgent);
    expect(s).toBeLessThan(TARGETS.mcpSearch);
  }, 300_000);

  it('NFR2.1: search within 1 s at p95', async () => {
    const words = ['invoice', 'travel refund', 'payroll rule', 'supplier contract', 'discount'];
    const s = await measure((i) => inOrg((trx) => KnowledgeGraphReader.search(trx, words[i % 5]!)));
    console.log(`search p95 ${s.toFixed(3)} s`);
    expect(s).toBeLessThanOrEqual(TARGETS.search);
  }, 300_000);

  it('NFR2.2: GET /v1/items/{id} within 300 ms at p95', async () => {
    const s = await measure(async (i) => {
      const res = await f.call({ url: `/v1/items/${ids[(i * 37) % ITEMS]}`, cookie });
      if (res.statusCode !== 200) throw new Error(`item read ${res.statusCode}`);
    });
    console.log(`item read p95 ${s.toFixed(3)} s`);
    expect(s).toBeLessThanOrEqual(TARGETS.itemRead);
  }, 300_000);

  it('NFR2.3: neighbours at depth 2 within 100 ms, who-may-approve within 50 ms', async () => {
    const n = await measure((i) =>
      inOrg((trx) => KnowledgeGraphReader.neighbours(trx, [ids[(i * 101) % ITEMS]!], 2)),
    );
    const a = await measure(() =>
      inOrg((trx) => KnowledgeGraphWriter.approversFor(trx, { itemId: deepest })),
    );
    console.log(`neighbours p95 ${n.toFixed(3)} s, approvers p95 ${a.toFixed(3)} s`);
    expect(n).toBeLessThanOrEqual(TARGETS.neighboursDepth2);
    expect(a).toBeLessThanOrEqual(TARGETS.approvers);
  }, 300_000);

  it('NFR2.4: applying an approved change within 500 ms at p95', async () => {
    let next = 0; // a fresh item per call, warm-up included, so no link is added twice
    const s = await measure(async (i) => {
      const itemId = ids[CONTEXT_DEPTH + 1 + next++]!;
      const proposalId = randomUUID();
      const { rows } = await su(`SELECT current_version_id FROM items WHERE item_id = $1`, [
        itemId,
      ]);
      await su(
        `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, idempotency_key, request_hash)
         VALUES ($1, $2, 'change', $3, $4, $5, 'load', 'person', 'user', $6, $7, 'h')`,
        [
          proposalId,
          org,
          itemId,
          rows[0]!.current_version_id,
          JSON.stringify({
            title: `Changed ${i}`,
            addLinks: [{ toItemId: ids[(i + 500) % ITEMS], linkType: 'governs' }],
          }),
          f.s.acme.ownerId,
          proposalId,
        ],
      );
      await inOrg((trx) =>
        KnowledgeGraphWriter.applyApprovedChange(trx, { proposalId, approvedBy: f.s.acme.ownerId }),
      );
    });
    console.log(`apply p95 ${s.toFixed(3)} s (including the proposal insert)`);
    expect(s).toBeLessThanOrEqual(TARGETS.apply);
  }, 300_000);

  it('NFR3.1: the map first page within 2 s at p95, the whole map within 5 s', async () => {
    const first = await measure(async () => {
      const res = await f.call({ url: '/v1/graph?limit=2000', cookie });
      if (res.statusCode !== 200) throw new Error(`graph ${res.statusCode}`);
    }, 5);
    const whole = await measure(async () => {
      let cursor: string | null = '';
      let items = 0;
      while (cursor !== null) {
        const url: string = `/v1/graph?limit=2000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const body: { items: unknown[]; nextCursor: string | null } = (
          await f.call({ url, cookie })
        ).json();
        items += body.items.length;
        cursor = body.nextCursor;
      }
      if (items < ITEMS) throw new Error(`map had ${items} items`);
    }, 3);
    console.log(`map first page p95 ${first.toFixed(3)} s, whole map ${whole.toFixed(3)} s`);
    expect(first).toBeLessThanOrEqual(TARGETS.mapFirstPage);
    expect(whole).toBeLessThanOrEqual(TARGETS.wholeMap);
  }, 300_000);
});
