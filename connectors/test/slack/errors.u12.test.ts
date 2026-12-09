import { describe, expect, it } from 'vitest';
import { slackCall } from '../../src/slack/client.ts';
import { authTestSchema, historyPageSchema } from '../../src/slack/schemas.ts';
import { ERROR_BODY_MARKER, type FakeSlack, type Scripted } from './fake-slack.ts';
import { BOT_TOKEN, ctxOf, world } from './helpers.ts';

const REVOKED =
  'Slack refused the bot token: it was revoked, or the app was removed from the workspace';

async function callWith(answer: Scripted, fake: FakeSlack = world(), signal?: AbortSignal) {
  fake.fail('auth.test', answer);
  try {
    await slackCall(
      { ctx: ctxOf(fake, signal), token: BOT_TOKEN },
      'auth.test',
      {},
      authTestSchema,
    );
    return null;
  } catch (e) {
    return e as Error & { code: string; retryAfterSeconds?: number };
  }
}

/** Slack's answers to C4 codes (BR6.1, BR1.3, NFR6.9). */
describe('Slack errors', () => {
  it.each(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'])(
    '%s is auth-expired with the AC1.3.3 message',
    async (error) => {
      expect(await callWith({ error })).toMatchObject({ code: 'auth-expired', message: REVOKED });
    },
  );

  it('a revoked token on the real path is auth-expired too', async () => {
    const fake = world();
    fake.revoked = true;
    const e = await slackCall(
      { ctx: ctxOf(fake), token: BOT_TOKEN },
      'auth.test',
      {},
      authTestSchema,
    ).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'auth-expired', message: REVOKED });
  });

  it('missing_scope names the permission Slack says is needed, and only a permission-shaped value', async () => {
    expect(await callWith({ error: 'missing_scope', needed: 'channels:history' })).toMatchObject({
      code: 'auth-expired',
      message: 'the app is missing: channels:history',
    });
    expect(
      await callWith({ error: 'missing_scope', needed: `<b>${ERROR_BODY_MARKER}</b>` }),
    ).toMatchObject({
      code: 'auth-expired',
      message: 'the app is missing: a permission',
    });
  });

  it("HTTP 429 or ratelimited is rate-limited with Slack's Retry-After, else 60 seconds", async () => {
    expect(await callWith({ status: 429, retryAfter: '7' })).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 7,
    });
    expect(await callWith({ status: 429 })).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 60,
    });
    expect(await callWith({ error: 'ratelimited' })).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 60,
    });
    expect(await callWith({ error: 'ratelimited', retryAfter: '30' })).toMatchObject({
      retryAfterSeconds: 30,
    });
  });

  it.each([
    [{ status: 500 }],
    [{ status: 503 }],
    [{ error: 'fatal_error' }],
    [{ error: 'internal_error' }],
    [{ error: 'service_unavailable' }],
    [{ error: 'request_timeout' }],
    [{ network: true }],
  ] as [Scripted][])('%j is unavailable', async (answer) => {
    expect(await callWith(answer)).toMatchObject({ code: 'unavailable' });
  });

  it('an aborted call signal is timeout', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(
      await callWith({ error: 'never_reached', times: 0 }, world(), controller.signal),
    ).toMatchObject({
      code: 'timeout',
      message: 'the call to Slack ran past its time limit',
    });
  });

  it('an answer in an unexpected shape is unavailable naming the method only', async () => {
    const fake = world();
    fake.teamId = '';
    const e = await slackCall(
      { ctx: ctxOf(fake), token: BOT_TOKEN },
      'auth.test',
      {},
      authTestSchema,
    ).catch((x: unknown) => x);
    expect(e).toMatchObject({
      code: 'unavailable',
      message: 'Slack auth.test answered in an unexpected shape',
    });
    const bad = (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch;
    await expect(
      slackCall(
        { ctx: { fetch: bad, signal: new AbortController().signal }, token: BOT_TOKEN },
        'conversations.history',
        {},
        historyPageSchema,
      ),
    ).rejects.toMatchObject({
      code: 'unavailable',
      message: 'Slack conversations.history answered in an unexpected shape',
    });
  });

  it('any other code is unavailable naming it; an odd code is not repeated', async () => {
    expect(await callWith({ error: 'something_new' })).toMatchObject({
      code: 'unavailable',
      message: 'Slack auth.test answered something_new',
    });
    expect(await callWith({ error: `Bad ${ERROR_BODY_MARKER}` })).toMatchObject({
      message: 'Slack auth.test answered an unknown error',
    });
  });

  it("no message carries Slack's error body", async () => {
    for (const answer of [
      { status: 500 },
      { status: 429 },
      { error: 'invalid_auth' },
      { error: 'x_y' },
    ] as Scripted[]) {
      const e = await callWith(answer);
      expect(e!.message).not.toContain(ERROR_BODY_MARKER);
    }
  });
});
