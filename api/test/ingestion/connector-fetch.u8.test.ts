import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { selfSignedFor } from '../../../test/stub-model-provider.ts';
import {
  callContext,
  createConnectorFetch,
  DOCUMENT_MAX_BYTES,
  LISTING_MAX_BYTES,
} from '../../src/ingestion/connector-fetch.ts';

const HOST = 'source.example';

/** NFR5.9 (security design, Connectors): the only fetch a connector gets. */
describe('connector fetch', () => {
  let server: Server;
  let base: string;
  let ca: string;
  const resolve = async () => ['127.0.0.1'];

  beforeAll(async () => {
    const tls = selfSignedFor(HOST);
    ca = tls.cert;
    server = createServer(tls, (req, res) => {
      const url = new URL(req.url ?? '/', 'https://x');
      if (url.pathname === '/bytes') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(Buffer.alloc(Number(url.searchParams.get('n')), 0x61));
      }
      if (url.pathname === '/redirect') {
        res.writeHead(302, { location: 'https://elsewhere.example/' });
        return res.end();
      }
      if (url.pathname === '/slow') return; // never answers
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `https://${HOST}:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });

  const make = (
    o: { maxBytes?: number; signal?: AbortSignal; mode?: 'hosted' | 'self-hosted' } = {},
  ) =>
    createConnectorFetch({
      installMode: o.mode ?? 'self-hosted',
      resolve,
      ca,
      maxBytes: o.maxBytes ?? LISTING_MAX_BYTES,
      signal: o.signal ?? AbortSignal.timeout(10_000),
    });

  it('answers an https request through the guard', async () => {
    const res = await make()(`${base}/ok`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('refuses an http: URL before any request is made', async () => {
    const spy = vi.fn(resolve);
    const f = createConnectorFetch({
      installMode: 'self-hosted',
      resolve: spy,
      ca,
      maxBytes: LISTING_MAX_BYTES,
      signal: AbortSignal.timeout(10_000),
    });
    await expect(f(`http://${HOST}/ok`)).rejects.toMatchObject({ kind: 'address-not-allowed' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a private address through the guard (hosted install)', async () => {
    await expect(make({ mode: 'hosted' })(`${base}/ok`)).rejects.toMatchObject({
      kind: 'address-not-allowed',
    });
  });

  it('caps listings at 1 MB and documents at 25 MB + 1 byte; a larger body ends as oversize', async () => {
    expect(LISTING_MAX_BYTES).toBe(1024 * 1024);
    expect(DOCUMENT_MAX_BYTES).toBe(25 * 1024 * 1024 + 1);
    expect((await make()(`${base}/bytes?n=${LISTING_MAX_BYTES}`)).status).toBe(200);
    await expect(make()(`${base}/bytes?n=${LISTING_MAX_BYTES + 1}`)).rejects.toMatchObject({
      kind: 'oversize',
    });
    const doc = make({ maxBytes: DOCUMENT_MAX_BYTES });
    expect((await doc(`${base}/bytes?n=${LISTING_MAX_BYTES * 2}`)).status).toBe(200);
  });

  it('does not follow a redirect', async () => {
    await expect(make()(`${base}/redirect`)).rejects.toMatchObject({ kind: 'redirect' });
  });

  it("the call's timeout aborts it", async () => {
    const started = Date.now();
    await expect(make({ signal: AbortSignal.timeout(200) })(`${base}/slow`)).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('callContext gives listings 1 MB and documents 25 MB + 1, each with its own deadline', () => {
    const listing = callContext({ installMode: 'hosted', call: 'listChanges' });
    const doc = callContext({ installMode: 'hosted', call: 'fetchDocument' });
    expect(listing.maxBytes).toBe(LISTING_MAX_BYTES);
    expect(doc.maxBytes).toBe(DOCUMENT_MAX_BYTES);
    expect(listing.timeoutMs).toBe(60_000);
    expect(callContext({ installMode: 'hosted', call: 'testConnection' }).timeoutMs).toBe(30_000);
    expect(listing.signal.aborted).toBe(false);
    expect(typeof listing.fetch).toBe('function');
  });
});
