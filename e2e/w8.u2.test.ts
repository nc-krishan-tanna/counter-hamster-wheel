/**
 * W8 for U2 (code-generation plan Step 17), against the running containers through Caddy, with
 * Mailpit catching email (`docker compose --profile dev up -d --wait`, MAIL_PROVIDER=mailpit,
 * MAILPIT_URL=http://mailpit:8025). Same command shape as W7 (unit-test-instructions.md), plus
 * E2E_MAILPIT_URL (Mailpit's API from the test machine, for example http://localhost:8025).
 *
 * An Admin invites a new person; the invitation arrives in Mailpit; the person sets a password,
 * verifies the email and signs in with the invited role; a role change applies on the next
 * request; the person is deactivated and refused; an email used in acme cannot be invited in
 * globex; a Contributor's Admin route is refused; first-run setup is closed.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA, hostB] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
const port = Number(process.env.E2E_PORT || 443);
const ca = process.env.E2E_CA_FILE ? readFileSync(process.env.E2E_CA_FILE) : undefined;
const mailpit = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8025';
const run = randomUUID().slice(0, 8);

const seed = (address: string, name: string) => {
  const key = `SEED_${address.toUpperCase().replace(/-/g, '_')}_${name}`;
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set`);
  return value;
};

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function call(
  host: string,
  method: string,
  path: string,
  o: { cookie?: string; body?: unknown } = {},
): Promise<Reply> {
  const authority = `${host}${port === 443 ? '' : `:${port}`}`;
  const headers: Record<string, string> = { host: authority, accept: 'application/json' };
  if (o.cookie) headers.cookie = o.cookie;
  if (method !== 'GET') headers.origin = `https://${authority}`;
  const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
  if (payload) headers['content-type'] = 'application/json';
  const connect =
    process.env.E2E_CONNECT_HOST ?? (host.endsWith('.localhost') ? '127.0.0.1' : host);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      { host: connect, port, servername: host, method, path, headers, ca },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: () => JSON.parse(body),
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

const cookiesOf = (r: Reply) =>
  ([] as string[])
    .concat(r.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

async function signIn(host: string, email: string, password: string) {
  const res = await call(host, 'POST', '/api/auth/sign-in/email', { body: { email, password } });
  return { status: res.status, cookie: cookiesOf(res) };
}

/** The newest Mailpit message to `to`, waiting up to 60 seconds (NFR2.4: within 1 minute). */
async function mailTo(to: string, subject: RegExp): Promise<string> {
  for (let i = 0; i < 60; i += 1) {
    const list = (await (
      await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)
    ).json()) as {
      messages: { ID: string; Subject: string }[];
    };
    const hit = list.messages.find((m) => subject.test(m.Subject));
    if (hit)
      return (
        (await (await fetch(`${mailpit}/api/v1/message/${hit.ID}`)).json()) as { Text: string }
      ).Text;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no email to ${to} matching ${subject}`);
}

describe('W8: invitation, sign-in, roles and deactivation through the containers', () => {
  if (!hostA || !hostB)
    throw new Error(
      'E2E_BASE_HOSTS must name two hosts, for example acme.localhost,globex.localhost',
    );
  const a = hostA.split('.')[0]!;
  const b = hostB.split('.')[0]!;
  const newEmail = `w8-${run}@w8.example`;
  const password = `w8 password ${run} long enough`;
  let admin: string;
  let personId: string;

  beforeAll(async () => {
    const res = await signIn(hostA, seedEmail('owner', a), seed(a, 'OWNER_PASSWORD'));
    expect(res.status).toBe(200);
    admin = res.cookie;
  });

  it('an Admin invites a new person and the invitation arrives', async () => {
    const res = await call(hostA, 'POST', '/v1/invitations', {
      cookie: admin,
      body: { email: newEmail, role: 'Approver' },
    });
    expect(res.status, res.body).toBe(201);
    expect(await mailTo(newEmail, /invited/i)).toContain(
      `/#/invitations/${res.json().invitationId}`,
    );
  }, 90_000);

  it('the person sets a password, verifies the email and signs in with the invited role', async () => {
    const signUp = await call(hostA, 'POST', '/api/auth/sign-up/email', {
      body: { email: newEmail, password, name: 'W8 person' },
    });
    expect(signUp.status, signUp.body).toBe(200);
    const link = /https:\/\/\S+\/api\/auth\/verify-email\?token=\S+/.exec(
      await mailTo(newEmail, /confirm/i),
    )?.[0];
    expect(link).toBeTruthy();
    const url = new URL(link!);
    expect((await call(hostA, 'GET', `${url.pathname}${url.search}`)).status).toBeLessThan(400);
    const signedIn = await signIn(hostA, newEmail, password);
    expect(signedIn.status).toBe(200);
    const me = (await call(hostA, 'GET', '/v1/me', { cookie: signedIn.cookie })).json();
    expect(me.role).toBe('Approver');
    personId = me.id;
  }, 120_000);

  it('a role change applies on the next request; deactivation refuses the person', async () => {
    const { cookie } = await signIn(hostA, newEmail, password);
    expect(
      (
        await call(hostA, 'PATCH', `/v1/users/${personId}`, {
          cookie: admin,
          body: { role: 'Reader' },
        })
      ).status,
    ).toBe(200);
    expect((await call(hostA, 'GET', '/v1/me', { cookie })).json().role).toBe('Reader');
    expect(
      (
        await call(hostA, 'PATCH', `/v1/users/${personId}`, {
          cookie: admin,
          body: { status: 'deactivated' },
        })
      ).status,
    ).toBe(200);
    expect((await call(hostA, 'GET', '/v1/me', { cookie })).status).toBe(401);
    expect((await signIn(hostA, newEmail, password)).status).toBe(401);
  });

  it(`an email used in ${'acme'} cannot be invited in ${'globex'}`, async () => {
    const globexAdmin = (await signIn(hostB, seedEmail('owner', b), seed(b, 'OWNER_PASSWORD')))
      .cookie;
    const res = await call(hostB, 'POST', '/v1/invitations', {
      cookie: globexAdmin,
      body: { email: seedEmail('owner', a), role: 'Reader' },
    });
    expect(res.status).toBe(409);
    expect(res.body).not.toContain(a);
  });

  it("refuses a Contributor's Admin route, and first-run setup is closed", async () => {
    const contributor = (
      await signIn(hostA, seedEmail('contributor', a), seed(a, 'CONTRIBUTOR_PASSWORD'))
    ).cookie;
    expect((await call(hostA, 'GET', '/v1/users', { cookie: contributor })).status).toBe(403);
    const setup = await call(hostA, 'POST', '/v1/setup', {
      body: { name: 'x', email: `x-${run}@x.example`, password: 'long enough password' },
    });
    expect(setup.status).toBe(404);
  });
});
