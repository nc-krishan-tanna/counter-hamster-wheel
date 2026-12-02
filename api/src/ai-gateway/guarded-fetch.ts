/**
 * The fetch handed to every provider the SDK creates (NFR5.4, NFR5.6, NFR10.1): resolves and
 * checks the host with `checkEndpointAddress`, connects to that checked address (never resolving
 * again) with the TLS name and certificate check set to the original host, refuses redirects,
 * stops reading past 1 MB, and honours the call's abort signal from resolve to the last byte.
 * Failures are `GuardError`s with a fixed message; provider text is never carried.
 */
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { checkEndpointAddress, type InstallMode, type Resolver } from './address-guard.ts';

export const MAX_REPLY_BYTES = 1024 * 1024;

export type GuardKind = 'address-not-allowed' | 'unreachable' | 'redirect' | 'oversize';

export class GuardError extends Error {
  readonly kind: GuardKind;
  constructor(kind: GuardKind) {
    super(`guarded fetch: ${kind}`);
    this.name = 'GuardError';
    this.kind = kind;
  }
}

export interface GuardedFetchOptions {
  installMode: InstallMode;
  /** false for the providers' own fixed https addresses: the address is not organisation-supplied. */
  checkAddress?: boolean;
  resolve?: Resolver;
  maxBytes?: number;
  /** Test-only trust root (the stub provider's self-signed certificate). */
  ca?: string;
}

function bodyOf(body: RequestInit['body']): Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new TypeError('guarded fetch sends string or byte bodies only');
}

function headersOf(res: IncomingMessage) {
  const h = new Headers();
  for (const [name, value] of Object.entries(res.headers))
    if (value !== undefined) h.set(name, Array.isArray(value) ? value.join(', ') : value);
  return h;
}

const abortReason = (signal: AbortSignal) =>
  signal.reason instanceof Error
    ? signal.reason
    : Object.assign(new Error('aborted'), { name: 'AbortError' });

export function createGuardedFetch(o: GuardedFetchOptions): typeof fetch {
  const maxBytes = o.maxBytes ?? MAX_REPLY_BYTES;
  return async (input, init = {}) => {
    const href =
      input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    const signal = init.signal ?? undefined;
    signal?.throwIfAborted();
    const check = await checkEndpointAddress(href, {
      installMode: o.checkAddress === false ? 'self-hosted' : o.installMode,
      ...(o.resolve ? { resolve: o.resolve } : {}),
    });
    signal?.throwIfAborted();
    if (!check.ok)
      throw new GuardError(
        check.code === 'address-not-allowed' ? 'address-not-allowed' : 'unreachable',
      );
    const { url, address } = check;
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const payload = bodyOf(init.body);
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        req.destroy();
        reject(error);
      };
      const onAbort = () => signal && fail(abortReason(signal));
      signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => signal?.removeEventListener('abort', onAbort);

      const req = request(
        {
          host: address,
          family: isIP(address),
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: init.method ?? 'GET',
          headers: {
            ...headers,
            host: url.host,
            ...(payload ? { 'content-length': String(payload.length) } : {}),
          },
          agent: false,
          // TLS name and certificate check against the original host (NFR5.4).
          ...(url.protocol === 'https:' && !isIP(host) ? { servername: host } : {}),
          ...(o.ca ? { ca: o.ca } : {}),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            done();
            return fail(new GuardError('redirect'));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              done();
              return fail(new GuardError('oversize'));
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            if (settled) return;
            settled = true;
            done();
            const empty = status === 204 || status === 304;
            resolve(
              new Response(empty ? null : Buffer.concat(chunks), {
                status,
                headers: headersOf(res),
              }),
            );
          });
          res.on('error', () => {
            done();
            fail(signal?.aborted ? abortReason(signal) : new GuardError('unreachable'));
          });
        },
      );
      req.on('error', () => {
        done();
        fail(signal?.aborted ? abortReason(signal) : new GuardError('unreachable'));
      });
      req.end(payload);
    });
  };
}
