import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestQueue } from '../../../test/fixtures.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';
import { multipart } from '../ingestion/harness.ts';
import { memoryLogoStore } from './memory-logo-store.ts';

const TYPE = 'u19.route-job';
const OP = 'operator.localhost';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('0000000dIHDR', 'latin1'),
]);
const SVG = readFileSync(new URL('./fixtures/svg/figma.svg', import.meta.url));

/** U19 Contract changes CC1 to CC14 over HTTP (functional spec; security design). */
describe('U19 routes (hosted)', () => {
  let f: U2Api;
  let admin: string;
  let contributor: string;
  let globexAdmin: string;
  const logos = memoryLogoStore();

  const json = (res: { body: string }) => JSON.parse(res.body);
  const upload = (
    cookie: string,
    bytes: Buffer,
    o: { org?: 'acme' | 'globex'; origin?: string } = {},
  ) => {
    const { payload, contentType } = multipart('logo.gif', bytes);
    return f.call({
      method: 'POST',
      url: '/v1/settings/organisation/logo',
      cookie,
      ...(o.org ? { org: o.org } : {}),
      headers: { 'content-type': contentType, ...(o.origin ? { origin: o.origin } : {}) },
      body: payload,
    });
  };

  /** One failed job of acme, for good. */
  async function deadLetter() {
    await f.inOrg('acme', (trx) => f.jobQueue.enqueue(trx, TYPE, { secret: 'payload' }));
    for (let i = 0; i < 50; i += 1) {
      const [job] = await f.jobQueue.take([TYPE], 1);
      if (job) {
        await f.jobQueue.fail(job.jobId, { code: 'broken', message: 'it broke' }, false);
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const { deadLetters } = await f.inOrg('acme', (trx) =>
      f.jobQueue.deadLetters(trx, { type: TYPE }),
    );
    return deadLetters.at(-1)!.deadLetterId;
  }

  const raise = async (title: string, cookie: string) => {
    const res = await f.call({
      method: 'POST',
      url: '/v1/proposals',
      cookie,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        kind: 'create',
        reason: 'Needed',
        changes: {
          title,
          type: 'glossary-term',
          content: 'A definition',
          owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
        },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return json(res) as { proposalId: string; revision: number };
  };

  beforeAll(async () => {
    f = await u2Api({ installMode: 'hosted', logoStore: logos.store });
    await createTestQueue(f.t, TYPE);
    admin = await f.ownerCookie('acme');
    globexAdmin = await f.ownerCookie('globex');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
  });
  afterAll(() => f?.close());

  describe('CC1 to CC3 dead letters', () => {
    it('needs a signed-in Admin', async () => {
      expect((await f.call({ url: '/v1/dead-letters' })).statusCode).toBe(401);
      expect((await f.call({ url: '/v1/dead-letters', cookie: contributor })).statusCode).toBe(403);
    });

    it('lists type, error, attempts and time, never the payload', async () => {
      const id = await deadLetter();
      const res = await f.call({ url: `/v1/dead-letters?type=${TYPE}&limit=50`, cookie: admin });
      expect(res.statusCode, res.body).toBe(200);
      const row = json(res).deadLetters.find(
        (d: { deadLetterId: string }) => d.deadLetterId === id,
      );
      expect(Object.keys(row).sort()).toEqual([
        'attempts',
        'deadLetterId',
        'error',
        'failedAt',
        'type',
      ]);
      expect(res.body).not.toContain('payload');
      expect(json(res)).toHaveProperty('nextCursor');
    });

    it('retries one (202) and answers 404 for an unknown id', async () => {
      const id = await deadLetter();
      const url = `/v1/dead-letters/${encodeURIComponent(id)}/retry`;
      const res = await f.call({ method: 'POST', url, cookie: admin });
      expect(res.statusCode, res.body).toBe(202);
      expect(json(res)).toEqual({});
      const again = await f.call({ method: 'POST', url, cookie: admin });
      expect(again.statusCode).toBe(404);
    });

    it('discards one with a reason (204); refuses a blank reason and unknown fields', async () => {
      const id = await deadLetter();
      const url = `/v1/dead-letters/${encodeURIComponent(id)}/discard`;
      const blank = await f.call({ method: 'POST', url, cookie: admin, body: { reason: ' ' } });
      expect(blank.statusCode).toBe(422);
      expect(json(blank).code).toBe('reason-required');
      const extra = await f.call({
        method: 'POST',
        url,
        cookie: admin,
        body: { reason: 'Not needed', also: 1 },
      });
      expect(extra.statusCode).toBe(422);
      const res = await f.call({
        method: 'POST',
        url,
        cookie: admin,
        body: { reason: 'Not needed' },
      });
      expect(res.statusCode, res.body).toBe(204);
    });

    it("answers 404 for another organisation's dead letter", async () => {
      const id = await deadLetter();
      const res = await f.call({
        method: 'POST',
        url: `/v1/dead-letters/${encodeURIComponent(id)}/retry`,
        org: 'globex',
        cookie: globexAdmin,
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('CC4 proposer=me', () => {
    it('lists only what the caller raised, and refuses any other value', async () => {
      const mine = await raise('Raised by the contributor', contributor);
      const theirs = await raise('Raised by the Admin', admin);
      const res = await f.call({ url: '/v1/proposals?proposer=me&limit=200', cookie: contributor });
      expect(res.statusCode, res.body).toBe(200);
      const ids = json(res).proposals.map((p: { proposalId: string }) => p.proposalId);
      expect(ids).toContain(mine.proposalId);
      expect(ids).not.toContain(theirs.proposalId);
      const bad = await f.call({ url: '/v1/proposals?proposer=someone', cookie: contributor });
      expect(bad.statusCode).toBe(422);
    });
  });

  describe('CC5 directory', () => {
    it('finds people and groups by name for a Contributor, without emails', async () => {
      const res = await f.call({ url: '/v1/directory?q=a', cookie: contributor });
      expect(res.statusCode, res.body).toBe(200);
      const { entries } = json(res);
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.length).toBeLessThanOrEqual(20);
      for (const e of entries)
        expect(Object.keys(e).sort()).toEqual(['canOwn', 'id', 'kind', 'name']);
      expect(res.body).not.toContain('@');
    });

    it('refuses a blank search, a Reader and a service account', async () => {
      expect((await f.call({ url: '/v1/directory?q=', cookie: contributor })).statusCode).toBe(422);
      expect((await f.call({ url: '/v1/directory', cookie: contributor })).statusCode).toBe(422);
      expect(
        (await f.call({ url: '/v1/directory?q=a', token: f.s.acme.agent.token })).statusCode,
      ).toBe(403);
      await f.su(`UPDATE "user" SET role = 'Reader' WHERE id = $1`, [f.s.acme.contributorId]);
      try {
        expect((await f.call({ url: '/v1/directory?q=a', cookie: contributor })).statusCode).toBe(
          403,
        );
      } finally {
        await f.su(`UPDATE "user" SET role = 'Contributor' WHERE id = $1`, [
          f.s.acme.contributorId,
        ]);
      }
    });
  });

  describe('CC6 ownership', () => {
    it('answers counts and titles for an Admin; 404 unknown; 403 others', async () => {
      const res = await f.call({
        url: `/v1/users/${f.s.acme.contributorId}/ownership`,
        cookie: admin,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(json(res)).toEqual({
        itemCount: expect.any(Number),
        items: expect.any(Array),
        waitingProposalCount: expect.any(Number),
      });
      expect(
        (await f.call({ url: `/v1/users/${randomUUID()}/ownership`, cookie: admin })).statusCode,
      ).toBe(404);
      expect(
        (await f.call({ url: `/v1/users/${f.s.globex.ownerId}/ownership`, cookie: admin }))
          .statusCode,
      ).toBe(404);
      expect(
        (await f.call({ url: `/v1/users/${f.s.acme.ownerId}/ownership`, cookie: contributor }))
          .statusCode,
      ).toBe(403);
    });
  });

  describe('CC7 logo', () => {
    it('has no logo before one is saved', async () => {
      expect((await f.call({ url: '/v1/organisation/logo', cookie: contributor })).statusCode).toBe(
        404,
      );
    });

    it('stores an upload (201), saves it with the settings and serves it sandboxed', async () => {
      const res = await upload(admin, PNG);
      expect(res.statusCode, res.body).toBe(201);
      const { logoRef } = json(res);
      const saved = await f.call({
        method: 'PUT',
        url: '/v1/settings/organisation',
        cookie: admin,
        body: { logoRef },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      const logo = await f.call({ url: '/v1/organisation/logo', cookie: contributor });
      expect(logo.statusCode).toBe(200);
      expect(logo.headers['content-type']).toBe('image/png');
      expect(logo.headers['x-content-type-options']).toBe('nosniff');
      expect(logo.headers['content-security-policy']).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      expect(logo.headers['cache-control']).toBe('private, max-age=300');
      expect(logo.rawPayload.equals(PNG)).toBe(true);
    });

    it('serves an SVG as its cleaned bytes, and a new save removes the old file', async () => {
      const before = logos.objects.size;
      const { logoRef } = json(await upload(admin, SVG));
      await f.call({
        method: 'PUT',
        url: '/v1/settings/organisation',
        cookie: admin,
        body: { logoRef },
      });
      expect(logos.objects.size).toBe(before);
      const logo = await f.call({ url: '/v1/organisation/logo', cookie: admin });
      expect(logo.headers['content-type']).toBe('image/svg+xml');
      expect(logo.body).toMatch(/^<svg/);
    });

    it('refuses the wrong type, a file over 512 KB, a non-Admin and a foreign Origin', async () => {
      const gif = await upload(admin, Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'));
      expect(gif.statusCode).toBe(422);
      expect(json(gif).errors[0].field).toBe('file');
      const big = await upload(admin, Buffer.concat([PNG, Buffer.alloc(512 * 1024)]));
      expect(big.statusCode).toBe(413);
      expect((await upload(contributor, PNG)).statusCode).toBe(403);
      expect((await upload(admin, PNG, { origin: 'https://evil.example' })).statusCode).toBe(403);
    });

    it('answers 503 when the store cannot be reached', async () => {
      logos.state.down = true;
      try {
        expect((await upload(admin, PNG)).statusCode).toBe(503);
      } finally {
        logos.state.down = false;
      }
    });

    it('allows 20 uploads an hour per organisation', async () => {
      for (let i = 0; i < 20; i += 1)
        expect((await upload(globexAdmin, PNG, { org: 'globex' })).statusCode).toBe(201);
      const refused = await upload(globexAdmin, PNG, { org: 'globex' });
      expect(refused.statusCode).toBe(429);
      expect(refused.headers['retry-after']).toBeTruthy();
    });
  });

  describe('CC8 setup guide', () => {
    it('shows and keeps the step and finishing time for an Admin only', async () => {
      await f.su(
        'UPDATE organisations SET setup_guide_completed_at = NULL, setup_guide_step = NULL WHERE organisation_id = $1',
        [f.s.acme.organisationId],
      );
      const put = (body: object) =>
        f.call({ method: 'PUT', url: '/v1/settings/organisation', cookie: admin, body });
      expect((await put({ setupStep: 5 })).statusCode).toBe(422);
      expect(json(await put({ setupStep: 3 }))).toMatchObject({
        setupStep: 3,
        setupCompletedAt: null,
      });
      const done = json(await put({ setupCompleted: true }));
      expect(typeof done.setupCompletedAt).toBe('string');
      const read = await f.call({ url: '/v1/settings/organisation', cookie: admin });
      expect(json(read)).toMatchObject({ setupStep: 3, setupCompletedAt: done.setupCompletedAt });
      const member = await f.call({ url: '/v1/settings/organisation', cookie: contributor });
      expect(json(member)).not.toHaveProperty('setupStep');
    });
  });

  describe('CC9 public organisation', () => {
    it('says the install is hosted and setup is not open', async () => {
      const res = await f.call({ url: '/v1/organisation/public' });
      expect(res.statusCode).toBe(200);
      expect(json(res)).toEqual({
        name: expect.any(String),
        status: 'active',
        hosted: true,
        setupOpen: false,
      });
    });
  });

  describe('CC10 and CC11 sign-up address', () => {
    it('answers the service address at the bare address only', async () => {
      const res = await f.call({ url: '/v1/signup', host: 'localhost' });
      expect(res.statusCode, res.body).toBe(200);
      expect(json(res)).toEqual({ serviceAddress: 'localhost' });
      expect((await f.call({ url: '/v1/signup' })).statusCode).toBe(404);
    });

    it('answers availability without naming the holder; 422 a bad address', async () => {
      const check = (address: string, remoteAddress = '10.20.0.1') =>
        f.call({
          url: `/v1/signup/address-availability?address=${encodeURIComponent(address)}`,
          host: 'localhost',
          remoteAddress,
        });
      expect(json(await check('fresh-co'))).toEqual({ available: true });
      const taken = await check('acme');
      expect(json(taken)).toEqual({ available: false, suggestion: expect.any(String) });
      expect(taken.body).not.toContain(f.s.acme.organisationId);
      expect((await check('-bad')).statusCode).toBe(422);
      expect(
        (await f.call({ url: '/v1/signup/address-availability?address=acme' })).statusCode,
      ).toBe(404);
    });

    it('allows 60 checks a minute per client address', async () => {
      const check = () =>
        f.call({
          url: '/v1/signup/address-availability?address=fresh-co',
          host: 'localhost',
          remoteAddress: '10.20.0.99',
        });
      for (let i = 0; i < 60; i += 1) expect((await check()).statusCode).toBe(200);
      const refused = await check();
      expect(refused.statusCode).toBe(429);
      expect(refused.headers['retry-after']).toBeTruthy();
    });
  });

  describe('CC12 pending invitations', () => {
    it('lists them for an Admin, newest first; 403 for others', async () => {
      const sent = await f.call({
        method: 'POST',
        url: '/v1/invitations',
        cookie: admin,
        body: { email: `new-${randomUUID()}@acme.example`, role: 'Reader' },
      });
      expect(sent.statusCode, sent.body).toBe(201);
      const res = await f.call({ url: '/v1/invitations?limit=10', cookie: admin });
      expect(res.statusCode, res.body).toBe(200);
      expect(json(res).invitations[0]).toEqual({
        invitationId: json(sent).invitationId,
        email: json(sent).email,
        role: 'Reader',
        sentAt: expect.any(String),
        expiresAt: expect.any(String),
      });
      expect((await f.call({ url: '/v1/invitations', cookie: contributor })).statusCode).toBe(403);
    });
  });

  describe('CC13 revising through a draft', () => {
    const changes = (title: string) => ({
      title,
      type: 'glossary-term',
      content: 'A definition',
      owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
    });
    const draftFor = async (proposalId: string, cookie = contributor) => {
      const res = await f.call({
        method: 'POST',
        url: '/v1/drafts',
        cookie,
        body: { kind: 'create', changes: changes('Renamed'), proposalId },
      });
      expect(res.statusCode, res.body).toBe(201);
      return json(res) as { draftId: string; proposalId: string };
    };
    const submit = (draftId: string, cookie = contributor) =>
      f.call({
        method: 'POST',
        url: `/v1/drafts/${draftId}/submission`,
        cookie,
        headers: { 'idempotency-key': randomUUID() },
        body: {},
      });
    const askChanges = async (proposalId: string) => {
      const res = await f.call({
        method: 'POST',
        url: `/v1/proposals/${proposalId}/decisions`,
        cookie: admin,
        headers: { 'if-match': `"${proposalId}:open"` },
        body: { outcome: 'request-changes', comment: 'Rename it' },
      });
      expect(res.statusCode, res.body).toBe(201);
    };

    it('keeps proposalId on the draft, and submitting it revises that proposal', async () => {
      const p = await raise('Revise me', contributor);
      await askChanges(p.proposalId);
      const draft = await draftFor(p.proposalId);
      expect(draft.proposalId).toBe(p.proposalId);
      const read = await f.call({ url: `/v1/drafts/${draft.draftId}`, cookie: contributor });
      expect(json(read)).toMatchObject({ proposalId: p.proposalId, changes: changes('Renamed') });
      const res = await submit(draft.draftId);
      expect(res.statusCode, res.body).toBe(200);
      expect(json(res)).toMatchObject({ proposalId: p.proposalId, revision: 2 });
      expect(
        (await f.call({ url: `/v1/drafts/${draft.draftId}`, cookie: contributor })).statusCode,
      ).toBe(404);
    });

    it("answers 404 for someone else's proposal and 409 for one no longer revisable; the draft stays", async () => {
      const theirs = await raise('Not yours', admin);
      await askChanges(theirs.proposalId);
      const a = await draftFor(theirs.proposalId);
      expect((await submit(a.draftId)).statusCode).toBe(404);
      const open = await raise('Still open', contributor);
      const b = await draftFor(open.proposalId);
      expect((await submit(b.draftId)).statusCode).toBe(409);
      for (const d of [a, b])
        expect(
          (await f.call({ url: `/v1/drafts/${d.draftId}`, cookie: contributor })).statusCode,
        ).toBe(200);
    });
  });

  describe('CC14 operator storage', () => {
    it('adds storageBytes to each organisation', async () => {
      const op = await f.operatorCookie();
      const res = await f.call({ url: '/operator/organisations', host: OP, cookie: op });
      expect(res.statusCode, res.body).toBe(200);
      const byAddress = Object.fromEntries(
        json(res).organisations.map((o: { address: string; storageBytes: number }) => [
          o.address,
          o.storageBytes,
        ]),
      );
      // acme keeps one saved logo (the cleaned SVG); globex its last upload.
      expect(byAddress.acme).toBeGreaterThan(0);
      expect(byAddress.globex).toBe(PNG.length);
    });
  });
});

describe('U19 routes (self-hosted)', () => {
  let f: U2Api;
  beforeAll(async () => {
    f = await u2Api({ installMode: 'self-hosted' });
  });
  afterAll(() => f?.close());

  it('has no sign-up address', async () => {
    expect((await f.call({ url: '/v1/signup', host: 'localhost' })).statusCode).toBe(404);
    expect(
      (
        await f.call({
          url: '/v1/signup/address-availability?address=fresh-co',
          host: 'localhost',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('says setup is open only while the organisation has no Admin', async () => {
    const acme = await f.call({ url: '/v1/organisation/public' });
    expect(JSON.parse(acme.body)).toMatchObject({ hosted: false, setupOpen: false });
    await f.su(`INSERT INTO organisations (name, address) VALUES ('New Co', 'newco')`);
    const fresh = await f.call({ url: '/v1/organisation/public', host: 'newco.localhost' });
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect(JSON.parse(fresh.body)).toEqual({
      name: 'New Co',
      status: 'active',
      hosted: false,
      setupOpen: true,
    });
  });
});
