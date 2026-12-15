/**
 * U19 deployment checks (cicd-pipeline.md, Images and end-to-end), against the running stack
 * through Caddy:
 *   docker compose up -d --wait
 *   E2E_BASE_HOSTS=acme.localhost,globex.localhost E2E_CA_FILE=<caddy root> \
 *     npx vitest run --coverage.enabled=false e2e/w-web-change-admin.u19.test.ts
 * With E2E_SHAPE=hosted the operator address (operator.<service>, the service being the
 * organisation host without its first label) is checked too.
 *
 * Paths the API does not own answer with the page; API paths keep the API's answers; /healthz
 * answers 200; the security headers are on both addresses; email sign-in works with them on.
 * The browser's own enforcement of the CSP, and Google and Microsoft sign-in, are the manual
 * check on the hosted copy after deploy (cicd-pipeline.md, NFR5.4).
 */
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
const port = Number(process.env.E2E_PORT || 443);
const ca = process.env.E2E_CA_FILE ? readFileSync(process.env.E2E_CA_FILE) : undefined;
const hosted = process.env.E2E_SHAPE === 'hosted';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(host: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const authority = `${host}${port === 443 ? '' : `:${port}`}`;
  const headers: Record<string, string> = { host: authority };
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (payload) {
    headers['content-type'] = 'application/json';
    headers.origin = `https://${authority}`;
  }
  const connect =
    process.env.E2E_CONNECT_HOST ?? (host.endsWith('.localhost') ? '127.0.0.1' : host);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      { host: connect, port, servername: host, method, path, headers, ca },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

function host(): string {
  if (!hostA)
    throw new Error('E2E_BASE_HOSTS must name the organisation host, for example acme.localhost');
  return hostA;
}
const operatorHost = () => `operator.${host().split('.').slice(1).join('.')}`;

function expectSecurityHeaders(r: Reply) {
  expect(r.headers['content-security-policy']).toBe(CSP);
  expect(r.headers['x-content-type-options']).toBe('nosniff');
  expect(r.headers['referrer-policy']).toBe('same-origin');
}

describe('organisation address', () => {
  it('answers a screen path with the page, never cached', async () => {
    const r = await call(host(), 'GET', '/reviews/00000000-0000-4000-8000-000000000000');
    expect(r.status).toBe(200);
    expect(r.body).toContain('<div id="root"></div>');
    expect(r.headers['cache-control']).toBe('no-cache');
    expectSecurityHeaders(r);
    // script-src 'self': the page carries no inline script.
    expect(r.body).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  });

  it('caches hashed assets for good', async () => {
    const page = await call(host(), 'GET', '/');
    const asset = /src="(\/assets\/[^"]+\.js)"/.exec(page.body)?.[1];
    expect(asset).toBeTruthy();
    const r = await call(host(), 'GET', asset as string);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('answers a missing asset with 404, never the page', async () => {
    const r = await call(host(), 'GET', '/assets/gone-0000.js');
    expect(r.status).toBe(404);
    expect(r.body).not.toContain('<div id="root"></div>');
  });

  it("leaves the API's own answers alone", async () => {
    const r = await call(host(), 'GET', '/v1/unknown');
    expect(r.status).toBe(404);
    expect(String(r.headers['content-type'])).toContain('application/problem+json');
    expectSecurityHeaders(r);
  });

  it('answers /healthz itself', async () => {
    expect((await call(host(), 'GET', '/healthz')).status).toBe(200);
  });

  it('signs in with email and password with the headers on', async () => {
    const address = host().split('.')[0] as string;
    const password = process.env[`SEED_${address.toUpperCase().replace(/-/g, '_')}_OWNER_PASSWORD`];
    if (!password) throw new Error(`SEED_${address.toUpperCase()}_OWNER_PASSWORD is not set`);
    const r = await call(host(), 'POST', '/api/auth/sign-in/email', {
      email: seedEmail('owner', address),
      password,
    });
    expect(r.status, r.body).toBe(200);
    expect(r.headers['set-cookie']).toBeTruthy();
    expectSecurityHeaders(r);
  });
});

describe.runIf(hosted)('operator address', () => {
  it('answers /healthz and the console page with the security headers', async () => {
    expect((await call(operatorHost(), 'GET', '/healthz')).status).toBe(200);
    const page = await call(operatorHost(), 'GET', '/organisations');
    expect(page.status).toBe(200);
    expect(page.body).toContain('<div id="root"></div>');
    expectSecurityHeaders(page);
  });

  it("gives an unknown operator path the API's 404, not the page", async () => {
    const r = await call(operatorHost(), 'GET', '/operator/x');
    expect(r.status).toBe(404);
    expect(r.body).not.toContain('<div id="root"></div>');
  });
});
