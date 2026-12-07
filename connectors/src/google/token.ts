/**
 * GoogleAccessToken (BR1.4, BR6.3, NFR5.12, NFR5.14, NFR5.18): a signed RS256 assertion exchanged
 * at Google's token endpoint through ctx.fetch, for one person the call may act as. Tokens are kept
 * in memory, keyed by a hash of the whole private key, the subject and the scopes, until 5 minutes
 * before they expire; the cache holds no key and at most 1,000 entries.
 */
import { createHash } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import { ConnectorError, type CallContext } from '../contract.ts';
import { readJson, send } from './client.ts';
import type { GoogleCredentials } from './credentials.ts';
import { MESSAGES, tokenError } from './errors.ts';
import { READ_ONLY_SCOPES } from './manifest.ts';
import { tokenAnswerSchema } from './schemas.ts';

const AUDIENCE = 'https://oauth2.googleapis.com/token';
const GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const REUSE_MARGIN_MS = 5 * 60_000;
export const MAX_CACHED_TOKENS = 1_000;

const cache = new Map<string, { accessToken: string; expiresAt: number }>();
export const tokenCacheSize = () => cache.size;
export const clearTokenCache = () => cache.clear();

/** One call's right to act as people: the Admin email, plus those subjects.ts confirmed. */
export interface Session {
  ctx: CallContext;
  creds: GoogleCredentials;
  allowed: Set<string>;
  useCache: boolean;
  key?: Promise<CryptoKey>;
}

export const openSession = (
  ctx: CallContext,
  creds: GoogleCredentials,
  o: { useCache?: boolean } = {},
): Session => ({ ctx, creds, allowed: new Set([creds.adminEmail]), useCache: o.useCache ?? true });

export const allow = (s: Session, email: string) => void s.allowed.add(email.toLowerCase());

const cacheKey = (creds: GoogleCredentials, subject: string) =>
  createHash('sha256')
    .update(`${creds.privateKey}\n${subject}\n${[...READ_ONLY_SCOPES].sort().join(' ')}`)
    .digest('hex');

export async function tokenFor(s: Session, subject: string): Promise<string> {
  const who = subject.toLowerCase();
  if (!s.allowed.has(who)) throw new ConnectorError('not-supported', MESSAGES.outsideSubject);
  const id = cacheKey(s.creds, who);
  if (s.useCache) {
    const hit = cache.get(id);
    if (hit && hit.expiresAt - Date.now() > REUSE_MARGIN_MS) return hit.accessToken;
    if (hit) cache.delete(id);
  }

  s.key ??= importPKCS8(s.creds.privateKey, 'RS256').catch(() => {
    throw new ConnectorError('auth-expired', MESSAGES.badKey);
  });
  const assertion = await new SignJWT({ scope: READ_ONLY_SCOPES.join(' ') })
    .setProtectedHeader({ alg: 'RS256', kid: s.creds.privateKeyId })
    .setIssuedAt()
    .setIssuer(s.creds.clientEmail)
    .setSubject(who)
    .setAudience(AUDIENCE)
    .setExpirationTime('1h')
    .sign(await s.key);

  const res = await send(
    s.ctx,
    { host: 'oauth', path: '/token', form: { grant_type: GRANT, assertion } },
    'oauth.token',
  );
  if (!res.ok) throw await tokenError(res);
  const answer = await readJson(res, s.ctx, 'oauth.token', tokenAnswerSchema);

  if (s.useCache) {
    // A Map keeps insertion order: the oldest entry goes first.
    const oldest = cache.keys().next().value;
    if (cache.size >= MAX_CACHED_TOKENS && oldest !== undefined) cache.delete(oldest);
    cache.set(id, {
      accessToken: answer.access_token,
      expiresAt: Date.now() + answer.expires_in * 1000,
    });
  }
  return answer.access_token;
}
