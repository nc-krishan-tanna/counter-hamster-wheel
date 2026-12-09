import { describe, expect, it } from 'vitest';
import { parseCredentials } from '../../src/slack/credentials.ts';
import {
  authTestSchema,
  historyPageSchema,
  listPageSchema,
  permalinkSchema,
  repliesPageSchema,
  userInfoSchema,
} from '../../src/slack/schemas.ts';
import { BOT_TOKEN, SECRET_MARKER, SIGNING_SECRET } from './helpers.ts';

const NOT_BOT = 'this is not a bot token (it starts with xoxb-)';
const BAD_SECRET =
  "the signing secret should be 32 letters and digits from the app's Basic Information page";

const refusal = (creds: Record<string, string>) => {
  try {
    parseCredentials(creds);
    return null;
  } catch (e) {
    return e as Error & { code: string };
  }
};

/** SlackCredentials (BR1.2, NFR5.32): shape checks that never repeat the value. */
describe('SlackCredentials', () => {
  it('accepts a bot token and a 32-hex signing secret in either case', () => {
    expect(parseCredentials({ botToken: BOT_TOKEN, signingSecret: SIGNING_SECRET })).toEqual({
      botToken: BOT_TOKEN,
      signingSecret: SIGNING_SECRET,
    });
    expect(
      parseCredentials({ botToken: 'xoxb-1', signingSecret: SIGNING_SECRET.toUpperCase() })
        .signingSecret,
    ).toBe(SIGNING_SECRET.toUpperCase());
  });

  it.each([
    ['missing', undefined],
    ['a user token', `xoxp-${SECRET_MARKER}`],
    ['an app token', `xapp-${SECRET_MARKER}`],
    ['empty', ''],
    ['over 300 characters', `xoxb-${SECRET_MARKER}${'a'.repeat(300)}`],
  ])('refuses a bot token that is %s as auth-expired, without the value', (_, botToken) => {
    const e = refusal({
      ...(botToken === undefined ? {} : { botToken }),
      signingSecret: SIGNING_SECRET,
    });
    expect(e).toMatchObject({ code: 'auth-expired', message: NOT_BOT });
    expect(e!.message).not.toContain(SECRET_MARKER);
  });

  it.each([
    ['missing', undefined],
    ['31 characters', 'a'.repeat(31)],
    ['33 characters', 'a'.repeat(33)],
    ['not hexadecimal', `${'g'.repeat(32)}`],
    ['carrying a marker', `${SECRET_MARKER}${'0'.repeat(15)}`],
  ])(
    'refuses a signing secret that is %s as auth-expired, without the value',
    (_, signingSecret) => {
      const e = refusal({
        botToken: BOT_TOKEN,
        ...(signingSecret === undefined ? {} : { signingSecret }),
      });
      expect(e).toMatchObject({ code: 'auth-expired', message: BAD_SECRET });
      expect(e!.message).not.toContain(SECRET_MARKER);
    },
  );
});

/** Answer schemas (NFR5.29): parse only what U12 reads; a missing required field fails. */
describe('answer schemas', () => {
  it('auth.test keeps the team id and the enterprise flag', () => {
    const parsed = authTestSchema.parse({
      ok: true,
      team_id: 'T0TESTWS1',
      user_id: 'U1',
      url: 'https://x.slack.com/',
      is_enterprise_install: false,
    });
    expect(parsed).toEqual({ team_id: 'T0TESTWS1', is_enterprise_install: false });
    expect(authTestSchema.safeParse({ ok: true }).success).toBe(false);
  });

  it('a conversations.list page keeps id, name, flags and the next cursor', () => {
    const parsed = listPageSchema.parse({
      ok: true,
      channels: [
        {
          id: 'C1',
          name: 'general',
          is_private: false,
          is_ext_shared: true,
          topic: { value: 'x' },
        },
      ],
      response_metadata: { next_cursor: 'abc', warnings: [] },
    });
    expect(parsed).toEqual({
      channels: [{ id: 'C1', name: 'general', is_private: false, is_ext_shared: true }],
      response_metadata: { next_cursor: 'abc' },
    });
    expect(listPageSchema.safeParse({ ok: true, channels: [{ name: 'x' }] }).success).toBe(false);
  });

  it('a history page and a replies page keep the message fields U12 reads', () => {
    const message = {
      type: 'message',
      ts: '1765274400.000100',
      user: 'U1',
      text: 'hi',
      thread_ts: '1765274400.000100',
      reply_count: 2,
      latest_reply: '1765274500.000100',
      edited: { user: 'U1', ts: '1765274450.000100' },
      files: [{ id: 'F1', name: 'a.pdf', url_private: 'https://files.slack.com/x' }],
      blocks: [{ type: 'rich_text' }],
    };
    const history = historyPageSchema.parse({ ok: true, messages: [message], has_more: false });
    expect(history.messages[0]).toEqual({
      ts: '1765274400.000100',
      user: 'U1',
      text: 'hi',
      thread_ts: '1765274400.000100',
      reply_count: 2,
      latest_reply: '1765274500.000100',
      edited: { ts: '1765274450.000100' },
      files: [{ name: 'a.pdf' }],
    });
    expect(repliesPageSchema.parse({ ok: true, messages: [message] }).messages).toHaveLength(1);
    expect(historyPageSchema.safeParse({ ok: true, messages: [{ text: 'no ts' }] }).success).toBe(
      false,
    );
    expect(repliesPageSchema.safeParse({ ok: true }).success).toBe(false);
  });

  it('a user and a permalink answer keep only names and the link', () => {
    expect(
      userInfoSchema.parse({
        ok: true,
        user: { id: 'U1', name: 'a', real_name: 'A', profile: { display_name: 'a.g', email: 'x' } },
      }),
    ).toEqual({ user: { id: 'U1', name: 'a', real_name: 'A', profile: { display_name: 'a.g' } } });
    expect(userInfoSchema.safeParse({ ok: true, user: {} }).success).toBe(false);
    expect(permalinkSchema.parse({ ok: true, channel: 'C1', permalink: 'https://x/p1' })).toEqual({
      permalink: 'https://x/p1',
    });
    expect(permalinkSchema.safeParse({ ok: true }).success).toBe(false);
  });
});
