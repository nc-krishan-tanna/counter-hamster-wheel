/**
 * An in-memory fake Google (unit-test instructions, Mocking): the token endpoint, Drive, Sheets,
 * Meet and the Directory, answering through a `ctx.fetch` function. Shaped from Google's published
 * API references; every domain, person, file and line of text is made up. It records each request,
 * scripts errors, and can move a fake clock forward on each request. Never calls Google.
 */
import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import { decodeProtectedHeader, importSPKI, jwtVerify } from 'jose';

export const DOMAIN = 'example-one.test';
export const OUTSIDE_DOMAIN = 'other.example';
export const MIME = {
  folder: 'application/vnd.google-apps.folder',
  shortcut: 'application/vnd.google-apps.shortcut',
  doc: 'application/vnd.google-apps.document',
  sheet: 'application/vnd.google-apps.spreadsheet',
  slides: 'application/vnd.google-apps.presentation',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;
export const ORIGINS = [
  'https://oauth2.googleapis.com',
  'https://www.googleapis.com',
  'https://sheets.googleapis.com',
  'https://meet.googleapis.com',
  'https://admin.googleapis.com',
];
/** Planted in Google's error bodies: no thrown message may carry it (NFR6.4). */
export const ERROR_BODY_MARKER = 'U10-ERROR-BODY-MARKER';

export interface FakeUser {
  email: string;
  name: string;
  suspended?: boolean;
  superAdmin?: boolean;
  /** Meet answers 403 for this person (no licence). */
  noMeet?: boolean;
}
export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  owner: string;
  parents?: string[];
  driveId?: string;
  sharedWith?: string[];
  trashed?: boolean;
  modifiedTime?: string;
  lastModifyingUser?: string;
  /** Export text (Docs, Slides) or stored text (text files). */
  text?: string;
  bytes?: Uint8Array;
  /** A generated stream of this many bytes for `alt=media`, produced lazily. */
  streamSize?: number;
  /** The size Drive reports, when it differs from the bytes. */
  size?: number;
  sheets?: { title: string; values: string[][] }[];
  exportTooLarge?: boolean;
  webViewLink?: string;
}
export interface FakeDrive {
  id: string;
  name: string;
  members: { email: string; role: string }[];
}
export interface FakeGroup {
  email: string;
  name: string;
  /** People or nested groups. */
  members: string[];
}
export interface FakeMeeting {
  id: string;
  organiser: string;
  endTime: string;
  transcripts: { id: string; state: string; documentId?: string }[];
}
export interface Scripted {
  status?: number;
  reason?: string;
  retryAfter?: string;
  /** OAuth error code for the token endpoint. */
  error?: string;
  description?: string;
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
  subject: string | null;
  body: string;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const googleError = (status: number, reason: string, headers: Record<string, string> = {}) =>
  json(
    {
      error: {
        code: status,
        message: `Generated detail ${ERROR_BODY_MARKER}`,
        errors: [{ reason, message: ERROR_BODY_MARKER }],
      },
    },
    status,
    headers,
  );
const page = <T>(items: T[], url: URL, sizeParam = 'pageSize', fallback = 100) => {
  const start = Number(url.searchParams.get('pageToken') ?? 0);
  const size = Number(url.searchParams.get(sizeParam) ?? fallback);
  const slice = items.slice(start, start + size);
  const next = start + size < items.length ? String(start + size) : undefined;
  return { slice, next };
};

export class FakeGoogle {
  readonly customerId = 'C0generated1';
  users = new Map<string, FakeUser>();
  files = new Map<string, FakeFile>();
  drives = new Map<string, FakeDrive>();
  groups = new Map<string, FakeGroup>();
  meetings: FakeMeeting[] = [];
  requests: Recorded[] = [];
  /** Decoded token assertions, in order. */
  assertions: { header: Record<string, unknown>; payload: Record<string, unknown> }[] = [];
  channels: {
    id: string;
    resourceId: string;
    token: string;
    address: string;
    expiration: number;
    subject: string;
    driveId?: string;
    active: boolean;
  }[] = [];
  deletedKeys = new Set<string>();
  delegationRefused = false;
  /** Milliseconds the fake clock moves on each request (only with fake timers). */
  tickMs = 0;
  /** Extra fake-clock milliseconds for requests whose `METHOD /path` matches (only with fake timers). */
  slowed: { match: RegExp; ms: number }[] = [];
  /** The longest channel Google grants (one week for changes). */
  watchMaxMs = 604_800_000;
  /** Bytes a media stream has handed out so far. */
  streamed = 0;
  private scripted: { match: string | RegExp; answer: Scripted }[] = [];
  private tokens = new Map<string, string>();
  private log: { seq: number; fileId: string; removed: boolean; driveId?: string }[] = [];
  private nextSeq = 1;
  private seen = new Map<string, Set<string>>();
  private publicKey: Promise<CryptoKey>;
  private counter = 0;

