import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { previewRequest } from '../../src/impact-assessment/routes.ts';
import { insertApprovedItem, insertLink, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';

/** C1 `POST /assessments`, `GET`/`PUT /settings/risk` (BR3.5, BR4.4; NFR5.1, NFR5.2, NFR5.5). */
describe('impact assessment routes', () => {
  let f: U2Api;
  let stub: StubProvider;
  let admin: string;
  let contributor: string;
  let reader: string;
  let rule: ItemFixture;
  let linked: ItemFixture;

  beforeAll(async () => {
    stub = await startStubProvider();
    // The connection test gets `{ ok: true }`; the contradiction check gets no contradictions.
    stub.respond = (prompt) => (prompt.includes('<<DATA') ? { contradictions: [] } : { ok: true });
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    admin = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    const created = await f.call({
      method: 'POST',
      url: '/v1/service-accounts',
      cookie: admin,
      body: { name: 'Reader bot', role: 'Reader' },
    });
    reader = created.json().token as string;
    const saved = await f.call({
      method: 'PUT',
      url: '/v1/settings/ai-model',
      cookie: admin,
      body: {
        main: {
          connection: 'provider',
          provider: 'anthropic',
          model: 'acme-model',
          key: 'test-key-not-real-u5',
        },
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    rule = await insertApprovedItem(f.t, f.s.acme, { title: 'Refund rule' });
    linked = await insertApprovedItem(f.t, f.s.acme, { title: 'Refund process' });
    await insertLink(f.t, f.s.acme, rule, linked);
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });
  beforeEach(async () => {
    await f.su('DELETE FROM rate_limit_counters');
    await f.su('DELETE FROM risk_settings');
  });

  const change = (over: Record<string, unknown> = {}) => ({
    action: 'update',
    itemId: rule.itemId,
    typeKey: 'glossary-term',
    title: 'Refund rule',
    content: 'Refunds within 30 days.',
    ...over,
  });
  const preview = (
    body: unknown,
    o: { cookie?: string; token?: string } = { cookie: contributor },
  ) => f.call({ method: 'POST', url: '/v1/assessments', body, ...o });

  it('returns the C1 Assessment to a Contributor', async () => {
    const res = await preview({ changes: [change()] });
    expect(res.statusCode, res.body).toBe(200);
    const a = res.json();
    expect(a).toMatchObject({
      status: 'complete',
      riskLevel: 'low',
      reasons: [],
      directlyAffected: [linked.itemId],
      oneLinkFurther: [],
      contradictions: [],
    });
    expect(Number.isNaN(Date.parse(a.assessedAt))).toBe(false);
    expect(a).not.toHaveProperty('subjectRevision');
  });

  it('refuses a Reader with 403 before anything is read (NFR5.1)', async () => {
    const res = await preview({ changes: [change()] }, { token: reader });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('forbidden');
  });

  it('takes actorRole from the signed-in principal and ignores any role in the body', async () => {
    const request = previewRequest(
      { kind: 'user', id: 'u', role: 'Contributor', organisationId: f.s.acme.organisationId },
      { changes: [change()], actorRole: 'admin', organisationId: f.s.globex.organisationId },
    );
    expect(request).toMatchObject({
      actorRole: 'contributor',
      organisationId: f.s.acme.organisationId,
      subject: 'draft',
    });
    const res = await preview({ changes: [change()], actorRole: 'admin' });
    expect(res.statusCode).toBe(200);
  });

  it('refuses more than 20 changes, a title over 200 or content over 20,000 characters with 422 (NFR5.5)', async () => {
    const tooMany = await preview({ changes: Array.from({ length: 21 }, () => change()) });
    expect(tooMany.statusCode).toBe(422);
    const title = await preview({ changes: [change({ title: 't'.repeat(201) })] });
    expect(title.statusCode).toBe(422);
    expect(title.json().errors[0].field).toMatch(/title/);
    const content = await preview({ changes: [change({ content: 'c'.repeat(20_001) })] });
    expect(content.statusCode).toBe(422);
    expect((await preview({ changes: [] })).statusCode).toBe(422);
  });

  it('refuses a body over 256 KB with 413', async () => {
    const res = await preview({
      changes: Array.from({ length: 14 }, () => change({ content: 'c'.repeat(20_000) })),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('payload-too-large');
  });

  it('refuses the 31st preview in a minute for one organisation with 429 and Retry-After (NFR5.2)', async () => {
    // Fixed one-minute windows: start well inside one, so all 31 calls fall in it.
    const into = Date.now() % 60_000;
    if (into > 50_000) await new Promise((r) => setTimeout(r, 60_000 - into + 100));
    for (let i = 0; i < 30; i += 1)
      expect((await preview({ changes: [change({ content: undefined })] })).statusCode).toBe(200);
    const refused = await preview({ changes: [change()] });
    expect(refused.statusCode).toBe(429);
    expect(refused.json().code).toBe('rate-limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // Another organisation has its own count.
    const globex = await f.call({
      method: 'POST',
      url: '/v1/assessments',
      org: 'globex',
      token: f.s.globex.agent.token,
      body: { changes: [change()] },
    });
    expect(globex.statusCode).toBe(200);
  }, 90_000);

  it('GET and PUT /settings/risk need Admin', async () => {
    expect((await f.call({ url: '/v1/settings/risk', cookie: contributor })).statusCode).toBe(403);
    expect(
      (
        await f.call({
          method: 'PUT',
          url: '/v1/settings/risk',
          cookie: contributor,
          body: {
            mediumAffectedCount: 1,
            highAffectedCount: 2,
            mediumTypes: [],
            highContradictionTypes: [],
          },
        })
      ).statusCode,
    ).toBe(403);
    const read = await f.call({ url: '/v1/settings/risk', cookie: admin });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ mediumAffectedCount: 5, highAffectedCount: 15 });
  });

  it('PUT /settings/risk saves and reads back; invalid values get 422 naming the field', async () => {
    const body = {
      mediumAffectedCount: 1,
      highAffectedCount: 2,
      mediumTypes: ['process'],
      highContradictionTypes: ['decision'],
    };
    const saved = await f.call({ method: 'PUT', url: '/v1/settings/risk', cookie: admin, body });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ ...body, updatedBy: f.s.acme.ownerId });
    // With the new thresholds one affected item is Medium.
    expect((await preview({ changes: [change()] })).json().riskLevel).toBe('medium');
    const bad = await f.call({
      method: 'PUT',
      url: '/v1/settings/risk',
      cookie: admin,
      body: { ...body, highAffectedCount: 1 },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().errors).toEqual([expect.objectContaining({ field: 'highAffectedCount' })]);
  });
});
