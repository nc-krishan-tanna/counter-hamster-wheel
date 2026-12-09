import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallContext, Connector } from '../../src/contract.ts';
import { createGoogleConnector } from '../../src/google/index.ts';
import { READ_ONLY_SCOPES } from '../../src/google/manifest.ts';
import { clearTokenCache } from '../../src/google/token.ts';
import { MIME, ORIGINS, type FakeGoogle, type Scripted } from './fake-google.ts';
import {
  ALICE,
  BOB,
  CONTENT_MARKER,
  KEY_MARKER,
  at,
  ctxOf,
  driveScope,
  folderScope,
  groupScope,
  markedCredentials,
  personScope,
  world,
} from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GOOGLE_SRC = fileURLToPath(new URL('../../src/google/', import.meta.url));
const connector = createGoogleConnector();
const SCOPES = [
  folderScope('f-alice'),
  driveScope('d-eng'),
  personScope(ALICE),
  groupScope(at('team')),
];

/** A world whose names, titles, cells, meeting titles and transcript text carry the marker. */
function markedWorld() {
  const fake = world({ marker: CONTENT_MARKER });
  fake.file({
    id: 't-doc-1',
    name: `Meeting ${CONTENT_MARKER}`,
    mimeType: MIME.doc,
    owner: BOB,
    text: `Transcript ${CONTENT_MARKER}`,
  });
  fake.meeting({
    id: 'm-1',
    organiser: BOB,
    endTime: new Date(Date.now() - 3_600_000).toISOString(),
    transcripts: [{ id: 't-1', state: 'FILE_GENERATED', documentId: 't-doc-1' }],
  });
  return fake;
}

/** Runs every C4 operation once; returns what each returned or threw. */
async function everyOperation(fake: FakeGoogle, ctx: CallContext = ctxOf(fake)) {
  const credentials = markedCredentials();
  const c = connector as Required<Connector>;
  const settle = (p: Promise<unknown>) =>
    p.then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error: error as Error }),
    );
  const results = [
    await settle(c.testConnection(credentials, ctx)),
    await settle(c.describeScopes(credentials, ctx)),
    await settle(c.listChanges({ credentials, scopes: SCOPES, cursor: null, pageSize: 100 }, ctx)),
    await settle(c.fetchDocument({ credentials, externalId: `file:${ALICE}:doc-1` }, ctx)),
    await settle(c.fetchDocument({ credentials, externalId: `file:${ALICE}:sheet-1` }, ctx)),
    await settle(c.fetchDocument({ credentials, externalId: `file:${BOB}:txt-1` }, ctx)),
    await settle(c.fetchDocument({ credentials, externalId: `meet:${BOB}:t-doc-1` }, ctx)),
  ];
  const subscribed = await settle(
    c.subscribe({ credentials, scopes: SCOPES, callbackUrl: 'https://ce.example.org/v1/x' }, ctx),
  );
  results.push(subscribed);
  const subscriptionId =
    (subscribed.value as { subscriptionId?: string } | undefined)?.subscriptionId ?? 'none';
  results.push(await settle(c.renew({ credentials, subscriptionId }, ctx)));
  results.push(await settle(c.unsubscribe({ credentials, subscriptionId }, ctx)));
  results.push(
    await settle(
      c.verifyPush({
        headers: { 'x-goog-channel-token': 'x' },
        query: {},
        body: new Uint8Array(),
        secret: 'y',
      }),
    ),
  );
  return results;
}