  constructor(publicKeyPem: string) {
    this.publicKey = importSPKI(publicKeyPem, 'RS256');
  }

  // ---------- seeding ----------
  user(u: FakeUser) {
    this.users.set(u.email, u);
    return this;
  }
  drive(d: FakeDrive) {
    this.drives.set(d.id, d);
    return this;
  }
  group(g: FakeGroup) {
    this.groups.set(g.email, g);
    return this;
  }
  meeting(m: FakeMeeting) {
    this.meetings.push(m);
    return this;
  }
  /** A new or changed file: appended to the change log. */
  file(f: FakeFile) {
    this.files.set(f.id, { modifiedTime: '2026-12-01T09:00:00.000Z', ...f });
    this.change(f.id, false);
    return this;
  }
  update(id: string, patch: Partial<FakeFile>) {
    const f = this.files.get(id)!;
    this.files.set(id, { ...f, ...patch });
    this.change(id, false);
  }
  remove(id: string) {
    this.change(id, true);
    this.files.delete(id);
  }
  /** Scripts an answer for requests whose `METHOD /path` matches, `times` times (default all). */
  fail(match: string | RegExp, answer: Scripted) {
    this.scripted.push({ match, answer: { times: Infinity, ...answer } });
  }
  /** People a token was minted for. */
  subjects() {
    return this.assertions.map((a) => a.payload.sub as string);
  }

  private change(fileId: string, removed: boolean) {
    const f = this.files.get(fileId);
    const viewers = new Set<string>(f ? this.viewers(f) : []);
    this.seen.set(fileId, new Set([...(this.seen.get(fileId) ?? []), ...viewers]));
    this.log.push({
      seq: this.nextSeq++,
      fileId,
      removed,
      ...(f?.driveId ? { driveId: f.driveId } : {}),
    });
  }
  /** The owner, those it is shared with, and (as in Drive) whoever can see a folder above it. */
  private viewers(f: FakeFile, depth = 0): string[] {
    const drive = f.driveId ? this.drives.get(f.driveId) : undefined;
    const inherited =
      depth > 60
        ? []
        : (f.parents ?? []).flatMap((p) => {
            const parent = this.files.get(p);
            return parent ? this.viewers(parent, depth + 1) : [];
          });
    return [
      f.owner,
      ...(f.sharedWith ?? []),
      ...(drive?.members.map((m) => m.email) ?? []),
      ...inherited,
    ];
  }
  private canSee(subject: string, f: FakeFile) {
    return this.viewers(f).includes(subject);
  }
  private inDirectory(email: string) {
    return email.endsWith(`@${DOMAIN}`) && this.users.has(email);
  }
  private fileJson(f: FakeFile) {
    const bytes = f.bytes?.byteLength ?? f.streamSize;
    return {
      kind: 'drive#file',
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents,
      driveId: f.driveId,
      trashed: f.trashed ?? false,
      modifiedTime: f.modifiedTime,
      webViewLink: f.webViewLink ?? `https://drive.example.invalid/file/${f.id}/view`,
      lastModifyingUser: f.lastModifyingUser
        ? { kind: 'drive#user', displayName: f.lastModifyingUser }
        : undefined,
      owners: [{ kind: 'drive#user', emailAddress: f.owner, displayName: f.owner }],
      size: f.size !== undefined ? String(f.size) : bytes !== undefined ? String(bytes) : undefined,
      capabilities: { canEdit: true, canComment: true },
    };
  }

