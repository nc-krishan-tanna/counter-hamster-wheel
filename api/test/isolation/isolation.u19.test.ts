import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestQueue } from '../../../test/fixtures.ts';
import { invite } from '../../src/identity/index.ts';
import { insertLogo } from '../../src/web-admin/repo.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';
import { multipart } from '../ingestion/harness.ts';
import { memoryLogoStore } from '../web-admin/memory-logo-store.ts';

const TYPE = 'u19.isolation-job';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('0000000dIHDR', 'latin1'),
]);

/**
 * NFR14.1, NFR14.3: every U19 route used as organisation B (Globex) on organisation A's (Acme)
 * dead letters, people, invitations and logos gets nothing back and changes nothing.
 */
describe('U19 organisations kept apart', () => {
  let f: U2Api;
  let globex: string;
  let acmeDeadLetter: string;
  let acmeLogo: string;
  const logos = memoryLogoStore();

  const asGlobex = (
    method: string,
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) =>
    f.call({
      method: method as 'GET',
      url,
      org: 'globex',
      cookie: globex,
      ...(body !== undefined ? { body } : {}),
      ...(headers ? { headers } : {}),
    });
  const acmeActivity = async () =>
    (
      await f.su('SELECT count(*)::int AS n FROM admin_activity WHERE organisation_id = $1', [
        f.s.acme.organisationId,
      ])
    ).rows[0]!.n;

  beforeAll(async () => {
    f = await u2Api({ installMode: 'hosted', logoStore: logos.store });
    await createTestQueue(f.t, TYPE);
    globex = await f.ownerCookie('globex');
    await invite(f.deps, f.admin, { email: 'acme-only@x.example', role: 'Reader' });
    await f.inOrg('acme', (trx) => f.jobQueue.enqueue(trx, TYPE, { n: 1 }));
    for (let i = 0; i < 50 && !acmeDeadLetter; i += 1) {
      const [job] = await f.jobQueue.take([TYPE], 1);
      if (job) {
        await f.jobQueue.fail(job.jobId, { code: 'x', message: 'x' }, false);
        const { deadLetters } = await f.inOrg('acme', (trx) =>
          f.jobQueue.deadLetters(trx, { type: TYPE }),
        );
        acmeDeadLetter = deadLetters[0]!.deadLetterId;
      } else await new Promise((r) => setTimeout(r, 100));
    }
    acmeLogo = (
      await f.inOrg('acme', (trx) =>
        insertLogo(trx, {
          objectKey: `${f.s.acme.organisationId}/logo/a`,
          contentType: 'image/png',
          sizeBytes: PNG.length,
        }),
      )
    ).logoId;
    await f.su('UPDATE organisation_settings SET logo_ref = $1 WHERE organisation_id = $2', [
      acmeLogo,
      f.s.acme.organisationId,
    ]);
    await logos.store
      .forOrganisation(f.s.acme.organisationId)
      .put(`${f.s.acme.organisationId}/logo/a`, PNG);
  });
  afterAll(() => f?.close());

  it('isolation: GET /v1/dead-letters', async () => {
    const res = await asGlobex('GET', '/v1/dead-letters');
    expect(res.statusCode).toBe(200);
    expect(res.json().deadLetters).toEqual([]);
  });
  it('isolation: POST /v1/dead-letters/{deadLetterId}/retry', async () => {
    const before = await acmeActivity();
    const url = `/v1/dead-letters/${encodeURIComponent(acmeDeadLetter)}/retry`;
    expect((await asGlobex('POST', url)).statusCode).toBe(404);
    expect(await acmeActivity()).toBe(before);
  });
  it('isolation: POST /v1/dead-letters/{deadLetterId}/discard', async () => {
    const url = `/v1/dead-letters/${encodeURIComponent(acmeDeadLetter)}/discard`;
    expect((await asGlobex('POST', url, { reason: 'mine now' })).statusCode).toBe(404);
    const still = await f.inOrg('acme', (trx) => f.jobQueue.deadLetters(trx, { type: TYPE }));
    expect(still.deadLetters.map((d) => d.deadLetterId)).toContain(acmeDeadLetter);
  });
  it('isolation: GET /v1/directory', async () => {
    const res = await asGlobex('GET', '/v1/directory?q=a');
    expect(res.statusCode).toBe(200);
    const ids = res.json().entries.map((e: { id: string }) => e.id);
    expect(ids).not.toContain(f.s.acme.contributorId);
    expect(ids).not.toContain(f.s.acme.groupId);
  });
  it('isolation: GET /v1/users/{userId}/ownership', async () => {
    expect(
      (await asGlobex('GET', `/v1/users/${f.s.acme.contributorId}/ownership`)).statusCode,
    ).toBe(404);
  });
  it('isolation: GET /v1/invitations', async () => {
    const res = await asGlobex('GET', '/v1/invitations');
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('acme-only@x.example');
  });
  it('isolation: POST /v1/settings/organisation/logo', async () => {
    const { payload, contentType } = multipart('logo.png', PNG);
    const res = await asGlobex('POST', '/v1/settings/organisation/logo', payload, {
      'content-type': contentType,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect([...logos.objects.keys()].filter((k) => k.startsWith(f.s.acme.organisationId))).toEqual([
      `${f.s.acme.organisationId}/logo/a`,
    ]);
    // Acme's logo is never Globex's to save.
    const saved = await asGlobex('PUT', '/v1/settings/organisation', { logoRef: acmeLogo });
    expect(saved.statusCode).toBe(422);
  });
  it('isolation: GET /v1/organisation/logo', async () => {
    expect((await asGlobex('GET', '/v1/organisation/logo')).statusCode).toBe(404);
  });
  it('isolation: GET /v1/signup', async () => {
    const res = await f.call({ url: '/v1/signup', host: 'localhost' });
    expect(res.body).not.toMatch(/acme|globex/i);
    expect((await asGlobex('GET', '/v1/signup')).statusCode).toBe(404);
  });
  it('isolation: GET /v1/signup/address-availability', async () => {
    const res = await f.call({
      url: '/v1/signup/address-availability?address=acme',
      host: 'localhost',
      remoteAddress: '10.30.0.1',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(f.s.acme.organisationId);
    expect(res.body).not.toMatch(/Acme/);
  });
  it('isolation: table organisation_logos', async () => {
    const seen = await f.inOrg('globex', (trx) =>
      trx.selectFrom('organisation_logos').select('logo_id').execute(),
    );
    expect(seen.map((r) => r.logo_id)).not.toContain(acmeLogo);
  });
});
