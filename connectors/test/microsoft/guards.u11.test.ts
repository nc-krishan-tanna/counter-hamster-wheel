import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallContext, Connector } from '../../src/contract.ts';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { REQUIRED_PERMISSIONS } from '../../src/microsoft/manifest.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import {
  ERROR_BODY_MARKER,
  GRAPH,
  LOGIN,
  ORIGINS,
  type FakeMicrosoft,
  type Scripted,
} from './fake-microsoft.ts';
import {
  CONTENT_MARKER,
  SECRET_MARKER,
  channelScope,
  chatScope,
  credentials,
  ctxOf,
  libraryScope,
  personScope,
  useFakeClock,
  world,
} from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MICROSOFT_SRC = fileURLToPath(new URL('../../src/microsoft/', import.meta.url));
const connector = createMicrosoftConnector();
const SCOPES = [
  libraryScope('d-docs'),
  channelScope('t-eng', 'c-gen'),
  chatScope('chat-plan'),
  personScope('u-alice'),
];
const DOCUMENTS = [
  'file:d-docs:docx-1',
  'file:d-docs:txt-1',
  'thread:t-eng:c-gen:m-1',
  'chatday:chat-plan:2026-12-08',
  'meet:u-alice:meet-1:tr-1',
];
const markedWorld = () => world({ marker: CONTENT_MARKER });

/** Runs every C4 operation once; returns what each returned or threw. */
async function everyOperation(fake: FakeMicrosoft, ctx: CallContext = ctxOf(fake)) {
  const creds = credentials();
  const c = connector as Required<Connector>;
  const settle = (p: Promise<unknown>) =>
    p.then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error: error as Error }),
    );
  const results = [
    await settle(c.testConnection(creds, ctx)),
    await settle(c.describeScopes(creds, ctx)),
    await settle(
      c.listChanges({ credentials: creds, scopes: SCOPES, cursor: null, pageSize: 100 }, ctx),
    ),
  ];
  for (const externalId of DOCUMENTS)
    results.push(await settle(c.fetchDocument({ credentials: creds, externalId }, ctx)));
  const subscribed = await settle(
    c.subscribe(
      { credentials: creds, scopes: SCOPES, callbackUrl: 'https://ce.example.org/v1/x' },
      ctx,
    ),
  );
  results.push(subscribed);
  const subscriptionId =
    (subscribed.value as { subscriptionId?: string } | undefined)?.subscriptionId ?? 'none';
  results.push(await settle(c.renew({ credentials: creds, subscriptionId }, ctx)));
  results.push(await settle(c.unsubscribe({ credentials: creds, subscriptionId }, ctx)));
  results.push(
    await settle(
      c.verifyPush({
        headers: {},
        query: {},
        body: new TextEncoder().encode(JSON.stringify({ value: [{ clientState: 'x' }] })),
        secret: 'y',
      }),
    ),
  );
  return results;
}

