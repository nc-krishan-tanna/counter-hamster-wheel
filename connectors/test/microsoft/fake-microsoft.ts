/**
 * An in-memory fake Microsoft (unit-test instructions, Mocking): the identity platform's token
 * endpoint, Microsoft Graph v1.0 and a file download host, answering through a `ctx.fetch`
 * function. Shaped from Microsoft's published Graph and identity platform references; every
 * tenant, person, site, file, message and transcript is made up. It issues unsigned test tokens
 * carrying a scripted `tid` and `roles`, records each request, scripts errors, pages through
 * `@odata.nextLink` and `@odata.deltaLink`, and can move a fake clock forward on each request.
 * Never calls Microsoft.
 */
import { vi } from 'vitest';

export const TENANT = '0f0e0d0c-1111-4222-8333-444455556666';
export const CLIENT = 'a1b2c3d4-0000-4000-8000-000000000001';
export const LOGIN = 'https://login.microsoftonline.com';
export const GRAPH = 'https://graph.microsoft.com';
export const DOWNLOAD = 'https://download.fixture.example';
export const ORIGINS = [LOGIN, GRAPH, DOWNLOAD];
/** Planted in Microsoft's error bodies: no thrown message may carry it (NFR6.6). */
export const ERROR_BODY_MARKER = 'U11-ERROR-BODY-MARKER';

export const ALL_ROLES = [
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
];

export const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  text: 'text/plain',
  markdown: 'text/markdown',
  octet: 'application/octet-stream',
  png: 'image/png',
} as const;

export interface FakeUser {
  id: string;
  displayName: string;
  mail: string;
  enabled?: boolean;
  /** The person's OneDrive. */
  driveId?: string;
  /** Transcripts answer 403 for this organiser (no Teams licence). */
  noTeams?: boolean;
}
export interface FakeGroup {
  id: string;
  displayName: string;
  /** User or group ids (nested groups). */
  members: string[];
}
export interface FakeSite {
  id: string;
  displayName: string;
  drives: string[];
}
export interface FakeDrive {
  id: string;
  name: string;
  driveType: 'documentLibrary' | 'business';
}
export interface FakeItem {
  id: string;
  driveId: string;
  name: string;
  parentId?: string;
  kind?: 'file' | 'folder' | 'package';
  mimeType?: string;
  bytes?: Uint8Array;
  /** A generated stream of this many bytes, produced lazily. */
  streamSize?: number;
  /** The size Graph reports, when it differs from the bytes. */
  size?: number;
  lastModifiedBy?: string;
  lastModifiedDateTime?: string;
}
export interface FakeTeam {
  id: string;
  displayName: string;
  channels: { id: string; displayName: string }[];
}
export interface FakeMessage {
  id: string;
  createdDateTime: string;
  lastModifiedDateTime?: string;
  deletedDateTime?: string;
  author?: string;
  subject?: string;
  html?: string;
  text?: string;
  messageType?: 'message' | 'systemEventMessage';
  attachments?: { contentType: string; name?: string }[];
}
export interface FakeChannelThread {
  teamId: string;
  channelId: string;
  root: FakeMessage;
  replies: FakeMessage[];
}
export interface FakeChat {
  id: string;
  chatType: 'group' | 'oneOnOne' | 'meeting';
  topic?: string;
  members: string[];
  /** Users whose chat list shows this chat. */
  memberIds: string[];
  messages: FakeMessage[];
}
export interface FakeMeeting {
  id: string;
  organiserId: string;
  subject?: string;
  startDateTime: string;
  transcripts: { id: string; createdDateTime: string; vtt: string }[];
}
export interface Scripted {
  status?: number;
  /** Graph's `error.code`. */
  code?: string;
  retryAfter?: string;
  /** For the token endpoint: the AADSTS number. */
  errorNo?: number;
  error?: string;
  network?: boolean;
  times?: number;
  /** Let this many matching requests through first. */
  skip?: number;
}
export interface Recorded {
  method: string;
  url: string;
  origin: string;
  path: string;
  body: string;
  headers: Record<string, string>;
}