describe('guards', () => {
  beforeEach(() => clearTokenCache());
  afterEach(() => vi.unstubAllGlobals());

  it('every operation runs with the global fetch replaced by a stub that throws, through fixed origins only (NFR5.15)', async () => {
    const global = vi.fn(() => {
      throw new Error('global fetch used');
    });
    vi.stubGlobal('fetch', global);
    const fake = markedWorld();
    const results = await everyOperation(fake);
    expect(global).not.toHaveBeenCalled();
    // Only renew is refused here: it always asks for a fresh subscription (BR5.2).
    expect(results.filter((r) => r.error).map((r) => r.error!.message)).toEqual([
      'Google Drive channels cannot be extended; subscribe again',
    ]);
    expect(new Set(fake.requests.map((r) => r.origin))).toEqual(new Set(ORIGINS));
  });

  it('ESLint refuses a global fetch, a node:https import and other jose imports in connector code', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string) => {
      const [result] = await eslint.lintText(code, {
        filePath: `${GOOGLE_SRC}planted.ts`,
      });
      return result!.messages.map((m) => m.ruleId);
    };
    expect(await lint("export const x = () => fetch('https://example.invalid');\n")).toContain(
      'no-restricted-globals',
    );
    expect(await lint("import https from 'node:https';\nexport const x = https;\n")).toContain(
      'no-restricted-imports',
    );
    expect(
      await lint("import { jwtVerify } from 'jose';\nexport const x = jwtVerify;\n"),
    ).toContain('no-restricted-imports');
    expect(
      await lint("import { decodeJwt } from 'jose/jwt/decode';\nexport const x = decodeJwt;\n"),
    ).toContain('no-restricted-imports');
    expect(
      await lint(
        "import { SignJWT, importPKCS8 } from 'jose';\nexport const x = [SignJWT, importPKCS8];\n",
      ),
    ).toEqual([]);
  });

  it('asks Google only for read-only scopes: the BR1.4 list, and nothing else in the source (NFR5.12)', () => {
    expect([...READ_ONLY_SCOPES]).toEqual([
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/spreadsheets.readonly',
      'https://www.googleapis.com/auth/meetings.space.readonly',
      'https://www.googleapis.com/auth/admin.directory.customer.readonly',
      'https://www.googleapis.com/auth/admin.directory.user.readonly',
      'https://www.googleapis.com/auth/admin.directory.group.readonly',
      'https://www.googleapis.com/auth/admin.directory.group.member.readonly',
    ]);
    const found = readdirSync(GOOGLE_SRC)
      .filter((f) => f.endsWith('.ts'))
      .flatMap(
        (f) =>
          readFileSync(`${GOOGLE_SRC}${f}`, 'utf8').match(/googleapis\.com\/auth\/[\w.]+/g) ?? [],
      );
    expect(found.length).toBe(READ_ONLY_SCOPES.length);
    for (const scope of found) expect(scope).toMatch(/\.readonly$/);
  });
});

/** NFR5.13, NFR6.4: no key material or content in any message, request or return value. */
describe('leak tests', () => {
  beforeEach(() => clearTokenCache());

  it('the key marker reaches only the token assertion, and no return value', async () => {
    const fake = markedWorld();
    const results = await everyOperation(fake);
    for (const r of fake.requests.filter((x) => x.path !== '/token'))
      expect(`${r.url} ${r.body}`).not.toContain(KEY_MARKER);
    const assertions = fake.assertions.map((a) => JSON.stringify(a));
    expect(assertions.every((a) => a.includes(KEY_MARKER))).toBe(true);
    for (const r of results) {
      expect(JSON.stringify(r.value ?? null)).not.toContain(KEY_MARKER);
      expect(r.error?.message ?? '').not.toContain(KEY_MARKER);
    }
  });

  const failures: [string, Scripted][] = [
    ['401', { status: 401 }],
    ['403', { status: 403, reason: 'forbidden' }],
    ['403 rate limit', { status: 403, reason: 'rateLimitExceeded' }],
    ['404', { status: 404, reason: 'notFound' }],
    ['429', { status: 429 }],
    ['500', { status: 500 }],
    ['a network error', { network: true }],
    ['a refused token', { status: 400, error: 'invalid_grant', description: CONTENT_MARKER }],
  ];

  it.each(failures)(
    'every error path on %s throws messages without either marker',
    async (_, answer) => {
      const fake = markedWorld();
      fake.fail(answer.error ? '/token' : /^(GET|POST) \/(drive|admin|v2|v4)\//, answer);
      const results = await everyOperation(fake);
      const errors = results.filter((r) => r.error).map((r) => r.error!.message);
      expect(errors.length).toBeGreaterThan(1);
      for (const message of errors) {
        expect(message).not.toContain(CONTENT_MARKER);
        expect(message).not.toContain(KEY_MARKER);
      }
    },
  );

  it('the bad-key path never repeats the key', async () => {
    const fake = world();
    const error = await connector
      .testConnection(
        {
          serviceAccountKey: `{"type":"service_account","private_key":"${KEY_MARKER}"}`,
          adminEmail: ALICE,
        },
        ctxOf(fake),
      )
      .catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain(KEY_MARKER);
  });
});