describe('guards', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('every operation runs with the global fetch replaced by a stub that throws, through fixed origins only (NFR5.22)', async () => {
    const global = vi.fn(() => {
      throw new Error('global fetch used');
    });
    vi.stubGlobal('fetch', global);
    const fake = markedWorld();
    const results = await everyOperation(fake);
    expect(global).not.toHaveBeenCalled();
    expect(results.filter((r) => r.error).map((r) => r.error!.message)).toEqual([]);
    expect(new Set(fake.requests.map((r) => r.origin))).toEqual(new Set(ORIGINS));
  });

  it('ESLint refuses a global fetch and a node:https import in connector code', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string) => {
      const [result] = await eslint.lintText(code, { filePath: `${MICROSOFT_SRC}planted.ts` });
      return result!.messages.map((m) => m.ruleId);
    };
    expect(await lint("export const x = () => fetch('https://example.invalid');\n")).toContain(
      'no-restricted-globals',
    );
    expect(await lint("import https from 'node:https';\nexport const x = https;\n")).toContain(
      'no-restricted-imports',
    );
    expect(await lint('export const x = 1;\n')).toEqual([]);
  });

  it('asks only for the BR1.4 read-only permissions, and no source file names a Write permission (NFR5.19)', () => {
    expect([...REQUIRED_PERMISSIONS]).toEqual([
      'Sites.Read.All',
      'Files.Read.All',
      'Team.ReadBasic.All',
      'Channel.ReadBasic.All',
      'ChannelMessage.Read.All',
      'Chat.Read.All',
      'OnlineMeetings.Read.All',
      'OnlineMeetingTranscript.Read.All',
      'User.Read.All',
      'GroupMember.Read.All',
    ]);
    const found = readdirSync(MICROSOFT_SRC)
      .filter((f) => f.endsWith('.ts'))
      .flatMap(
        (f) => readFileSync(`${MICROSOFT_SRC}${f}`, 'utf8').match(/\b[A-Z]\w*\.\w*Write\w*/g) ?? [],
      );
    expect(found).toEqual([]);
  });
});

/** NFR5.20, NFR6.6: no secret, content or Microsoft error text in any message or request. */
describe('leak tests', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('the secret marker reaches only the token request body, and no return value', async () => {
    const fake = markedWorld();
    const results = await everyOperation(fake);
    const token = fake.requests.filter((r) => r.origin === LOGIN);
    expect(token.length).toBeGreaterThan(0);
    for (const r of token) expect(r.body).toContain(SECRET_MARKER);
    for (const r of fake.requests.filter((x) => x.origin !== LOGIN))
      expect(`${r.url} ${r.body} ${JSON.stringify(r.headers)}`).not.toContain(SECRET_MARKER);
    for (const r of results) {
      expect(JSON.stringify(r.value ?? null)).not.toContain(SECRET_MARKER);
      expect(r.error?.message ?? '').not.toContain(SECRET_MARKER);
    }
  });

  const failures: [string, string | RegExp, Scripted][] = [
    ['401', /^\w+ \/v1\.0\//, { status: 401, code: 'InvalidAuthenticationToken' }],
    ['403', /^\w+ \/v1\.0\//, { status: 403, code: 'Forbidden' }],
    ['404', /^\w+ \/v1\.0\//, { status: 404, code: 'itemNotFound' }],
    ['429', /^\w+ \/v1\.0\//, { status: 429, code: 'TooManyRequests' }],
    ['500', /^\w+ \/v1\.0\//, { status: 500, code: 'generalException' }],
    ['a network error', /^\w+ \/v1\.0\//, { network: true }],
    ['a refused token', '/oauth2/v2.0/token', { status: 401, errorNo: 7000215 }],
  ];

  it.each(failures)(
    'every error path on %s throws messages without any marker',
    async (_, match, answer) => {
      const fake = markedWorld();
      fake.fail(match, answer);
      const results = await everyOperation(fake);
      const errors = results.filter((r) => r.error).map((r) => r.error!.message);
      expect(errors.length).toBeGreaterThan(1);
      for (const message of errors)
        for (const marker of [CONTENT_MARKER, SECRET_MARKER, ERROR_BODY_MARKER])
          expect(message).not.toContain(marker);
    },
  );

  it('a tenant, client or secret carrying a marker is refused without repeating it', async () => {
    const fake = world();
    for (const bad of [
      { tenantId: `${CONTENT_MARKER}-tenant` },
      { clientId: `${CONTENT_MARKER}-client` },
      { clientSecret: `${SECRET_MARKER}${'x'.repeat(600)}` },
    ]) {
      const error = await connector
        .testConnection(credentials(bad), ctxOf(fake))
        .catch((e: unknown) => e as Error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(CONTENT_MARKER);
      expect((error as Error).message).not.toContain(SECRET_MARKER);
    }
    expect(fake.requests.some((r) => r.origin === GRAPH)).toBe(false);
  });
});
