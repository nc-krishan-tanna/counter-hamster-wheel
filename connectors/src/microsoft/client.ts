/**
 * The Graph client (NFR5.22): with MSAL's network adapter, the only code that calls `ctx.fetch`.
 * URLs are built under `https://graph.microsoft.com/v1.0` with every path part encoded; a page
 * link is followed only to graph.microsoft.com over https, and the cursor keeps only its token.
 * Each answer is read with a byte limit and checked against its schema; failures become C4 codes,
 * and the first 403 of a call runs the fresh-token consent check (NFR5.26).
 */
import type { z } from 'zod';
import { ConnectorError } from '../contract.ts';
import {
  authExpired,
  isRefusal,
  MESSAGES,
  notSupported,
  responseError,
  thrownError,
} from './errors.ts';
import { accessToken, missingPermissions, type Session } from './token.ts';

export const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const GRAPH_HOST = 'graph.microsoft.com';
const BASE = '/v1.0';

export const JSON_LIMIT_BYTES = 1024 * 1024;
export const MESSAGE_LIMIT_BYTES = 4 * 1024 * 1024;
export const FILE_LIMIT_BYTES = 25 * 1024 * 1024;

/** A path whose interpolated parts are each encoded: path`/users/${id}` (NFR5.22). */
export const path = (strings: TemplateStringsArray, ...values: string[]) =>
  strings.reduce((out, part, i) => out + encodeURIComponent(values[i - 1] ?? '') + part);

export type Query = Record<string, string | number | boolean | undefined>;

export function graphUrl(pathname: string, query: Query = {}): URL {
  const url = new URL(`${BASE}${pathname}`, GRAPH_ORIGIN);
  for (const [name, value] of Object.entries(query))
    if (value !== undefined) url.searchParams.set(name, String(value));
  return url;
}

const elsewhere = () => new ConnectorError('unavailable', MESSAGES.linkElsewhere);

/** A page link from an answer, followed only to graph.microsoft.com over https (BR6.2). */
export function followLink(link: string): URL {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw elsewhere();
  }
  if (url.protocol !== 'https:' || url.hostname !== GRAPH_HOST || url.port !== '')
    throw elsewhere();
  return url;
}

/**
 * The part of a page link the cursor keeps: `token=...` or `$skiptoken=...`, rebuilt into a fixed
 * URL on the next call so the host never comes from the cursor.
 */
export function linkPosition(link: string): string {
  const url = followLink(link);
  const skip = url.searchParams.get('$skiptoken');
  if (skip) return new URLSearchParams({ $skiptoken: skip }).toString().replace('%24', '$');
  const token =
    url.searchParams.get('token') ??
    decodeURIComponent(url.pathname).match(/\(token='?([^')]+)'?\)/)?.[1];
  if (!token) throw new ConnectorError('unavailable', 'a Graph page link carried no position');
  return new URLSearchParams({ token }).toString();
}

/** Puts a kept position back onto a fixed Graph URL. */
export function withPosition(url: URL, position: string | undefined): URL {
  if (!position) return url;
  const params = new URLSearchParams(position);
  for (const name of ['token', '$skiptoken']) {
    const value = params.get(name);
    if (value) url.searchParams.set(name, value);
  }
  return url;
}

export interface GraphRequest {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  json?: unknown;
  accept?: string;
  /** The error for an answer past its byte limit; by default `unavailable`. */
  tooLarge?: () => ConnectorError;
}

