/**
 * An in-memory fake Slack Web API (unit-test instructions, Mocking), answering through a
 * `ctx.fetch` function at `https://slack.com/api/<method>`. Shaped from Slack's published Web API
 * reference: every answer is `{ ok, ... }` with HTTP 200 (errors as `ok: false` and `error`),
 * granted scopes in the `x-oauth-scopes` header, paging through `response_metadata.next_cursor`,
 * HTTP 429 with `Retry-After` when rate-limited. Every workspace, channel, person, bot, message
 * and file is made up. It checks the bearer header and form encoding, records each request,
 * scripts errors, and can move a fake clock forward on each request. Never calls Slack.
 */
import { vi } from 'vitest';

export const SLACK = 'https://slack.com';
export const TEAM = 'T0TESTWS1';
export const ALL_SCOPES = [
  'channels:read',
  'groups:read',
  'channels:history',
  'groups:history',
  'users:read',
  'channels:join',
];
/** Planted in Slack's error answers: no thrown message may carry it (NFR6.9). */
export const ERROR_BODY_MARKER = 'U12-ERROR-BODY-MARKER';

export interface FakeUser {
  id: string;
  name: string;
  realName?: string;
  displayName?: string;
}
export interface FakeMessage {
  ts: string;
  user?: string;
  /** For bot messages: the app's name (`bot_profile.name`). */
  botName?: string;
  text: string;
  subtype?: string;
  /** For a reply: its thread's first message's ts. */
  threadTs?: string;
  editedTs?: string;
  files?: string[];
}
export interface FakeChannel {
  id: string;
  name: string;
  isPrivate?: boolean;
  isShared?: boolean;
  isArchived?: boolean;
  /** Whether the app is in the channel (it must be to read history). */
  member?: boolean;
  messages: FakeMessage[];
}
export interface Scripted {
  /** Slack's `error` code (with HTTP 200), unless `status` says otherwise. */
  error?: string;
  status?: number;
  retryAfter?: string;
  /** For missing_scope: the permission Slack names. */
  needed?: string;
  network?: boolean;
  times?: number;
  /** Let this many matching requests through first. */
  skip?: number;
}
export interface Recorded {
  httpMethod: string;
  url: string;
  origin: string;
  /** The Slack method: the path after /api/. */
  method: string;
  form: Record<string, string>;
  body: string;
  headers: Record<string, string>;
}

/** Slack's `ts` for a time: Unix seconds, a dot and six digits. */
export const tsOf = (ms: number, micro = 100) =>
  `${Math.floor(ms / 1000)}.${String(micro).padStart(6, '0')}`;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });

/** The permission each method needs, for a public (index 0) or private (index 1) channel. */
const NEEDS: Record<string, [string | null, string | null]> = {
  'auth.test': [null, null],
  'conversations.list': ['channels:read', 'groups:read'],
  'conversations.history': ['channels:history', 'groups:history'],
  'conversations.replies': ['channels:history', 'groups:history'],
  'conversations.join': ['channels:join', 'channels:join'],
  'users.info': ['users:read', 'users:read'],
  'chat.getPermalink': [null, null],
};

export class FakeSlack {
  token = '';
  teamId = TEAM;
  /** The scopes the token was granted; null leaves the x-oauth-scopes header out. */
  scopes: string[] | null = [...ALL_SCOPES];
  enterprise = false;
  revoked = false;
  users = new Map<string, FakeUser>();
  channels = new Map<string, FakeChannel>();
  /** The most messages one history or replies page holds (Slack: up to 999 asked). */
  pageLimit = 999;
  /** Characters appended to each next_cursor (long-cursor tests). */
  cursorPad = 0;
  requests: Recorded[] = [];
  /** Milliseconds the fake clock moves on each request (only with fake timers). */
  tickMs = 0;
  private scripted: { method: string | RegExp; answer: Scripted }[] = [];

  // ---------- seeding ----------
  user(u: FakeUser) {
    this.users.set(u.id, u);
    return this;
  }
  channel(c: FakeChannel) {
    this.channels.set(c.id, { member: true, ...c });
    return this;
  }
  post(channelId: string, m: FakeMessage) {
    this.channels.get(channelId)!.messages.push(m);
    return this;
  }
  /** Scripts an answer for a Slack method (or a pattern), `times` times (default all). */
  fail(method: string | RegExp, answer: Scripted) {
    this.scripted.push({ method, answer: { times: Infinity, ...answer } });
  }
  methods() {
    return this.requests.map((r) => r.method);
  }
  calls(method: string) {
    return this.requests.filter((r) => r.method === method);
  }

