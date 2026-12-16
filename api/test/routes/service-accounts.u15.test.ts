import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureExtractionAccount } from '../extraction/setup.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';

/** U15 SD5 (BR4.1, NFR5.7): `GET /v1/service-accounts` lists agent accounts for Admins only. */
describe('U15 agent list route', () => {
  let f: U2Api;
  let admin: string;
  let extractionId: string;

  type Account = Record<string, unknown> & { serviceAccountId: string };
  const list = async (cookie = admin) => {
    const res = await f.call({ url: '/v1/service-accounts', cookie });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().serviceAccounts as Account[];
  };
  const create = async (name: string, role: 'Reader' | 'Contributor') => {
    const res = await f.call({
      method: 'POST',
      url: '/v1/service-accounts',
      cookie: admin,
      body: { name, role },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { serviceAccountId: string }).serviceAccountId;
  };
  /** A signed-in person of acme with the given own role. */
  const cookieAs = async (role: string) => {
    const p = await f.addPerson('acme', role);
    await f.su(
      `INSERT INTO account (id, "accountId", "providerId", "userId", password, "updatedAt") SELECT gen_random_uuid()::text, $1, 'credential', $1, password, now() FROM account WHERE "userId" = $2`,
      [p.id, f.s.acme.contributorId],
    );
    return f.signIn('acme', p.email, f.s.acme.contributorPassword);
  };

  beforeAll(async () => {
    f = await u2Api();
    admin = await f.ownerCookie('acme');
    extractionId = (await ensureExtractionAccount(f.su, f.s.acme.organisationId)).id;
  });
  afterAll(() => f?.close());

  it('lists agent accounts only, active first then newest, with the creator and no key', async () => {
    const older = await create('Helpdesk reader', 'Reader');
    const newer = await create('Docs writer', 'Contributor');
    const gone = await create('Old bot', 'Reader');
    await f.su(
      `UPDATE service_accounts SET created_at = now() - interval '2 days' WHERE service_account_id = $1`,
      [older],
    );
    await f.su(
      `UPDATE service_accounts SET created_at = now() - interval '3 days' WHERE service_account_id = $1`,
      [f.s.acme.agent.serviceAccountId],
    );
    const revoked = await f.call({
      method: 'DELETE',
      url: `/v1/service-accounts/${gone}`,
      cookie: admin,
    });
    expect(revoked.statusCode).toBe(204);

    const accounts = await list();
    expect(accounts.map((a) => a.serviceAccountId)).toEqual([
      newer,
      older,
      f.s.acme.agent.serviceAccountId,
      gone,
    ]);
    expect(accounts.map((a) => a.serviceAccountId)).not.toContain(extractionId);
    expect(accounts[0]).toEqual({
      serviceAccountId: newer,
      name: 'Docs writer',
      role: 'Contributor',
      status: 'active',
      createdAt: expect.any(String),
      createdBy: 'Acme owner',
    });
    // The seeded agent has no creator.
    expect(accounts[2]).toMatchObject({ createdBy: null });
    expect(accounts[3]).toMatchObject({ status: 'deactivated' });
    for (const a of accounts) expect(a).not.toHaveProperty('token');
  });

  it('refuses Approvers, Contributors, Readers and service accounts with 403', async () => {
    for (const cookie of [
      await cookieAs('Approver'),
      await cookieAs('Contributor'),
      await cookieAs('Reader'),
    ]) {
      const res = await f.call({ url: '/v1/service-accounts', cookie });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'forbidden' });
    }
    const agent = await f.call({ url: '/v1/service-accounts', token: f.s.acme.agent.token });
    expect(agent.statusCode).toBe(403);
  });

  it('returns at most 200', async () => {
    await f.su(
      `WITH keys AS (
         INSERT INTO apikey (id, "configId", name, "referenceId", key, enabled, "rateLimitEnabled", "requestCount", "createdAt", "updatedAt")
         SELECT gen_random_uuid()::text, 'default', 'bulk', gen_random_uuid()::text, gen_random_uuid()::text, false, false, 0, now(), now()
           FROM generate_series(1, 205)
         RETURNING id
       )
       INSERT INTO service_accounts (organisation_id, name, role, api_key_id)
       SELECT $1, 'Bulk agent', 'Reader', id FROM keys`,
      [f.s.acme.organisationId],
    );
    expect(await list()).toHaveLength(200);
  });
});