  // ---------- the fetch ----------
  readonly fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : (input as URL).toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : '';
    const auth = new Headers(init?.headers).get('authorization');
    const subject = auth ? (this.tokens.get(auth.replace(/^Bearer /, '')) ?? null) : null;
    this.requests.push({
      method,
      url: url.toString(),
      origin: url.origin,
      path: url.pathname,
      subject,
      body,
    });
    if (this.tickMs && vi.isFakeTimers()) vi.setSystemTime(Date.now() + this.tickMs);
    for (const s of this.slowed)
      if (vi.isFakeTimers() && s.match.test(`${method} ${url.pathname}`))
        vi.setSystemTime(Date.now() + s.ms);
    if (init?.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');

    const key = `${method} ${url.pathname}`;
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
      if (a.error)
        return json(
          { error: a.error, error_description: `${a.description ?? ''} ${ERROR_BODY_MARKER}` },
          a.status ?? 400,
        );
      return googleError(
        a.status ?? 500,
        a.reason ?? 'backendError',
        a.retryAfter ? { 'retry-after': a.retryAfter } : {},
      );
    }

    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token')
      return this.token(body);
    if (!ORIGINS.includes(url.origin)) throw new TypeError(`unexpected origin ${url.origin}`);
    if (!subject) return googleError(401, 'authError');
    return this.route(method, url, subject, body);
  }) as typeof fetch;

  private async token(body: string): Promise<Response> {
    const form = new URLSearchParams(body);
    if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer')
      return json({ error: 'unsupported_grant_type' }, 400);
    const assertion = form.get('assertion') ?? '';
    let payload: Record<string, unknown>;
    let header: Record<string, unknown>;
    try {
      header = decodeProtectedHeader(assertion) as Record<string, unknown>;
      payload = (
        await jwtVerify(assertion, await this.publicKey, {
          audience: 'https://oauth2.googleapis.com/token',
        })
      ).payload as Record<string, unknown>;
    } catch {
      return json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400);
    }
    this.assertions.push({ header, payload });
    if (this.deletedKeys.has(String(header.kid)))
      return json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400);
    if (this.delegationRefused)
      return json(
        {
          error: 'unauthorized_client',
          error_description: `Client is unauthorized for these scopes ${ERROR_BODY_MARKER}`,
        },
        401,
      );
    const sub = String(payload.sub);
    if (!this.inDirectory(sub) || this.users.get(sub)?.suspended)
      return json({ error: 'invalid_grant', error_description: 'Invalid email or User ID' }, 400);
    const accessToken = `fake-access-${++this.counter}`;
    this.tokens.set(accessToken, sub);
    return json({ access_token: accessToken, expires_in: 3599, token_type: 'Bearer' });
  }

  private route(method: string, url: URL, subject: string, body: string): Response {
    const p = url.pathname;
    const q = url.searchParams;
    let m: RegExpMatchArray | null;

    // ---- Drive ----
    if (p === '/drive/v3/files' && method === 'GET') {
      let list = [...this.files.values()];
      if (q.get('corpora') === 'drive') {
        const drive = this.drives.get(q.get('driveId') ?? '');
        if (!drive || !drive.members.some((x) => x.email === subject))
          return googleError(404, 'notFound');
        list = list.filter((f) => f.driveId === drive.id);
      } else list = list.filter((f) => !f.driveId && this.canSee(subject, f));
      const filter = q.get('q') ?? '';
      if (filter.includes(`mimeType = '${MIME.folder}'`))
        list = list.filter((f) => f.mimeType === MIME.folder);
      if (filter.includes('trashed = false')) list = list.filter((f) => !f.trashed);
      const { slice, next } = page(list, url);
      return json({
        kind: 'drive#fileList',
        files: slice.map((f) => this.fileJson(f)),
        nextPageToken: next,
      });
    }
    if ((m = p.match(/^\/drive\/v3\/files\/([^/]+)\/export$/))) {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f || !this.canSee(subject, f)) return googleError(404, 'notFound');
      if (f.exportTooLarge) return googleError(403, 'exportSizeLimitExceeded');
      return new Response(f.text ?? '', { headers: { 'content-type': 'text/plain' } });
    }
    if ((m = p.match(/^\/drive\/v3\/files\/([^/]+)\/permissions$/))) {
      const drive = this.drives.get(decodeURIComponent(m[1]!));
      if (!drive || q.get('useDomainAdminAccess') !== 'true') return googleError(404, 'notFound');
      return json({
        permissions: drive.members.map((x, i) => ({
          kind: 'drive#permission',
          id: `perm-${i}`,
          type: 'user',
          role: x.role,
          emailAddress: x.email,
        })),
      });
    }
    if ((m = p.match(/^\/drive\/v3\/files\/([^/]+)$/))) {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f || !this.canSee(subject, f)) return googleError(404, 'notFound');
      if (q.get('alt') === 'media') return this.media(f);
      return json(this.fileJson(f));
    }
    if (p === '/drive/v3/changes/startPageToken')
      return json({ kind: 'drive#startPageToken', startPageToken: String(this.nextSeq) });
    if (p === '/drive/v3/changes' && method === 'GET') {
      const from = Number(q.get('pageToken'));
      const driveId = q.get('driveId');
      if (driveId && !this.drives.get(driveId)?.members.some((x) => x.email === subject))
        return googleError(404, 'notFound');
      const entries = this.log.filter(
        (e) =>
          e.seq >= from &&
          (driveId ? e.driveId === driveId : !e.driveId && this.seen.get(e.fileId)?.has(subject)),
      );
      const size = Number(q.get('pageSize') ?? 100);
      const slice = entries.slice(0, size);
      const more = entries[size];
      return json({
        kind: 'drive#changeList',
        changes: slice.map((e) => {
          const f = this.files.get(e.fileId);
          return {
            kind: 'drive#change',
            changeType: 'file',
            fileId: e.fileId,
            removed: e.removed || !f,
            time: '2026-12-01T09:00:00.000Z',
            ...(!e.removed && f ? { file: this.fileJson(f) } : {}),
          };
        }),
        ...(more
          ? { nextPageToken: String(more.seq) }
          : { newStartPageToken: String(this.nextSeq) }),
      });
    }
    if (p === '/drive/v3/changes/watch' && method === 'POST') {
      const b = JSON.parse(body) as {
        id: string;
        token: string;
        address: string;
        expiration: number;
      };
      const expiration = Math.min(Number(b.expiration), Date.now() + this.watchMaxMs);
      const resourceId = randomBytes(20).toString('base64url').slice(0, 27);
      this.channels.push({
        id: b.id,
        resourceId,
        token: b.token,
        address: b.address,
        expiration,
        subject,
        ...(q.get('driveId') ? { driveId: q.get('driveId')! } : {}),
        active: true,
      });
      return json({
        kind: 'api#channel',
        id: b.id,
        resourceId,
        resourceUri: 'https://www.googleapis.com/drive/v3/changes',
        expiration: String(expiration),
      });
    }
    if (p === '/drive/v3/channels/stop' && method === 'POST') {
      const b = JSON.parse(body) as { id: string; resourceId: string };
      const ch = this.channels.find(
        (c) => c.id === b.id && c.resourceId === b.resourceId && c.active,
      );
      if (!ch) return googleError(404, 'notFound');
      ch.active = false;
      return new Response(null, { status: 204 });
    }
    if (p === '/drive/v3/drives') {
      if (q.get('useDomainAdminAccess') !== 'true') return googleError(403, 'forbidden');
      const { slice, next } = page([...this.drives.values()], url);
      return json({
        kind: 'drive#driveList',
        drives: slice.map((d) => ({ kind: 'drive#drive', id: d.id, name: d.name })),
        nextPageToken: next,
      });
    }

    // ---- Sheets ----
    if ((m = p.match(/^\/v4\/spreadsheets\/([^/]+)\/values:batchGet$/))) {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f || !this.canSee(subject, f)) return googleError(404, 'notFound');
      const ranges = q.getAll('ranges');
      return json({
        spreadsheetId: f.id,
        valueRanges: ranges.map((r) => {
          const title = r.replace(/^'(.*)'$/, '$1').replace(/''/g, "'");
          const tab = f.sheets?.find((s) => s.title === title);
          return {
            range: `${r}!A1:Z9`,
            majorDimension: 'ROWS',
            ...(tab?.values.length ? { values: tab.values } : {}),
          };
        }),
      });
    }
    if ((m = p.match(/^\/v4\/spreadsheets\/([^/]+)$/))) {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f || !this.canSee(subject, f)) return googleError(404, 'notFound');
      return json({
        spreadsheetId: f.id,
        properties: { title: f.name },
        sheets: (f.sheets ?? []).map((s, i) => ({
          properties: { sheetId: i, title: s.title, index: i },
        })),
      });
    }

    // ---- Meet ----
    if (p === '/v2/conferenceRecords') {
      if (this.users.get(subject)?.noMeet) return googleError(403, 'forbidden');
      const filter = q.get('filter') ?? '';
      const since = filter.match(/end_time>="([^"]+)"/)?.[1];
      const list = this.meetings.filter(
        (x) => x.organiser === subject && (!since || x.endTime >= since),
      );
      const { slice, next } = page(list, url);
      return json({
        conferenceRecords: slice.map((x) => ({
          name: `conferenceRecords/${x.id}`,
          startTime: x.endTime,
          endTime: x.endTime,
          space: 'spaces/generated',
        })),
        nextPageToken: next,
      });
    }
    if ((m = p.match(/^\/v2\/conferenceRecords\/([^/]+)\/transcripts$/))) {
      const rec = this.meetings.find((x) => x.id === decodeURIComponent(m![1]!));
      if (!rec || rec.organiser !== subject) return googleError(404, 'notFound');
      return json({
        transcripts: rec.transcripts.map((t) => ({
          name: `conferenceRecords/${rec.id}/transcripts/${t.id}`,
          state: t.state,
          startTime: rec.endTime,
          ...(t.documentId
            ? {
                docsDestination: {
                  document: t.documentId,
                  exportUri: `https://docs.example.invalid/${t.documentId}`,
                },
              }
            : {}),
        })),
      });
    }

    // ---- Directory (the Admin email only) ----
    if (p.startsWith('/admin/directory/v1/')) {
      if (!this.users.get(subject)?.superAdmin) return googleError(403, 'forbidden');
      const rest = p.slice('/admin/directory/v1/'.length);
      if (rest === 'customers/my_customer')
        return json({
          kind: 'admin#directory#customer',
          id: this.customerId,
          customerDomain: DOMAIN,
        });
      if (rest === 'users') {
        let list = [...this.users.values()].filter((u) => this.inDirectory(u.email));
        if ((q.get('query') ?? '').includes('isSuspended=false'))
          list = list.filter((u) => !u.suspended);
        const { slice, next } = page(list, url, 'maxResults');
        return json({
          users: slice.map((u) => ({
            kind: 'admin#directory#user',
            primaryEmail: u.email,
            name: { fullName: u.name, givenName: u.name },
            suspended: !!u.suspended,
            isAdmin: !!u.superAdmin,
          })),
          nextPageToken: next,
        });
      }
      if ((m = rest.match(/^users\/([^/]+)$/))) {
        const u = this.users.get(decodeURIComponent(m[1]!));
        if (!u || !this.inDirectory(u.email)) return googleError(404, 'notFound');
        return json({
          primaryEmail: u.email,
          name: { fullName: u.name },
          suspended: !!u.suspended,
          isAdmin: !!u.superAdmin,
        });
      }
      if (rest === 'groups') {
        const { slice, next } = page([...this.groups.values()], url, 'maxResults');
        return json({
          groups: slice.map((g) => ({
            kind: 'admin#directory#group',
            email: g.email,
            name: g.name,
          })),
          nextPageToken: next,
        });
      }
      if ((m = rest.match(/^groups\/([^/]+)\/members$/))) {
        const g = this.groups.get(decodeURIComponent(m[1]!));
        if (!g) return googleError(404, 'notFound');
        const derived = q.get('includeDerivedMembership') === 'true';
        const flat = (group: FakeGroup, seen: Set<string>): string[] =>
          group.members.flatMap((e) => {
            const nested = this.groups.get(e);
            if (!nested) return [e];
            if (!derived || seen.has(e)) return [];
            seen.add(e);
            return flat(nested, seen);
          });
        const { slice, next } = page([...new Set(flat(g, new Set()))], url, 'maxResults');
        return json({
          members: slice.map((e) => ({
            kind: 'admin#directory#member',
            email: e,
            role: 'MEMBER',
            type: 'USER',
            status: 'ACTIVE',
          })),
          nextPageToken: next,
        });
      }
    }
    return googleError(404, 'notFound');
  }

  private media(f: FakeFile): Response {
    if (f.streamSize === undefined)
      return new Response(f.bytes ?? new TextEncoder().encode(f.text ?? ''));
    const total = f.streamSize;
    const chunk = 1024 * 1024;
    this.streamed = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (this.streamed >= total) return controller.close();
        const n = Math.min(chunk, total - this.streamed);
        this.streamed += n;
        controller.enqueue(new Uint8Array(n).fill(0x61));
      },
    });
    return new Response(stream);
  }
}