/** Sends one Graph request with the call's token; a thrown fetch becomes `timeout` or `unavailable`. */
async function send(s: Session, url: URL, req: GraphRequest, endpoint: string) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await accessToken(s)}`,
  };
  if (req.accept) headers.accept = req.accept;
  if (req.json !== undefined) headers['content-type'] = 'application/json';
  try {
    return await s.ctx.fetch(url.toString(), {
      method: req.method ?? 'GET',
      headers,
      ...(req.json !== undefined ? { body: JSON.stringify(req.json) } : {}),
      redirect: 'error',
      signal: s.ctx.signal,
    });
  } catch (error) {
    throw thrownError(error, s.ctx.signal, endpoint);
  }
}

/** Codes that are not about consent, so the fresh-token check is skipped for them. */
const NOT_CONSENT = new Set(['SpeakerAttributionNotAllowed']);

/** BR6.1 and the 403 check (NFR5.26) for an answer that is not OK. */
async function failure(s: Session, res: Response, endpoint: string): Promise<ConnectorError> {
  const error = await responseError(res, endpoint);
  if (!isRefusal(error, 403)) return error;
  if (error.graphCode === 'GraphAccessToTranscriptsDisabled')
    return notSupported(MESSAGES.transcriptsDisabled);
  if (error.graphCode && NOT_CONSENT.has(error.graphCode)) return error;
  const missing = await missingPermissions(s);
  return missing.length > 0 ? authExpired(MESSAGES.consentMissing(missing)) : error;
}

/** An OK answer to one Graph request, or its C4 error. */
export async function graphSend(s: Session, url: URL, req: GraphRequest, endpoint: string) {
  const res = await send(s, url, req, endpoint);
  if (!res.ok) throw await failure(s, res, endpoint);
  return res;
}

/** Reads an answer's bytes, stopping as soon as it passes `limit` (NFR4.13). */
export async function readLimited(
  res: Response,
  limit: number,
  tooLarge: () => ConnectorError,
  signal: AbortSignal,
  endpoint: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } catch (error) {
    throw thrownError(error, signal, endpoint);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

/** A JSON answer within `limit` bytes, checked against its schema (NFR5.25). */
export async function graphGet<S extends z.ZodType>(
  s: Session,
  url: URL,
  endpoint: string,
  schema: S,
  limit = JSON_LIMIT_BYTES,
  req: GraphRequest = {},
): Promise<z.infer<S>> {
  const res = await graphSend(s, url, req, endpoint);
  const unexpected = () =>
    new ConnectorError('unavailable', `Microsoft ${endpoint} answered in an unexpected shape`);
  const bytes = await readLimited(res, limit, req.tooLarge ?? unexpected, s.ctx.signal, endpoint);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw unexpected();
  }
  const checked = schema.safeParse(parsed);
  if (!checked.success) throw unexpected();
  return checked.data;
}

/** Every page of a list, following `@odata.nextLink` only to Graph (BR6.2). */
export async function* graphPages<S extends z.ZodType<{ '@odata.nextLink'?: string | undefined }>>(
  s: Session,
  url: URL,
  endpoint: string,
  schema: S,
  limit = JSON_LIMIT_BYTES,
  req: GraphRequest = {},
): AsyncGenerator<z.infer<S>> {
  let next: URL | undefined = url;
  while (next) {
    const page: z.infer<S> = await graphGet(s, next, endpoint, schema, limit, req);
    yield page;
    const link = page['@odata.nextLink'];
    next = link ? followLink(link) : undefined;
  }
}

/** A text answer (a transcript) within 4 MB. */
export async function graphText(s: Session, url: URL, endpoint: string, accept?: string) {
  const res = await graphSend(s, url, accept ? { accept } : {}, endpoint);
  const bytes = await readLimited(
    res,
    MESSAGE_LIMIT_BYTES,
    () => notSupported(MESSAGES.tooLong),
    s.ctx.signal,
    endpoint,
  );
  return new TextDecoder().decode(bytes);
}

/**
 * File content from the item's pre-authenticated `@microsoft.graph.downloadUrl`, the one URL
 * taken from an answer (NFR5.22): https only, through ctx.fetch (no redirects, no private
 * addresses), with no bearer token.
 */
export async function download(s: Session, link: string, limit: number, endpoint: string) {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new ConnectorError('unavailable', `Microsoft ${endpoint} gave no usable download link`);
  }
  if (url.protocol !== 'https:')
    throw new ConnectorError('unavailable', `Microsoft ${endpoint} gave no usable download link`);
  let res: Response;
  try {
    res = await s.ctx.fetch(url.toString(), { redirect: 'error', signal: s.ctx.signal });
  } catch (error) {
    throw thrownError(error, s.ctx.signal, endpoint);
  }
  if (!res.ok) throw await responseError(res, endpoint);
  return readLimited(res, limit, () => notSupported(MESSAGES.fileTooLarge), s.ctx.signal, endpoint);
}
