/**
 * `test-fixture` (functional spec, Scope): an in-memory connector that proves the contract end to
 * end, registered only when the install's test flag is set. Each credential `token` has its own
 * scripted source: documents, an append-only change log (the cursor is an offset into it), errors,
 * hangs and push verification. Tests script it through `testFixture`; with no script a token gets
 * two generated documents, and a token starting `expired-` passes its test but then fails every
 * listing with `auth-expired` (the end-to-end check). Generated text only, never real content.
 */
import {
  CONTRACT_VERSION,
  ConnectorError,
  type Change,
  type Connector,
  type ConnectorErrorCode,
  type FetchedDocument,
  type Manifest,
  type ScopeOption,
} from '../contract.ts';
import { readExport } from '../chatgpt/export/read-export.ts';

export const TEST_FIXTURE_KIND = 'test-fixture';

/** A document the source holds, or what fetching it does instead. */
export type ScriptedDocument =
  | FetchedDocument
  | { error: ConnectorErrorCode | 'thrown' }
  | { hang: true }
  /** Anything else is returned as is, to test the contract check (BR1.2). */
  | { invalid: unknown };

export interface FixtureScript {
  /** U13: null for an export-only account. */
  externalAccountId?: string | null;
  scopes?: ScopeOption[];
  testError?: ConnectorErrorCode;
  listError?: { code: ConnectorErrorCode; retryAfterSeconds?: number; message?: string };
  /** `ignore-signal` never settles, even when the call's signal fires. */
  hangList?: 'ignore-signal';
  subscribeError?: ConnectorErrorCode;
  /** U10 BR5.7: `not-supported` makes the worker subscribe afresh. */
  renewError?: ConnectorErrorCode;
  unsubscribeError?: ConnectorErrorCode;
  /** Push calls carrying `x-test-signature: <secret>` are valid. */
  pushSecret?: string;
  /** How many changes `listen` reports at the start of a stretch. */
  listenChanges?: number;
}

interface Source {
  script: FixtureScript;
  documents: Map<string, ScriptedDocument>;
  log: Change[];
  subscriptions: { subscriptionId: string; callbackUrl: string; active: boolean }[];
  calls: string[];
  listening: number;
}

const sources = new Map<string, Source>();
let counter = 0;
/** U12: the kind's scripted `pushSetup` (absent unless a test sets it). */
let pushSetup: Manifest['pushSetup'];
/** U13: the kind's scripted `exportImport` (absent unless a test sets it). */
let exportImport: Manifest['exportImport'];

const generated = (token: string, n: number): FetchedDocument => ({
  externalId: `doc-${n}`,
  kind: 'document',
  title: `Generated document ${n}`,
  url: `https://source.example/${n}`,
  author: 'Generated author',
  sourceTimestamp: '2026-11-30T10:00:00.000Z',
  text: `Generated text ${n} for ${token.slice(0, 12)}.\n\nA second generated paragraph.`,
});

function source(token: string): Source {
  let s = sources.get(token);
  if (!s) {
    s = { script: {}, documents: new Map(), log: [], subscriptions: [], calls: [], listening: 0 };
    for (const n of [1, 2]) {
      const doc = generated(token, n);
      s.documents.set(doc.externalId, doc);
      s.log.push({ type: 'upsert', externalId: doc.externalId, scopeId: 'folder-1' });
    }
    sources.set(token, s);
  }
  return s;
}

/** Test controls for the scripted sources. */
export const testFixture = {
  /** Replaces the token's source: these documents, listed once each in `scopeId` order. */
  script(
    token: string,
    script: FixtureScript = {},
    documents: { scopeId?: string; doc: ScriptedDocument; externalId?: string }[] = [],
  ) {
    const s: Source = {
      script,
      documents: new Map(),
      log: [],
      subscriptions: [],
      calls: [],
      listening: 0,
    };
    for (const d of documents) {
      const externalId =
        d.externalId ?? ('externalId' in d.doc ? (d.doc as FetchedDocument).externalId : '');
      s.documents.set(externalId, d.doc);
      s.log.push({ type: 'upsert', externalId, scopeId: d.scopeId ?? 'folder-1' });
    }
    sources.set(token, s);
  },
  /** Changes the script (errors, hangs) without touching documents or the change log. */
  setScript(token: string, script: FixtureScript) {
    source(token).script = script;
  },
  /** A new or edited document: appended to the change log. */
  put(token: string, doc: ScriptedDocument & { externalId?: string }, scopeId = 'folder-1') {
    const s = source(token);
    const externalId = (doc as FetchedDocument).externalId;
    s.documents.set(externalId, doc);
    s.log.push({ type: 'upsert', externalId, scopeId });
  },
  /** U12: a document the source holds but its change log does not show (only a push brings it). */
  setDocument(token: string, doc: FetchedDocument) {
    source(token).documents.set(doc.externalId, doc);
  },
  /** U12: the kind's `pushSetup`; `reset` clears it. */
  setPushSetup(value: Manifest['pushSetup']) {
    pushSetup = value;
  },
  remove(token: string, externalId: string, scopeId = 'folder-1') {
    const s = source(token);
    s.documents.delete(externalId);
    s.log.push({ type: 'delete', externalId, scopeId });
  },
  calls: (token: string) => [...source(token).calls],
  subscriptions: (token: string) => [...source(token).subscriptions],
  listening: (token: string) => source(token).listening,
  /** U13: the kind's `exportImport` (a small `maxBytes` makes the size limit testable). */
  setExportImport(value: Manifest['exportImport']) {
    exportImport = value;
  },
  reset() {
    sources.clear();
    pushSetup = undefined;
    exportImport = undefined;
  },
};