const ISSUED = new Map<string, string[]>();
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
export const graphError = (status: number, code: string, headers: Record<string, string> = {}) =>
  json(
    { error: { code, message: `Generated detail ${ERROR_BODY_MARKER}`, innerError: {} } },
    status,
    headers,
  );
const notFound = () => graphError(404, 'itemNotFound');

/** Graph's required permission for a path, for the live consent check. */
function permissionFor(path: string): string | null {
  if (/getAllTranscripts|\/transcripts/.test(path)) return 'OnlineMeetingTranscript.Read.All';
  if (/\/onlineMeetings\//.test(path)) return 'OnlineMeetings.Read.All';
  if (/\/channels\/[^/]+\/messages/.test(path)) return 'ChannelMessage.Read.All';
  if (/\/chats/.test(path)) return 'Chat.Read.All';
  if (/\/channels/.test(path)) return 'Channel.ReadBasic.All';
  if (/^\/v1\.0\/teams/.test(path)) return 'Team.ReadBasic.All';
  if (/transitiveMembers/.test(path)) return 'GroupMember.Read.All';
  if (/^\/v1\.0\/(sites|drives|users\/[^/]+\/drive)/.test(path)) return 'Files.Read.All';
  if (/^\/v1\.0\/(users|groups)/.test(path)) return 'User.Read.All';
  return null;
}

export class FakeMicrosoft {
  tenantId = TENANT;
  clientId = CLIENT;
  /** The secret the app registration holds; tests set it from randomBytes. */
  secret = '';
  /** The permissions consent currently grants. */
  roles = [...ALL_ROLES];
  /** The `tid` the next tokens carry (defaults to the tenant). */
  tokenTenant: string | null = null;
  /** Tokens are issued without a `roles` claim. */
  noRolesClaim = false;
  /** Token lifetime, seconds. */
  expiresIn = 3599;
  users = new Map<string, FakeUser>();
  groups = new Map<string, FakeGroup>();
  sites = new Map<string, FakeSite>();
  drives = new Map<string, FakeDrive>();
  items = new Map<string, FakeItem>();
  teams = new Map<string, FakeTeam>();
  threads: FakeChannelThread[] = [];
  chats = new Map<string, FakeChat>();
  meetings: FakeMeeting[] = [];
  subscriptions = new Map<
    string,
    { resource: string; notificationUrl: string; clientState: string; expirationDateTime: string }
  >();
  requests: Recorded[] = [];
  /** Resources (path fragments) refused with 403 even with every permission. */
  refused: string[] = [];
  /** Resources (path fragments) answering 404. */
  missing: string[] = [];
  /** The tenant does not allow apps to read transcripts. */
  transcriptsDisabled = false;
  /** Transcript content in WebVTT needs speaker attribution, which is off. */
  speakerAttributionOff = false;
  /** Characters appended to each delta token (long-token tests). */
  deltaTokenPad = 0;
  /** The origin next-page links point at (another host in link tests). */
  linkOrigin = GRAPH;
  /** The longest subscription Graph grants, minutes. */
  maxSubscriptionMinutes = 42_300;
  /** Milliseconds the fake clock moves on each request (only with fake timers). */
  tickMs = 0;
  /** Extra fake-clock milliseconds for requests whose `METHOD /path` matches. */
  slowed: { match: RegExp; ms: number }[] = [];
  /** Bytes a download stream has handed out so far. */
  streamed = 0;
  private scripted: { match: string | RegExp; answer: Scripted }[] = [];
  /** Shared by every fake in a test file, as a token cached from an earlier world stays valid. */
  private issued = ISSUED;
  private log = new Map<string, { seq: number; itemId: string }[]>();
  private nextSeq = 1;
  private counter = 0;

  // ---------- seeding ----------
  user(u: FakeUser) {
    this.users.set(u.id, { enabled: true, ...u });
    return this;
  }
  group(g: FakeGroup) {
    this.groups.set(g.id, g);
    return this;
  }
  site(s: FakeSite) {
    this.sites.set(s.id, s);
    return this;
  }
  drive(d: FakeDrive) {
    this.drives.set(d.id, d);
    this.items.set(`root-${d.id}`, {
      id: `root-${d.id}`,
      driveId: d.id,
      name: 'root',
      kind: 'folder',
    });
    return this;
  }
  /** A new or changed item: appended to its drive's change log. */
  item(i: FakeItem) {
    this.items.set(i.id, {
      kind: 'file',
      parentId: `root-${i.driveId}`,
      lastModifiedDateTime: '2026-12-01T09:00:00.000Z',
      ...i,
    });
    this.change(i.driveId, i.id);
    return this;
  }
  update(id: string, patch: Partial<FakeItem>) {
    const i = this.items.get(id)!;
    this.items.set(id, { ...i, ...patch });
    this.change(i.driveId, id);
  }
  remove(id: string) {
    const i = this.items.get(id)!;
    this.items.delete(id);
    this.change(i.driveId, id);
  }
  team(t: FakeTeam) {
    this.teams.set(t.id, t);
    return this;
  }
  thread(t: FakeChannelThread) {
    this.threads.push(t);
    return this;
  }
  chat(c: FakeChat) {
    this.chats.set(c.id, c);
    return this;
  }
  meeting(m: FakeMeeting) {
    this.meetings.push(m);
    return this;
  }
  /** Scripts an answer for requests whose `METHOD /path` matches, `times` times (default all). */
  fail(match: string | RegExp, answer: Scripted) {
    this.scripted.push({ match, answer: { times: Infinity, ...answer } });
  }
  tokenRequests() {
    return this.requests.filter((r) => r.origin === LOGIN);
  }
  graphRequests() {
    return this.requests.filter((r) => r.origin === GRAPH);
  }

  private change(driveId: string, itemId: string) {
    const log = this.log.get(driveId) ?? [];
    log.push({ seq: this.nextSeq++, itemId });
    this.log.set(driveId, log);
  }

  // ---------- the fetch ----------
  readonly fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : (input as URL).toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    this.requests.push({
      method,
      url: url.toString(),
      origin: url.origin,
      path: decodeURIComponent(url.pathname),
      body,
      headers,
    });
    if (this.tickMs && vi.isFakeTimers()) vi.setSystemTime(Date.now() + this.tickMs);
    for (const s of this.slowed)
      if (vi.isFakeTimers() && s.match.test(`${method} ${url.pathname}`))
        vi.setSystemTime(Date.now() + s.ms);
    if (init?.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');

    const key = `${method} ${decodeURIComponent(url.pathname)}`;
    const hit = this.scripted.find(
      (s) =>
        (s.answer.times ?? 0) > 0 &&
        (typeof s.match === 'string' ? key.includes(s.match) : s.match.test(key)),
    );
    if (hit && (hit.answer.skip ?? 0) > 0) hit.answer.skip = (hit.answer.skip ?? 1) - 1;
    else if (hit) {
      hit.answer.times = (hit.answer.times ?? 1) - 1;
      const a = hit.answer;
      if (a.network) throw new TypeError('fetch failed');
      if (a.errorNo !== undefined)
        return json(
          {
            error: a.error ?? 'invalid_client',
            error_description: `AADSTS${a.errorNo}: Generated ${ERROR_BODY_MARKER}`,
            error_codes: [a.errorNo],
          },
          a.status ?? 400,
        );
      return graphError(
        a.status ?? 500,
        a.code ?? 'generalException',
        a.retryAfter ? { 'retry-after': a.retryAfter } : {},
      );
    }

    if (url.origin === LOGIN) return this.token(url, body);
    if (url.origin === DOWNLOAD) return this.download(url);
    if (url.origin !== GRAPH) throw new TypeError(`unexpected origin ${url.origin}`);
    const token = (headers.authorization ?? '').replace(/^Bearer /, '');
    if (!this.issued.has(token)) return graphError(401, 'InvalidAuthenticationToken');
    const path = decodeURIComponent(url.pathname);
    const needed = permissionFor(path);
    if (needed && !this.roles.includes(needed))
      return graphError(403, 'Authorization_RequestDenied');
    if (this.refused.some((r) => path.includes(r))) return graphError(403, 'Forbidden');
    if (this.missing.some((r) => path.includes(r))) return notFound();
    return this.route(method, url, path, body, headers);
  }) as typeof fetch;

  private token(url: URL, body: string): Response {
    const form = new URLSearchParams(body);
    const tenant = url.pathname.split('/')[1];
    if (url.pathname !== `/${tenant}/oauth2/v2.0/token`) return json({ error: 'not_found' }, 404);
    const aad = (status: number, error: string, errorNo: number) =>
      json(
        {
          error,
          error_description: `AADSTS${errorNo}: Generated ${ERROR_BODY_MARKER}`,
          error_codes: [errorNo],
        },
        status,
      );
    if (tenant !== this.tenantId) return aad(400, 'invalid_request', 90002);
    if (form.get('client_id') !== this.clientId) return aad(400, 'unauthorized_client', 700016);
    if (form.get('client_secret') !== this.secret) return aad(401, 'invalid_client', 7000215);
    if (form.get('grant_type') !== 'client_credentials') return aad(400, 'invalid_grant', 9002313);
    this.counter += 1;
    const payload = {
      aud: 'https://graph.microsoft.com',
      tid: this.tokenTenant ?? this.tenantId,
      appid: this.clientId,
      n: this.counter,
      ...(this.noRolesClaim ? {} : { roles: [...this.roles] }),
    };
    const accessToken = `${b64({ typ: 'JWT', alg: 'none' })}.${b64(payload)}.unsigned`;
    this.issued.set(accessToken, [...this.roles]);
    return json({
      token_type: 'Bearer',
      expires_in: this.expiresIn,
      ext_expires_in: this.expiresIn,
      access_token: accessToken,
    });
  }

  private download(url: URL): Response {
    const [, driveId, itemId] = url.pathname.split('/');
    const item = this.items.get(itemId ?? '');
    if (!item || item.driveId !== driveId) return new Response('', { status: 404 });
    if (item.bytes) return new Response(Buffer.from(item.bytes), { status: 200 });
    const total = item.streamSize ?? 0;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (sent >= total) return controller.close();
        const n = Math.min(1024 * 1024, total - sent);
        sent += n;
        this.streamed += n;
        controller.enqueue(new Uint8Array(n).fill(97));
      },
    });
    return new Response(stream, { status: 200 });
  }

  private link(path: string, params: Record<string, string>) {
    const url = new URL(`/v1.0${path}`, this.linkOrigin);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  }

  /** One page of a list, by `$skiptoken` offset and `$top`. */
  private page<T>(items: T[], url: URL, path: string, fallback = 100) {
    const start = Number(url.searchParams.get('$skiptoken') ?? 0);
    const size = Number(url.searchParams.get('$top') ?? fallback);
    const value = items.slice(start, start + size);
    const params = Object.fromEntries(url.searchParams.entries());
    const next =
      start + size < items.length
        ? this.link(path, { ...params, $skiptoken: String(start + size) })
        : undefined;
    return json({ value, ...(next ? { '@odata.nextLink': next } : {}) });
  }

  private itemJson(i: FakeItem, deleted = false) {
    const user = i.lastModifiedBy ? { user: { displayName: i.lastModifiedBy } } : undefined;
    const size = i.size ?? i.bytes?.byteLength ?? i.streamSize ?? 0;
    return {
      id: i.id,
      name: i.name,
      ...(i.id.startsWith('root-') ? { root: {} } : {}),
      parentReference: { driveId: i.driveId, ...(i.parentId ? { id: i.parentId } : {}) },
      ...(deleted
        ? { deleted: { state: 'deleted' } }
        : i.kind === 'folder'
          ? { folder: { childCount: 0 } }
          : i.kind === 'package'
            ? { package: { type: 'oneNote' } }
            : { file: i.mimeType ? { mimeType: i.mimeType } : {} }),
      size,
      webUrl: `https://contoso-test.sharepoint.example/${i.driveId}/${i.id}`,
      lastModifiedDateTime: i.lastModifiedDateTime ?? '2026-12-01T09:00:00.000Z',
      ...(user ? { lastModifiedBy: user } : {}),
      createdDateTime: '2026-11-01T09:00:00.000Z',
    };
  }

  private messageJson(m: FakeMessage, replyToId?: string) {
    return {
      id: m.id,
      replyToId: replyToId ?? null,
      messageType: m.messageType ?? 'message',
      createdDateTime: m.createdDateTime,
      lastModifiedDateTime: m.lastModifiedDateTime ?? m.createdDateTime,
      deletedDateTime: m.deletedDateTime ?? null,
      subject: m.subject ?? null,
      body:
        m.html !== undefined
          ? { contentType: 'html', content: m.html }
          : { contentType: 'text', content: m.text ?? '' },
      from: m.author
        ? { user: { id: `u-${m.author}`, displayName: m.author }, application: null }
        : null,
      attachments: (m.attachments ?? []).map((a, n) => ({ id: String(n), ...a })),
      mentions: [],
      webUrl: `https://teams.example/l/message/${m.id}`,
      importance: 'normal',
    };
  }

  private delta(url: URL, driveId: string, path: string): Response {
    const log = this.log.get(driveId) ?? [];
    const token = url.searchParams.get('token');
    const skip = url.searchParams.get('$skiptoken');
    const top = Number(url.searchParams.get('$top') ?? 200);
    let since = 0;
    let offset = 0;
    if (skip) {
      const [s, o] = skip.split('.');
      since = Number(s);
      offset = Number(o);
    } else if (token) since = Number(token.split('~')[0]);
    if (!Number.isFinite(since) || Number.isNaN(offset)) return graphError(410, 'resyncRequired');
    const changed: { id: string; deleted: boolean }[] = [];
    if (since === 0) {
      for (const i of this.items.values())
        if (i.driveId === driveId) changed.push({ id: i.id, deleted: false });
    } else {
      const latest = new Map<string, number>();
      for (const e of log) if (e.seq > since) latest.set(e.itemId, e.seq);
      for (const id of [...latest.keys()].sort((a, b) => latest.get(a)! - latest.get(b)!))
        changed.push({ id, deleted: !this.items.has(id) });
    }
    const slice = changed.slice(offset, offset + top);
    const value = slice.map(({ id, deleted }) =>
      deleted
        ? { id, deleted: { state: 'deleted' }, parentReference: { driveId } }
        : this.itemJson(this.items.get(id)!),
    );
    const end = Math.max(0, ...log.map((e) => e.seq));
    const more = offset + top < changed.length;
    return json({
      value,
      ...(more
        ? { '@odata.nextLink': this.link(path, { $skiptoken: `${since}.${offset + top}` }) }
        : {
            '@odata.deltaLink': this.link(path, {
              token: `${end}${this.deltaTokenPad ? `~${'x'.repeat(this.deltaTokenPad)}` : ''}`,
            }),
          }),
    });
  }

  private members(groupId: string, seen = new Set<string>()): string[] {
    if (seen.has(groupId)) return [];
    seen.add(groupId);
    const g = this.groups.get(groupId);
    if (!g) return [];
    return g.members.flatMap((m) => (this.groups.has(m) ? [m, ...this.members(m, seen)] : [m]));
  }

  // ---------- Graph ----------
  private route(
    method: string,
    url: URL,
    path: string,
    body: string,
    headers: Record<string, string>,
  ): Response {
    const p = path.replace(/^\/v1\.0/, '');
    let m: RegExpMatchArray | null;

    if (method === 'GET' && p === '/users')
      return this.page(
        [...this.users.values()]
          .filter((u) => u.enabled)
          .map((u) => ({
            id: u.id,
            displayName: u.displayName,
            mail: u.mail,
            accountEnabled: u.enabled,
          })),
        url,
        p,
      );
    if ((m = p.match(/^\/users\/([^/]+)$/))) {
      const u = this.users.get(m[1]!);
      return u ? json({ id: u.id, displayName: u.displayName, mail: u.mail }) : notFound();
    }
    if ((m = p.match(/^\/users\/([^/]+)\/drive$/))) {
      const u = this.users.get(m[1]!);
      const d = u?.driveId ? this.drives.get(u.driveId) : undefined;
      return d ? json({ id: d.id, name: d.name, driveType: d.driveType }) : notFound();
    }
    if ((m = p.match(/^\/users\/([^/]+)\/chats$/))) {
      const userId = m[1]!;
      const filter = url.searchParams.get('$filter') ?? '';
      const chats = [...this.chats.values()].filter(
        (c) =>
          c.memberIds.includes(userId) &&
          (!filter.includes("chatType eq 'group'") || c.chatType === 'group'),
      );
      return this.page(
        chats.map((c) => ({
          id: c.id,
          topic: c.topic ?? null,
          chatType: c.chatType,
          members: c.members.map((displayName) => ({ displayName })),
        })),
        url,
        p,
      );
    }
    if (method === 'GET' && p === '/groups')
      return this.page(
        [...this.groups.values()].map((g) => ({ id: g.id, displayName: g.displayName })),
        url,
        p,
      );
    if ((m = p.match(/^\/groups\/([^/]+)\/transitiveMembers$/))) {
      if (!this.groups.has(m[1]!)) return notFound();
      return this.page(
        this.members(m[1]!).map((id) =>
          this.groups.has(id)
            ? { '@odata.type': '#microsoft.graph.group', id }
            : {
                '@odata.type': '#microsoft.graph.user',
                id,
                accountEnabled: this.users.get(id)?.enabled ?? false,
              },
        ),
        url,
        p,
      );
    }
    if (method === 'GET' && p === '/sites')
      return this.page(
        [...this.sites.values()].map((s) => ({ id: s.id, displayName: s.displayName })),
        url,
        p,
      );
    if ((m = p.match(/^\/sites\/([^/]+)\/drives$/))) {
      const s = this.sites.get(m[1]!);
      if (!s) return notFound();
      return this.page(
        s.drives.map((id) => {
          const d = this.drives.get(id)!;
          return { id: d.id, name: d.name, driveType: d.driveType };
        }),
        url,
        p,
      );
    }
    if ((m = p.match(/^\/drives\/([^/]+)\/root\/delta$/))) {
      if (!this.drives.has(m[1]!)) return notFound();
      return this.delta(url, m[1]!, p);
    }
    if ((m = p.match(/^\/drives\/([^/]+)\/(?:root|items\/([^/]+))\/children$/))) {
      const parent = m[2] ?? `root-${m[1]!}`;
      if (!this.drives.has(m[1]!) || !this.items.has(parent)) return notFound();
      return this.page(
        [...this.items.values()].filter((i) => i.parentId === parent).map((i) => this.itemJson(i)),
        url,
        p,
      );
    }
    if ((m = p.match(/^\/drives\/([^/]+)\/items\/([^/]+)$/))) {
      const i = this.items.get(m[2]!);
      if (!i || i.driveId !== m[1]) return notFound();
      return json({
        ...this.itemJson(i),
        ...(i.kind === 'file'
          ? { '@microsoft.graph.downloadUrl': `${DOWNLOAD}/${i.driveId}/${i.id}?sig=generated` }
          : {}),
      });
    }
    if (method === 'GET' && p === '/teams')
      return this.page(
        [...this.teams.values()].map((t) => ({ id: t.id, displayName: t.displayName })),
        url,
        p,
      );
    if ((m = p.match(/^\/teams\/([^/]+)$/))) {
      const t = this.teams.get(m[1]!);
      return t ? json({ id: t.id, displayName: t.displayName }) : notFound();
    }
    if ((m = p.match(/^\/teams\/([^/]+)\/channels$/))) {
      const t = this.teams.get(m[1]!);
      if (!t) return notFound();
      return this.page(
        t.channels.map((c) => ({ id: c.id, displayName: c.displayName })),
        url,
        p,
      );
    }
    if ((m = p.match(/^\/teams\/([^/]+)\/channels\/([^/]+)$/))) {
      const c = this.teams.get(m[1]!)?.channels.find((x) => x.id === m![2]);
      return c ? json({ id: c.id, displayName: c.displayName }) : notFound();
    }
    if ((m = p.match(/^\/teams\/([^/]+)\/channels\/([^/]+)\/messages$/))) {
      const [, teamId, channelId] = m;
      if (!this.teams.get(teamId!)?.channels.some((c) => c.id === channelId)) return notFound();
      const chainTime = (t: FakeChannelThread) =>
        Math.max(
          ...[t.root, ...t.replies].map((x) =>
            Date.parse(x.deletedDateTime ?? x.lastModifiedDateTime ?? x.createdDateTime),
          ),
        );
      const threads = this.threads
        .filter((t) => t.teamId === teamId && t.channelId === channelId)
        .sort((a, b) => chainTime(b) - chainTime(a));
      const expand = url.searchParams.get('$expand') === 'replies';
      return this.page(
        threads.map((t) => ({
          ...this.messageJson(t.root),
          ...(expand ? { replies: t.replies.map((r) => this.messageJson(r, t.root.id)) } : {}),
        })),
        url,
        p,
        20,
      );
    }
    if ((m = p.match(/^\/teams\/([^/]+)\/channels\/([^/]+)\/messages\/([^/]+)(\/replies)?$/))) {
      const t = this.threads.find(
        (x) => x.teamId === m![1] && x.channelId === m![2] && x.root.id === m![3],
      );
      if (!t) return notFound();
      if (!m[4]) return json(this.messageJson(t.root));
      return this.page(
        t.replies.map((r) => this.messageJson(r, t.root.id)),
        url,
        p,
        20,
      );
    }
    if ((m = p.match(/^\/chats\/([^/]+)$/))) {
      const c = this.chats.get(m[1]!);
      if (!c) return notFound();
      return json({
        id: c.id,
        topic: c.topic ?? null,
        chatType: c.chatType,
        webUrl: `https://teams.example/l/chat/${c.id}`,
        members: c.members.map((displayName) => ({ displayName })),
      });
    }
    if ((m = p.match(/^\/chats\/([^/]+)\/messages$/))) {
      const c = this.chats.get(m[1]!);
      if (!c) return notFound();
      const after = (url.searchParams.get('$filter') ?? '').match(/lastModifiedDateTime gt (\S+)/);
      const changed = (x: FakeMessage) => Date.parse(x.lastModifiedDateTime ?? x.createdDateTime);
      const messages = c.messages
        .filter((x) => !after || changed(x) > Date.parse(after[1]!))
        .sort((a, b) => changed(b) - changed(a));
      return this.page(
        messages.map((x) => this.messageJson(x)),
        url,
        p,
        20,
      );
    }
    if (
      (m = p.match(
        /^\/users\/([^/]+)\/onlineMeetings\/getAllTranscripts\(meetingOrganizerUserId='([^']+)',startDateTime=([^)]+)\)$/,
      ))
    ) {
      const organiser = this.users.get(m[1]!);
      if (!organiser || m[1] !== m[2]) return notFound();
      if (this.transcriptsDisabled) return graphError(403, 'GraphAccessToTranscriptsDisabled');
      if (organiser.noTeams) return graphError(403, 'Forbidden');
      const since = Date.parse(m[3]!);
      const list = this.meetings
        .filter((x) => x.organiserId === organiser.id)
        .flatMap((x) =>
          x.transcripts
            .filter((t) => Date.parse(t.createdDateTime) >= since)
            .map((t) => ({
              id: t.id,
              meetingId: x.id,
              createdDateTime: t.createdDateTime,
              meetingOrganizer: { user: { id: organiser.id } },
            })),
        );
      return this.page(list, url, p);
    }
    if ((m = p.match(/^\/users\/([^/]+)\/onlineMeetings\/([^/]+)$/))) {
      const meeting = this.meetings.find((x) => x.organiserId === m![1] && x.id === m![2]);
      if (!meeting) return notFound();
      return json({
        id: meeting.id,
        subject: meeting.subject ?? null,
        startDateTime: meeting.startDateTime,
        joinWebUrl: `https://teams.example/l/meetup-join/${meeting.id}`,
      });
    }
    if (
      (m = p.match(/^\/users\/([^/]+)\/onlineMeetings\/([^/]+)\/transcripts\/([^/]+)(\/content)?$/))
    ) {
      const meeting = this.meetings.find((x) => x.organiserId === m![1] && x.id === m![2]);
      const t = meeting?.transcripts.find((x) => x.id === m![3]);
      if (!t) return notFound();
      if (!m[4]) return json({ id: t.id, createdDateTime: t.createdDateTime });
      const accept = headers.accept ?? '';
      if (accept.includes('transcript+text'))
        return new Response(
          t.vtt
            .split('\n')
            .filter((l) => l.startsWith('<v '))
            .map((l) => l.replace(/^<v ([^>]+)>(.*?)(<\/v>)?$/, '$1: $2'))
            .join('\n'),
          { status: 200, headers: { 'content-type': 'text/plain' } },
        );
      if (this.speakerAttributionOff) return graphError(403, 'SpeakerAttributionNotAllowed');
      return new Response(t.vtt, { status: 200, headers: { 'content-type': 'text/vtt' } });
    }
    if (method === 'POST' && p === '/subscriptions') {
      const asked = JSON.parse(body) as {
        resource: string;
        notificationUrl: string;
        clientState: string;
        expirationDateTime: string;
        changeType: string;
      };
      const driveId = asked.resource.match(/^\/drives\/([^/]+)\/root$/)?.[1];
      if (!driveId || !this.drives.has(driveId) || asked.changeType !== 'updated')
        return graphError(400, 'InvalidRequest');
      const id = `0000${String(++this.counter).padStart(4, '0')}-aaaa-4bbb-8ccc-000000000000`;
      const expirationDateTime = this.cap(asked.expirationDateTime);
      this.subscriptions.set(id, { ...asked, expirationDateTime });
      return json({ id, resource: asked.resource, expirationDateTime }, 201);
    }
    if ((m = p.match(/^\/subscriptions\/([^/]+)$/))) {
      const sub = this.subscriptions.get(m[1]!);
      if (!sub) return graphError(404, 'ResourceNotFound');
      if (method === 'DELETE') {
        this.subscriptions.delete(m[1]!);
        return new Response(null, { status: 204 });
      }
      if (method === 'PATCH') {
        const asked = JSON.parse(body) as { expirationDateTime: string };
        sub.expirationDateTime = this.cap(asked.expirationDateTime);
        return json({
          id: m[1],
          resource: sub.resource,
          expirationDateTime: sub.expirationDateTime,
        });
      }
    }
    return graphError(404, 'UnknownRoute');
  }

  private cap(asked: string) {
    const max = Date.now() + this.maxSubscriptionMinutes * 60_000;
    return new Date(Math.min(Date.parse(asked), max)).toISOString();
  }
}
