/**
 * GraphAccessToken (BR1.2, BR1.4, BR6.3; NFR5.20, NFR5.21, NFR5.26, NFR12.13). An app-only token
 * minted with Microsoft's own library (`@azure/msal-node`) whose network client sends every
 * request through the call's `ctx.fetch`. MSAL is built per mint and dropped, so its own cache
 * dies with it. The granted permissions are read from the token's `roles` claim (Q1 A): decoded,
 * never verified or trusted beyond that, since only Graph verifies the token.
 *
 * Tokens are kept in memory keyed by SHA-256(tenant, client, secret), until 5 minutes before they
 * expire; the cache holds no secret and at most 1,000 entries.
 */
import { createHash } from 'node:crypto';
import {
  ConfidentialClientApplication,
  type INetworkModule,
  type NetworkRequestOptions,
  type NetworkResponse,
} from '@azure/msal-node';
import { type CallContext } from '../contract.ts';
import type { MicrosoftCredentials } from './credentials.ts';
import { authExpired, MESSAGES, thrownError, tokenError } from './errors.ts';
import { REQUIRED_PERMISSIONS } from './manifest.ts';
import { tokenClaimsSchema } from './schemas.ts';

export const LOGIN_ORIGIN = 'https://login.microsoftonline.com';
const GRAPH_DEFAULT_SCOPE = 'https://graph.microsoft.com/.default';
const REUSE_MARGIN_MS = 5 * 60_000;
const TOKEN_ANSWER_LIMIT = 64 * 1024;
export const MAX_CACHED_TOKENS = 1_000;

export interface GraphToken {
  accessToken: string;
  roles: readonly string[];
  tid: string;
  expiresAt: number;
}

const cache = new Map<string, GraphToken>();
export const tokenCacheSize = () => cache.size;
export const clearTokenCache = () => cache.clear();

/** One operation call: its context, credentials and the one fresh-token check it may make. */
export interface Session {
  ctx: CallContext;
  creds: MicrosoftCredentials;
  useCache: boolean;
  /** Without the cache, the one token this call minted. */
  own?: Promise<GraphToken>;
  /** NFR5.26: the permissions missing from one fresh token, minted at most once per call. */
  missing?: Promise<readonly string[]>;
}

export const openSession = (
  ctx: CallContext,
  creds: MicrosoftCredentials,
  o: { useCache?: boolean } = {},
): Session => ({ ctx, creds, useCache: o.useCache ?? true });

const cacheKey = (c: MicrosoftCredentials) =>
  createHash('sha256').update(`${c.tenantId}\n${c.clientId}\n${c.clientSecret}`).digest('hex');

/** MSAL's network client over ctx.fetch: the only way MSAL reaches the network. */
function networkClient(ctx: CallContext, failures: unknown[]): INetworkModule {
  const send = async <T>(
    method: 'GET' | 'POST',
    url: string,
    options?: NetworkRequestOptions,
  ): Promise<NetworkResponse<T>> => {
    try {
      const res = await ctx.fetch(url, {
        method,
        headers: options?.headers ?? {},
        ...(method === 'POST' && options?.body !== undefined ? { body: options.body } : {}),
        redirect: 'error',
        signal: ctx.signal,
      });
      const raw = await res.text();
      if (raw.length > TOKEN_ANSWER_LIMIT) throw new Error('token answer too large');
      let body: unknown = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));
      return { headers, body: body as T, status: res.status };
    } catch (error) {
      const mapped = thrownError(error, ctx.signal, 'login');
      failures.push(mapped);
      throw mapped;
    }
  };
  return {
    sendGetRequestAsync: (url, options) => send('GET', url, options),
    sendPostRequestAsync: (url, options) => send('POST', url, options),
  };
}

/** The `roles` and `tid` claims of a token; a payload that does not decode is refused. */
function claimsOf(accessToken: string) {
  const payload = accessToken.split('.')[1];
  try {
    const parsed = tokenClaimsSchema.safeParse(
      JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through to the refusal below.
  }
  throw authExpired(MESSAGES.uncheckableToken);
}

/** Mints one app-only Graph token (client credentials); never reads or writes the cache. */
export async function mint(ctx: CallContext, creds: MicrosoftCredentials): Promise<GraphToken> {
  const failures: unknown[] = [];
  const app = new ConfidentialClientApplication({
    auth: {
      clientId: creds.clientId,
      authority: `${LOGIN_ORIGIN}/${creds.tenantId}`,
      clientSecret: creds.clientSecret,
    },
    system: { networkClient: networkClient(ctx, failures) },
  });
  let result;
  try {
    result = await app.acquireTokenByClientCredential({
      scopes: [GRAPH_DEFAULT_SCOPE],
      skipCache: true,
    });
  } catch (error) {
    // A failure inside the network client is reported as itself, not as MSAL wrapped it.
    throw tokenError(failures[0] ?? error, ctx.signal);
  }
  if (!result?.accessToken) throw authExpired(MESSAGES.uncheckableToken);
  const claims = claimsOf(result.accessToken);
  return {
    accessToken: result.accessToken,
    roles: claims.roles,
    tid: claims.tid,
    expiresAt: result.expiresOn ? result.expiresOn.getTime() : Date.now(),
  };
}

function remember(creds: MicrosoftCredentials, token: GraphToken) {
  const id = cacheKey(creds);
  cache.delete(id);
  // A Map keeps insertion order: the oldest entry goes first.
  const oldest = cache.keys().next().value;
  if (cache.size >= MAX_CACHED_TOKENS && oldest !== undefined) cache.delete(oldest);
  cache.set(id, token);
}

/** The token for this call: cached when allowed and not within 5 minutes of expiry (BR6.3). */
export async function graphToken(s: Session): Promise<GraphToken> {
  if (!s.useCache) {
    s.own ??= mint(s.ctx, s.creds);
    return s.own;
  }
  const id = cacheKey(s.creds);
  const hit = cache.get(id);
  if (hit && hit.expiresAt - Date.now() > REUSE_MARGIN_MS) return hit;
  if (hit) cache.delete(id);
  const token = await mint(s.ctx, s.creds);
  remember(s.creds, token);
  return token;
}

export const accessToken = async (s: Session) => (await graphToken(s)).accessToken;

export const missingFrom = (roles: readonly string[]) =>
  REQUIRED_PERMISSIONS.filter((p) => !roles.includes(p));

/**
 * NFR5.26: after a 403, one fresh token (bypassing, then replacing, the cache entry) says whether
 * consent was withdrawn. At most one fresh mint per operation call.
 */
export function missingPermissions(s: Session): Promise<readonly string[]> {
  s.missing ??= mint(s.ctx, s.creds).then((token) => {
    if (s.useCache) remember(s.creds, token);
    else s.own = Promise.resolve(token);
    return missingFrom(token.roles);
  });
  return s.missing;
}
