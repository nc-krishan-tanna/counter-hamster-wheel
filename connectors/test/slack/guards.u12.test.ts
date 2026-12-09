import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallContext, Connector } from '../../src/contract.ts';
import { METHODS } from '../../src/slack/client.ts';
import { createSlackConnector } from '../../src/slack/index.ts';
import { ERROR_BODY_MARKER, SLACK, type FakeSlack, type Scripted } from './fake-slack.ts';
import {
  BOT_TOKEN,
  CONTENT_MARKER,
  SECRET_MARKER,
  SIGNING_SECRET,
  channelScope,
  credentials,
  ctxOf,
  signEvent,
  useFakeClock,
  world,
} from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SLACK_SRC = fileURLToPath(new URL('../../src/slack/', import.meta.url));
const connector = createSlackConnector() as Required<Connector>;
const SCOPES = [channelScope('C0GENERAL1'), channelScope('C0RANDOM01')];
/** Slack's read-only methods, from its Web API reference; anything else changes something. */
const READ_ONLY = new Set([
  'auth.test',
  'conversations.list',
  'conversations.history',
  'conversations.replies',
  'users.info',
  'chat.getPermalink',
]);

/** Runs every C4 operation once; returns what each returned or threw. */
async function everyOperation(
  fake: FakeSlack,
  creds = credentials(),
  ctx: CallContext = ctxOf(fake),
) {
  const settle = (p: Promise<unknown>) =>
    p.then(
      (value) => ({ value, error: undefined }),
      (error: unknown) => ({ value: undefined, error: error as Error }),
    );
  const root = fake.channels.get('C0GENERAL1')!.messages[0]!.ts;
  const file = fake.channels.get('C0GENERAL1')!.messages[3]!.ts;
  const results = [
    await settle(connector.testConnection(creds, ctx)),
    await settle(connector.describeScopes(creds, ctx)),
    await settle(
      connector.listChanges(
        { credentials: creds, scopes: SCOPES, cursor: null, pageSize: 100 },
        ctx,
      ),
    ),
  ];
  for (const externalId of [`thread:C0GENERAL1:${root}`, `thread:C0GENERAL1:${file}`])
    results.push(await settle(connector.fetchDocument({ credentials: creds, externalId }, ctx)));
  const subscribed = await settle(
    connector.subscribe(
      { credentials: creds, scopes: SCOPES, callbackUrl: 'https://ce.example.org/v1/x' },
      ctx,
    ),
  );
  results.push(subscribed);
  results.push(
    await settle(connector.renew({ credentials: creds, subscriptionId: 'slack:T0TESTWS1' }, ctx)),
  );
  results.push(
    await settle(
      connector.unsubscribe({ credentials: creds, subscriptionId: 'slack:T0TESTWS1' }, ctx),
    ),
  );
  const body = JSON.stringify({
    type: 'event_callback',
    event: { type: 'message', channel: 'C0GENERAL1', ts: root, text: `x ${CONTENT_MARKER}` },
  });
  results.push(
    await settle(
      connector.verifyPush({
        headers: signEvent(body, creds.signingSecret ?? SIGNING_SECRET),
        query: {},
        body: new TextEncoder().encode(body),
        secret: creds.signingSecret ?? SIGNING_SECRET,
      }),
    ),
  );
  return { results, subscribed };
}

