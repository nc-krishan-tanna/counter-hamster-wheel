/**
 * The Google REST client (NFR5.15): the only file that calls `ctx.fetch`. URLs are built from five
 * fixed origins, every path part is encoded, and no URL is ever taken from a Google answer. Each
 * answer is read with a byte limit and checked against its schema; failures become C4 codes.
 */
import type { z } from 'zod';
import { ConnectorError, type CallContext } from '../contract.ts';
import { responseError, thrownError } from './errors.ts';

export const ORIGINS = {
  oauth: 'https://oauth2.googleapis.com',
  drive: 'https://www.googleapis.com',
  sheets: 'https://sheets.googleapis.com',
  meet: 'https://meet.googleapis.com',
  admin: 'https://admin.googleapis.com',
} as const;
export type Host = keyof typeof ORIGINS;

export const JSON_LIMIT_BYTES = 1024 * 1024;
export const MEDIA_LIMIT_BYTES = 25 * 1024 * 1024;

/** A path whose interpolated parts are each encoded: path`/files/${id}` (NFR5.15). */
export const path = (strings: TemplateStringsArray, ...values: string[]) =>
  strings.reduce((out, part, i) => out + encodeURIComponent(values[i - 1] ?? '') + part);

export type Query = Record<string, string | number | boolean | readonly string[] | undefined>;

export function buildUrl(host: Host, pathname: string, query: Query = {}) {
  const url = new URL(pathname, ORIGINS[host]);
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value])
      url.searchParams.append(name, String(v));
  }
  return url.toString();
}

export interface GoogleRequest {
  host: Host;
  path: string;
  query?: Query;
  method?: 'GET' | 'POST';
  token?: string;
  json?: unknown;
  form?: Record<string, string>;
}

/** Sends one request; a thrown fetch becomes `timeout` or `unavailable`. */
export async function send(ctx: CallContext, req: GoogleRequest, endpoint: string) {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (req.token) headers.authorization = `Bearer ${req.token}`;
  if (req.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(req.json);
  } else if (req.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(req.form).toString();
  }
  try {
    return await ctx.fetch(buildUrl(req.host, req.path, req.query), {
      method: req.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      ...(body !== undefined ? { body } : {}),
      redirect: 'error',
      signal: ctx.signal,
    });
  } catch (error) {
    throw thrownError(error, ctx.signal, endpoint);
  }
}

/** Reads an answer's bytes, stopping as soon as it passes `limit` (NFR4.12). */
export async function readLimited(
  res: Response,
  limit: number,
  tooLarge: () => ConnectorError,
  ctx: CallContext,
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
    throw thrownError(error, ctx.signal, endpoint);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

async function ok(ctx: CallContext, req: GoogleRequest, endpoint: string) {
  const res = await send(ctx, req, endpoint);
  if (!res.ok) throw await responseError(res, endpoint);
  return res;
}

/** A JSON answer within 1 MB, checked against its schema. */
export async function getJson<S extends z.ZodType>(
  ctx: CallContext,
  req: GoogleRequest,
  endpoint: string,
  schema: S,
  limit = JSON_LIMIT_BYTES,
): Promise<z.infer<S>> {
  return readJson(await ok(ctx, req, endpoint), ctx, endpoint, schema, limit);
}

/** Reads an OK answer as JSON within `limit` bytes; a mismatch is `unavailable` (NFR5.17). */
export async function readJson<S extends z.ZodType>(
  res: Response,
  ctx: CallContext,
  endpoint: string,
  schema: S,
  limit = JSON_LIMIT_BYTES,
): Promise<z.infer<S>> {
  const unexpected = () =>
    new ConnectorError('unavailable', `Google ${endpoint} answered in an unexpected shape`);
  const bytes = await readLimited(res, limit, unexpected, ctx, endpoint);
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

/** An answer with no body we need (channels.stop). */
export async function post(ctx: CallContext, req: GoogleRequest, endpoint: string) {
  const res = await ok(ctx, { ...req, method: 'POST' }, endpoint);
  await res.body?.cancel().catch(() => undefined);
}

/** File content (media or export) within 25 MB; `tooLarge` past it. */
export async function getMedia(
  ctx: CallContext,
  req: GoogleRequest,
  endpoint: string,
  tooLarge: () => ConnectorError,
): Promise<Uint8Array<ArrayBuffer>> {
  const res = await ok(ctx, req, endpoint);
  return readLimited(res, MEDIA_LIMIT_BYTES, tooLarge, ctx, endpoint);
}