  // ---------- the fetch ----------
  readonly fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : (input as URL).toString());
    const httpMethod = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const method = url.pathname.replace(/^\/api\//, '');
    const form = Object.fromEntries(new URLSearchParams(body).entries());
    this.requests.push({
      httpMethod,
      url: url.toString(),
      origin: url.origin,
      method,
      form,
      body,
      headers,
    });
    if (this.tickMs && vi.isFakeTimers()) vi.setSystemTime(Date.now() + this.tickMs);
    if (init?.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    if (url.origin !== SLACK) throw new TypeError(`unexpected origin ${url.origin}`);

    const hit = this.scripted.find(
      (s) =>
        (s.answer.times ?? 0) > 0 &&
        (typeof s.method === 'string' ? s.method === method : s.method.test(method)),
    );
    if (hit && (hit.answer.skip ?? 0) > 0) hit.answer.skip = (hit.answer.skip ?? 1) - 1;
    else if (hit) {
      hit.answer.times = (hit.answer.times ?? 1) - 1;
      const a = hit.answer;
      if (a.network) throw new TypeError('fetch failed');
      const extra: Record<string, string> = a.retryAfter ? { 'retry-after': a.retryAfter } : {};
      if (a.status && a.status >= 500)
        return new Response(`Generated ${ERROR_BODY_MARKER}`, { status: a.status });
      return json(
        {
          ok: false,
          error: a.error ?? (a.status === 429 ? 'ratelimited' : 'internal_error'),
          detail: `Generated ${ERROR_BODY_MARKER}`,
          ...(a.needed ? { needed: a.needed, provided: 'channels:read' } : {}),
        },
        a.status ?? 200,
        extra,
      );
    }

    if (httpMethod !== 'POST') return json({ ok: false, error: 'invalid_request' }, 405);
    if (!(headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded'))
      return this.answer({ ok: false, error: 'invalid_form_data' });
    if ('token' in form) return this.answer({ ok: false, error: 'invalid_arguments' });
    const token = (headers.authorization ?? '').replace(/^Bearer /, '');
    if (!token) return this.answer({ ok: false, error: 'not_authed' });
    if (token !== this.token) return this.answer({ ok: false, error: 'invalid_auth' });
    if (this.revoked) return this.answer({ ok: false, error: 'token_revoked' });
    const needs = NEEDS[method];
    if (!needs) return this.answer({ ok: false, error: 'unknown_method' }, 404);
    return this.route(method, form, needs);
  }) as typeof fetch;

  private answer(body: Record<string, unknown>, status = 200) {
    return json(body, status, this.scopes ? { 'x-oauth-scopes': this.scopes.join(',') } : {});
  }

  private needs(needs: [string | null, string | null], channel?: FakeChannel) {
    const needed = needs[channel?.isPrivate ? 1 : 0];
    if (needed && !(this.scopes ?? []).includes(needed))
      return this.answer({
        ok: false,
        error: 'missing_scope',
        needed,
        provided: (this.scopes ?? []).join(','),
      });
    return null;
  }

  /** A channel the call may read, or Slack's refusal. */
  private readable(id: string | undefined): FakeChannel | Response {
    const c = this.channels.get(id ?? '');
    if (!c) return this.answer({ ok: false, error: 'channel_not_found' });
    if (!c.member) return this.answer({ ok: false, error: 'not_in_channel' });
    return c;
  }

  private nextCursor(offset: number) {
    return Buffer.from(`next:${offset}`).toString('base64') + '.'.repeat(this.cursorPad);
  }
  private offsetOf(cursor: string | undefined) {
    if (!cursor) return 0;
    const decoded = Buffer.from(cursor.replace(/\.+$/, ''), 'base64').toString();
    return Number(decoded.replace('next:', '')) || 0;
  }
  private page<T>(items: T[], form: Record<string, string>) {
    const limit = Math.min(Number(form.limit ?? 100) || 100, this.pageLimit);
    const offset = this.offsetOf(form.cursor);
    const slice = items.slice(offset, offset + limit);
    const more = offset + limit < items.length;
    return {
      slice,
      more,
      meta: { response_metadata: { next_cursor: more ? this.nextCursor(offset + limit) : '' } },
    };
  }

  private shape(c: FakeChannel, m: FakeMessage) {
    const replies = c.messages.filter((r) => r.threadTs === m.ts && r.ts !== m.ts);
    const out: Record<string, unknown> = {
      type: 'message',
      ts: m.ts,
      text: m.text,
      ...(m.user ? { user: m.user } : {}),
      ...(m.subtype ? { subtype: m.subtype } : {}),
      ...(m.botName
        ? { bot_id: 'B0BOT0001', username: m.botName, bot_profile: { name: m.botName } }
        : {}),
      ...(m.threadTs ? { thread_ts: m.threadTs } : {}),
      ...(m.editedTs ? { edited: { user: m.user ?? 'U0', ts: m.editedTs } } : {}),
      ...(m.files
        ? {
            files: m.files.map((name, i) => ({
              id: `F0FILE${i}`,
              name,
              url_private: `https://files.slack.com/files-pri/${i}`,
            })),
          }
        : {}),
      blocks: [{ type: 'rich_text', generated: true }],
    };
    if (replies.length > 0)
      Object.assign(out, {
        thread_ts: m.ts,
        reply_count: replies.length,
        latest_reply: replies
          .map((r) => r.ts)
          .sort()
          .at(-1),
        reply_users: [...new Set(replies.map((r) => r.user ?? 'B0BOT0001'))],
      });
    return out;
  }

  private route(
    method: string,
    form: Record<string, string>,
    needs: [string | null, string | null],
  ) {
    switch (method) {
      case 'auth.test':
        return this.answer({
          ok: true,
          url: 'https://generated-test.slack.com/',
          team: 'Generated Test Workspace',
          user: 'context-engine',
          team_id: this.teamId,
          user_id: 'U0BOTUSER1',
          bot_id: 'B0BOT0001',
          is_enterprise_install: this.enterprise,
        });
      case 'conversations.list': {
        const refused = this.needs(needs);
        if (refused) return refused;
        const types = (form.types ?? 'public_channel').split(',');
        const all = [...this.channels.values()].filter((c) => {
          if (c.id.startsWith('D')) return types.includes('im');
          if (form.exclude_archived === 'true' && c.isArchived) return false;
          if (c.isPrivate) return types.includes('private_channel') && c.member;
          return types.includes('public_channel');
        });
        const { slice, meta } = this.page(all, form);
        return this.answer({
          ok: true,
          channels: slice.map((c) => ({
            id: c.id,
            name: c.name,
            is_channel: !c.isPrivate,
            is_group: false,
            is_im: c.id.startsWith('D'),
            is_private: !!c.isPrivate,
            is_archived: !!c.isArchived,
            is_shared: !!c.isShared,
            is_ext_shared: !!c.isShared,
            is_member: !!c.member,
            num_members: 3,
            topic: { value: 'generated' },
          })),
          ...meta,
        });
      }
      case 'conversations.history': {
        const c = this.readable(form.channel);
        if (c instanceof Response) return c;
        const refused = this.needs(needs, c);
        if (refused) return refused;
        const oldest = Number(form.oldest ?? 0);
        const top = c.messages
          .filter((m) => !m.threadTs || m.threadTs === m.ts || m.subtype === 'thread_broadcast')
          .filter((m) => Number(m.ts) > oldest)
          .sort((a, b) => Number(b.ts) - Number(a.ts));
        const { slice, more, meta } = this.page(top, form);
        return this.answer({
          ok: true,
          messages: slice.map((m) => this.shape(c, m)),
          has_more: more,
          pin_count: 0,
          ...meta,
        });
      }
      case 'conversations.replies': {
        const c = this.readable(form.channel);
        if (c instanceof Response) return c;
        const refused = this.needs(needs, c);
        if (refused) return refused;
        const parent = c.messages.find((m) => m.ts === form.ts);
        if (!parent) return this.answer({ ok: false, error: 'thread_not_found' });
        const thread = [
          parent,
          ...c.messages
            .filter((m) => m.threadTs === parent.ts && m.ts !== parent.ts)
            .sort((a, b) => Number(a.ts) - Number(b.ts)),
        ];
        const { slice, more, meta } = this.page(thread, form);
        return this.answer({
          ok: true,
          messages: slice.map((m) => this.shape(c, m)),
          has_more: more,
          ...meta,
        });
      }
      case 'conversations.join': {
        const c = this.channels.get(form.channel ?? '');
        if (!c) return this.answer({ ok: false, error: 'channel_not_found' });
        if (c.isPrivate)
          return this.answer({ ok: false, error: 'method_not_supported_for_channel_type' });
        if (c.isArchived) return this.answer({ ok: false, error: 'is_archived' });
        const refused = this.needs(needs, c);
        if (refused) return refused;
        c.member = true;
        return this.answer({ ok: true, channel: { id: c.id, name: c.name, is_member: true } });
      }
      case 'users.info': {
        const refused = this.needs(needs);
        if (refused) return refused;
        const u = this.users.get(form.user ?? '');
        if (!u) return this.answer({ ok: false, error: 'user_not_found' });
        return this.answer({
          ok: true,
          user: {
            id: u.id,
            team_id: this.teamId,
            name: u.name,
            real_name: u.realName ?? '',
            tz: 'Europe/London',
            profile: {
              display_name: u.displayName ?? '',
              real_name: u.realName ?? '',
              email: `${u.name}@generated.example`,
            },
          },
        });
      }
      case 'chat.getPermalink': {
        const c = this.channels.get(form.channel ?? '');
        if (!c) return this.answer({ ok: false, error: 'channel_not_found' });
        if (!c.messages.some((m) => m.ts === form.message_ts))
          return this.answer({ ok: false, error: 'message_not_found' });
        return this.answer({
          ok: true,
          channel: c.id,
          permalink: `https://generated-test.slack.com/archives/${c.id}/p${(form.message_ts ?? '').replace('.', '')}`,
        });
      }
      default:
        return this.answer({ ok: false, error: 'unknown_method' }, 404);
    }
  }
}
