import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startGarage, type GarageInfo } from '../../../test/garage.ts';
import {
  createObjectStore,
  objectKeys,
  StorageError,
  type ObjectStore,
} from '../../src/ingestion/object-store.ts';

/** NFR12.1, NFR10.8, NFR5.10 (reliability and security designs): the one ObjectStore. */
describe('ObjectStore against Garage', () => {
  let g: GarageInfo;
  let store: ObjectStore;
  const org = randomUUID();
  const other = randomUUID();

  beforeAll(async () => {
    g = await startGarage();
    store = createObjectStore({
      endpoint: g.endpoint,
      publicUrl: g.endpoint,
      region: g.region,
      bucket: g.bucket,
      accessKeyId: g.accessKeyId,
      secretAccessKey: g.secretAccessKey,
    });
  });
  afterAll(() => g.stop());

  it('puts, gets, deletes and deletes many; deleting a missing key counts as deleted', async () => {
    const s = store.forOrganisation(org);
    const doc = randomUUID();
    const text = objectKeys.text(org, doc, 1);
    await s.put(text, 'Generated text', { contentType: 'text/plain; charset=utf-8' });
    expect((await s.get(text)).toString('utf8')).toBe('Generated text');
    await s.delete(text);
    await expect(s.get(text)).rejects.toMatchObject({ code: 'not-found' });
    await s.delete(text);
    const keys = [objectKeys.text(org, doc, 2), objectKeys.raw(org, doc, 2)];
    for (const k of keys) await s.put(k, Buffer.from('x'));
    expect(await s.deleteMany([...keys, objectKeys.raw(org, doc, 9)])).toBe(3);
    expect(await s.list(`${org}/docs/${doc}/`)).toEqual([]);
  });

  it('streams a body in and reads it back as a stream', async () => {
    const s = store.forOrganisation(org);
    const key = objectKeys.upload(org, randomUUID());
    const { Readable } = await import('node:stream');
    await s.putStream(key, Readable.from([Buffer.from('part one '), Buffer.from('part two')]), {
      contentType: 'text/plain',
    });
    const chunks: Buffer[] = [];
    for await (const c of await s.getStream(key)) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('part one part two');
  });

  it('a presigned GET works through the public client, and stops working once expired', async () => {
    const s = store.forOrganisation(org);
    const key = objectKeys.raw(org, randomUUID(), 1);
    await s.put(key, 'Generated raw bytes');
    const url = await s.presignGet(key, { expiresInSeconds: 300, filename: 'report.pdf' });
    const ok = await fetch(url);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('Generated raw bytes');
    expect(ok.headers.get('content-disposition')).toContain('attachment');
    expect(ok.headers.get('cache-control')).toBe('no-store');
    // Signed ten minutes ago for five: already expired, without waiting (no sleeps in tests).
    const old = await s.presignGet(key, {
      expiresInSeconds: 300,
      signedAt: new Date(Date.now() - 600_000),
    });
    // S3 answers 403 to an expired signature; Garage answers 400. Either way, nothing is served.
    expect([400, 403]).toContain((await fetch(old)).status);
  });

  it("lists by prefix only within this organisation's keys", async () => {
    await store.forOrganisation(org).put(objectKeys.upload(org, randomUUID()), 'a');
    await store.forOrganisation(other).put(objectKeys.upload(other, randomUUID()), 'b');
    const mine = await store.forOrganisation(org).list();
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((o) => o.key.startsWith(`${org}/`))).toBe(true);
    expect(mine.every((o) => o.lastModified instanceof Date)).toBe(true);
  });

  it('refuses a key that does not start with the current organisation id, before any call', async () => {
    const s = store.forOrganisation(org);
    const theirs = objectKeys.upload(other, randomUUID());
    for (const call of [
      () => s.put(theirs, 'x'),
      () => s.get(theirs),
      () => s.delete(theirs),
      () => s.deleteMany([theirs]),
      () => s.presignGet(theirs, { expiresInSeconds: 300 }),
      () => s.list(`${other}/`),
      () => s.get(`${org}/../${other}/x`),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'key-outside-organisation' });
  });

  describe('when the store cannot be reached', () => {
    let server: Server;
    let attempts = 0;
    let port = 0;
    beforeAll(async () => {
      // Accepts and drops every connection, counting attempts.
      server = createServer((socket) => {
        attempts += 1;
        socket.destroy();
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      port = (server.address() as { port: number }).port;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it('fails with storage-unavailable after 2 retries, within the 30-second limit', async () => {
      const errors: string[] = [];
      const down = createObjectStore(
        {
          endpoint: `http://127.0.0.1:${port}`,
          publicUrl: `http://127.0.0.1:${port}`,
          region: 'garage',
          bucket: 'context-engine',
          accessKeyId: 'GKgenerated',
          secretAccessKey: 'generated',
        },
        { onError: (operation) => errors.push(operation) },
      );
      const started = Date.now();
      const failure = await down
        .forOrganisation(org)
        .put(objectKeys.upload(org, randomUUID()), 'x')
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(StorageError);
      expect(failure).toMatchObject({ code: 'storage-unavailable', operation: 'put' });
      expect(attempts).toBe(3);
      expect(Date.now() - started).toBeLessThan(30_000);
      expect(errors).toEqual(['put']);
    });
  });
});