const tokenOf = (credentials: Record<string, string>) => {
  const token = credentials.token;
  if (!token) throw new ConnectorError('auth-expired', 'no token');
  return token;
};

/** Never settles, whatever the signal does: a connector that ignores its deadline. */
const never = () => new Promise<never>(() => undefined);

/** Settles only when the call's signal fires. */
const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) return reject(new ConnectorError('timeout'));
    signal.addEventListener('abort', () => reject(new ConnectorError('timeout')), { once: true });
  });

export function createTestFixtureConnector(): Connector {
  return {
    manifest: {
      kindId: TEST_FIXTURE_KIND,
      displayName: 'Test fixture',
      contractVersion: CONTRACT_VERSION,
      scopeKinds: ['folder', 'channel'],
      credentialFields: [{ name: 'token', label: 'Test token', secret: true }],
      pushMode: 'webhook',
      get pushSetup() {
        return pushSetup;
      },
      get exportImport() {
        return exportImport;
      },
    },
    // U13: the ChatGPT export reader, so U8's export path is tested on this kind too.
    readExport: (input) => readExport(input),

    async describeScopes(credentials) {
      const s = source(tokenOf(credentials));
      s.calls.push('describeScopes');
      return (
        s.script.scopes ?? [
          { scopeId: 'folder-1', kind: 'folder', label: 'Generated folder one' },
          { scopeId: 'folder-2', kind: 'folder', label: 'Generated folder two' },
          { scopeId: 'channel-1', kind: 'channel', label: 'Generated channel' },
        ]
      );
    },

    async testConnection(credentials) {
      const token = tokenOf(credentials);
      const s = source(token);
      s.calls.push('testConnection');
      if (s.script.testError) throw new ConnectorError(s.script.testError, 'test refused');
      const account = s.script.externalAccountId;
      return { externalAccountId: account === undefined ? `account-${token}` : account };
    },

    async listChanges({ credentials, scopes, cursor, pageSize }, ctx) {
      const token = tokenOf(credentials);
      const s = source(token);
      s.calls.push(`listChanges:${cursor ?? 'start'}`);
      if (token.startsWith('expired-')) throw new ConnectorError('auth-expired', 'token expired');
      if (s.script.hangList) return never();
      if (s.script.listError)
        throw new ConnectorError(
          s.script.listError.code,
          s.script.listError.message,
          s.script.listError.retryAfterSeconds,
        );
      ctx.signal.throwIfAborted();
      const chosen = new Set(scopes.map((x) => x.scopeId));
      // shortcut: the fixture filters by scope itself, as a real provider would on its side.
      const start = cursor ? Number(cursor) : 0;
      const end = Math.min(start + pageSize, s.log.length);
      const changes = s.log
        .slice(start, end)
        .filter((c) => c.scopeId === undefined || chosen.has(c.scopeId));
      return { changes, nextCursor: String(end), hasMore: end < s.log.length };
    },

    async fetchDocument({ credentials, externalId }, ctx) {
      const s = source(tokenOf(credentials));
      s.calls.push(`fetchDocument:${externalId}`);
      const doc = s.documents.get(externalId);
      if (!doc) throw new ConnectorError('not-supported', 'no such document');
      if ('hang' in doc) return untilAborted(ctx.signal);
      if ('error' in doc) {
        if (doc.error === 'thrown') throw new TypeError('connector bug');
        throw new ConnectorError(doc.error);
      }
      if ('invalid' in doc) return doc.invalid as FetchedDocument;
      return doc;
    },

    async subscribe({ credentials, callbackUrl }) {
      const s = source(tokenOf(credentials));
      s.calls.push('subscribe');
      if (s.script.subscribeError) throw new ConnectorError(s.script.subscribeError);
      counter += 1;
      const subscriptionId = `sub-${counter}`;
      s.subscriptions.push({ subscriptionId, callbackUrl, active: true });
      return {
        subscriptionId,
        expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        secret: s.script.pushSecret ?? `generated-push-secret-${counter}`,
      };
    },

    async renew({ credentials, subscriptionId }) {
      const s = source(tokenOf(credentials));
      s.calls.push(`renew:${subscriptionId}`);
      if (s.script.renewError) throw new ConnectorError(s.script.renewError);
      return { expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString() };
    },

    async unsubscribe({ credentials, subscriptionId }) {
      const s = source(tokenOf(credentials));
      s.calls.push(`unsubscribe:${subscriptionId}`);
      if (s.script.unsubscribeError) throw new ConnectorError(s.script.unsubscribeError);
      for (const sub of s.subscriptions)
        if (sub.subscriptionId === subscriptionId) sub.active = false;
    },

    async verifyPush({ headers, query, secret }) {
      // U11: a Graph-style handshake, answered even before the secret exists.
      if (query.validationToken)
        return {
          valid: true,
          challengeResponse: {
            status: 200,
            contentType: 'text/plain',
            body: query.validationToken,
          },
        };
      if (headers['x-test-challenge'])
        return {
          valid: headers['x-test-signature'] === secret,
          challengeResponse: {
            status: 200,
            contentType: 'text/plain',
            body: headers['x-test-challenge'],
          },
        };
      // U12: `x-test-changes` (JSON) is returned as the push's changes, unchecked.
      const changes = headers['x-test-changes'];
      return {
        valid: headers['x-test-signature'] === secret,
        ...(changes ? { changes: JSON.parse(changes) as Change[] } : {}),
      };
    },

    async listen({ credentials, onChange }, ctx) {
      const s = source(tokenOf(credentials));
      s.calls.push('listen');
      s.listening += 1;
      try {
        for (let i = 0; i < (s.script.listenChanges ?? 0); i += 1) onChange();
        await untilAborted(ctx.signal).catch(() => undefined);
      } finally {
        s.listening -= 1;
      }
    },
  };
}