describe('guards', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('every operation runs with the global fetch replaced by a stub that throws, at https://slack.com only (NFR5.29)', async () => {
    const global = vi.fn(() => {
      throw new Error('global fetch used');
    });
    vi.stubGlobal('fetch', global);
    const fake = world({ marker: CONTENT_MARKER });
    const { results } = await everyOperation(fake);
    expect(global).not.toHaveBeenCalled();
    expect(results.filter((r) => r.error).map((r) => r.error!.message)).toEqual([]);
    expect(new Set(fake.requests.map((r) => r.origin))).toEqual(new Set([SLACK]));
    for (const r of fake.requests) expect(r.url).toBe(`${SLACK}/api/${r.method}`);
  });

  it('the methods requested across every operation are exactly the allow-list; conversations.join is the only one that changes anything (NFR5.27, R-04)', async () => {
    const fake = world();
    await everyOperation(fake);
    const requested = new Set(fake.methods());
    expect([...requested].sort()).toEqual([...METHODS].sort());
    expect([...requested].filter((m) => !READ_ONLY.has(m))).toEqual(['conversations.join']);
  });

  it('ESLint refuses a global fetch and a @slack/web-api import in Slack connector code', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string) => {
      const [result] = await eslint.lintText(code, { filePath: `${SLACK_SRC}planted.ts` });
      return result!.messages.map((m) => m.ruleId);
    };
    expect(await lint("export const x = () => fetch('https://example.invalid');\n")).toContain(
      'no-restricted-globals',
    );
    expect(
      await lint("import { WebClient } from '@slack/web-api';\nexport const x = WebClient;\n"),
    ).toContain('no-restricted-imports');
    expect(await lint("import https from 'node:https';\nexport const x = https;\n")).toContain(
      'no-restricted-imports',
    );
    expect(await lint('export const x = 1;\n')).toEqual([]);
  });

  it('two connections with different tokens share nothing (NFR14.6)', async () => {
    const tokenB = `xoxb-other-${'b'.repeat(20)}`;
    const a = world();
    const b = world({ token: tokenB });
    b.teamId = 'T0OTHERWS1';
    const [ra, rb] = await Promise.all([
      everyOperation(a),
      everyOperation(b, credentials({ botToken: tokenB })),
    ]);
    for (const r of a.requests) expect(r.headers.authorization).toBe(`Bearer ${BOT_TOKEN}`);
    for (const r of b.requests) expect(r.headers.authorization).toBe(`Bearer ${tokenB}`);
    expect(ra.results[0]!.value).toEqual({ externalAccountId: 'T0TESTWS1' });
    expect(rb.results[0]!.value).toEqual({ externalAccountId: 'T0OTHERWS1' });
  });
});

/** NFR5.28, NFR6.9: no secret, content or Slack error text in any message or request. */
describe('leak tests', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => vi.useRealTimers());

  it("the token marker appears only in Authorization headers; the signing secret only in subscribe's return", async () => {
    const fake = world({ marker: CONTENT_MARKER });
    const { results, subscribed } = await everyOperation(fake);
    for (const r of fake.requests) {
      expect(r.headers.authorization).toContain(SECRET_MARKER);
      const rest = Object.fromEntries(
        Object.entries(r.headers).filter(([k]) => k !== 'authorization'),
      );
      expect(`${r.url} ${r.body} ${JSON.stringify(rest)}`).not.toContain(SECRET_MARKER);
      expect(`${r.url} ${r.body} ${JSON.stringify(r.headers)}`).not.toContain(SIGNING_SECRET);
    }
    for (const r of results) {
      expect(JSON.stringify(r.value ?? null)).not.toContain(SECRET_MARKER);
      expect(r.error?.message ?? '').not.toContain(SIGNING_SECRET);
      if (r !== subscribed) expect(JSON.stringify(r.value ?? null)).not.toContain(SIGNING_SECRET);
    }
    expect((subscribed.value as { secret: string }).secret).toBe(SIGNING_SECRET);
  });

  const failures: [string, string | RegExp, Scripted][] = [
    ['invalid_auth', /./, { error: 'invalid_auth' }],
    ['missing_scope', /./, { error: 'missing_scope', needed: 'channels:history' }],
    ['429', /./, { status: 429 }],
    ['500', /./, { status: 500 }],
    ['a network error', /./, { network: true }],
    ['channel_not_found', /^conversations\./, { error: 'channel_not_found' }],
    ['thread_not_found', 'conversations.replies', { error: 'thread_not_found' }],
    ['an unknown code', /./, { error: 'new_error_code' }],
  ];

  it.each(failures)(
    'every error path on %s throws messages without any marker',
    async (_, method, answer) => {
      const fake = world({ marker: CONTENT_MARKER });
      fake.fail(method, answer);
      const { results } = await everyOperation(fake);
      const errors = results.filter((r) => r.error).map((r) => r.error!.message);
      expect(errors.length).toBeGreaterThan(0);
      for (const message of errors)
        for (const marker of [CONTENT_MARKER, SECRET_MARKER, ERROR_BODY_MARKER, SIGNING_SECRET])
          expect(message).not.toContain(marker);
    },
  );

  it('a token or secret of the wrong shape is refused without repeating it, with no request', async () => {
    const fake = world();
    for (const bad of [
      { botToken: `xoxp-${SECRET_MARKER}` },
      { botToken: `xoxb-${SECRET_MARKER}${'x'.repeat(300)}` },
      { signingSecret: `${SECRET_MARKER}-not-hex` },
    ]) {
      const error = await connector
        .testConnection(credentials(bad), ctxOf(fake))
        .catch((e: unknown) => e as Error);
      expect((error as Error).message).not.toContain(SECRET_MARKER);
    }
    expect(fake.requests).toEqual([]);
  });
});
