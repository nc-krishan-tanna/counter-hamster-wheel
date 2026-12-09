import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BIG_LIMIT_BYTES,
  JSON_LIMIT_BYTES,
  METHODS,
  slackCall,
  type SlackMethod,
} from '../../src/slack/client.ts';
import { authTestSchema, historyPageSchema } from '../../src/slack/schemas.ts';
import { SLACK } from './fake-slack.ts';
import { BOT_TOKEN, ctxOf, world } from './helpers.ts';

const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error & { code: string },
  );

/** A fetch answering one fixed body, for byte-limit tests. */
const answering = (bytes: number) =>
  (async () =>
    new Response(`{"ok":true,"messages":[],"pad":"${'a'.repeat(bytes)}"}`, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;

/** The Slack Web API client (NFR5.29, BR6.2, security design Outbound calls). */
describe('Slack client', () => {
  it('sends POST https://slack.com/api/<method> with the bearer header and form-encoded values only', async () => {
    const fake = world();
    await slackCall(
      { ctx: ctxOf(fake), token: BOT_TOKEN },
      'conversations.history',
      {
        channel: 'C0GENERAL1',
        oldest: '1765000000.000000',
        limit: 999,
        cursor: 'bmV4dDo5OTk=',
      },
      historyPageSchema,
    );
    const [r] = fake.requests;
    expect(r).toMatchObject({
      httpMethod: 'POST',
      url: `${SLACK}/api/conversations.history`,
      origin: SLACK,
      method: 'conversations.history',
    });
    expect(r!.headers.authorization).toBe(`Bearer ${BOT_TOKEN}`);
    expect(r!.headers['content-type']).toMatch(/^application\/x-www-form-urlencoded/);
    expect(r!.form).toEqual({
      channel: 'C0GENERAL1',
      oldest: '1765000000.000000',
      limit: '999',
      cursor: 'bmV4dDo5OTk=',
    });
    expect(r!.body).not.toContain(BOT_TOKEN);
    expect(r!.url).not.toContain('?');
  });

  it('keeps an odd value inside its form field, never in the URL', async () => {
    const fake = world();
    await failure(
      slackCall(
        { ctx: ctxOf(fake), token: BOT_TOKEN },
        'conversations.history',
        {
          channel: 'C0GENERAL1&token=x#/../../evil',
          cursor: 'a=b&c',
        },
        historyPageSchema,
      ),
    );
    expect(fake.requests[0]!.url).toBe(`${SLACK}/api/conversations.history`);
    expect(fake.requests[0]!.form).toEqual({
      channel: 'C0GENERAL1&token=x#/../../evil',
      cursor: 'a=b&c',
    });
  });

  it('refuses a method outside the seven-name allow-list at run time, with no request', async () => {
    expect([...METHODS].sort()).toEqual([
      'auth.test',
      'chat.getPermalink',
      'conversations.history',
      'conversations.join',
      'conversations.list',
      'conversations.replies',
      'users.info',
    ]);
    const fake = world();
    for (const bad of ['chat.postMessage', 'files.info', '../oauth.v2.access', 'auth.test/../x'])
      expect(
        await failure(
          slackCall({ ctx: ctxOf(fake), token: BOT_TOKEN }, bad as SlackMethod, {}, z.object({})),
        ),
      ).toMatchObject({ code: 'unavailable' });
    expect(fake.requests).toEqual([]);
  });

  it('returns the parsed body and the response headers', async () => {
    const fake = world();
    const { body, headers } = await slackCall(
      { ctx: ctxOf(fake), token: BOT_TOKEN },
      'auth.test',
      {},
      authTestSchema,
    );
    expect(body).toEqual({ team_id: 'T0TESTWS1', is_enterprise_install: false });
    expect(headers.get('x-oauth-scopes')).toContain('channels:history');
  });

  it('stops reading past 4 MB for history and replies, and past 1 MB otherwise', async () => {
    const s = (bytes: number) => ({
      ctx: { fetch: answering(bytes), signal: new AbortController().signal },
      token: BOT_TOKEN,
    });
    expect(BIG_LIMIT_BYTES).toBe(4 * 1024 * 1024);
    expect(JSON_LIMIT_BYTES).toBe(1024 * 1024);
    await expect(
      slackCall(s(2 * 1024 * 1024), 'conversations.history', {}, historyPageSchema),
    ).resolves.toBeTruthy();
    await expect(
      slackCall(s(2 * 1024 * 1024), 'conversations.replies', {}, historyPageSchema),
    ).resolves.toBeTruthy();
    expect(
      await failure(slackCall(s(BIG_LIMIT_BYTES), 'conversations.history', {}, historyPageSchema)),
    ).toMatchObject({
      code: 'unavailable',
      message: 'Slack conversations.history answered with more than its byte limit',
    });
    expect(
      await failure(slackCall(s(JSON_LIMIT_BYTES), 'users.info', {}, z.object({}))),
    ).toMatchObject({
      code: 'unavailable',
    });
  });
});
