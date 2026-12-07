import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConnectorError } from '../../src/contract.ts';
import {
  JSON_LIMIT_BYTES,
  MEDIA_LIMIT_BYTES,
  ORIGINS,
  buildUrl,
  getJson,
  getMedia,
  path,
} from '../../src/google/client.ts';
import { ORIGINS as FAKE_ORIGINS } from './fake-google.ts';
import { ctxOf, world } from './helpers.ts';

const tooLarge = () => new ConnectorError('not-supported', 'too large');

/** The Google REST client (NFR5.15, NFR4.12). */
describe('Google client', () => {
  it('knows exactly the five fixed origins', () => {
    expect(Object.values(ORIGINS).sort()).toEqual([...FAKE_ORIGINS].sort());
  });

  it('builds URLs from a fixed origin, with every path part encoded', () => {
    const url = buildUrl('drive', path`/drive/v3/files/${'a/b?c#d'}/export`, {
      mimeType: 'text/plain',
      ranges: ['One', "Th'ree"],
      skip: undefined,
    });
    expect(url).toBe(
      'https://www.googleapis.com/drive/v3/files/a%2Fb%3Fc%23d/export?mimeType=text%2Fplain&ranges=One&ranges=Th%27ree',
    );
    expect(new URL(url).origin).toBe('https://www.googleapis.com');
    expect(buildUrl('admin', path`/admin/directory/v1/users/${'p@example-one.test'}`)).toBe(
      'https://admin.googleapis.com/admin/directory/v1/users/p%40example-one.test',
    );
  });

  it('sends the bearer token through ctx.fetch and parses the answer with its schema', async () => {
    const fake = world();
    const calls: string[] = [];
    const ctx = ctxOf(fake);
    const recording = {
      ...ctx,
      fetch: ((input: string, init?: RequestInit) => {
        calls.push(new URL(input).origin);
        return fake.fetch(input, init);
      }) as typeof fetch,
    };
    await expect(
      getJson(
        recording,
        { host: 'drive', path: '/drive/v3/changes/startPageToken', token: 'no-such-token' },
        'drive.changes.startPageToken',
        z.object({ startPageToken: z.string() }),
      ),
    ).rejects.toMatchObject({ code: 'auth-expired' });
    expect(calls).toEqual(['https://www.googleapis.com']);
    expect(fake.requests[0]?.path).toBe('/drive/v3/changes/startPageToken');
  });

  it('stops reading a media answer past 25 MB without reading further', async () => {
    const chunk = 1024 * 1024;
    let pulled = 0;
    const streaming = {
      ...ctxOf(world()),
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (pulled >= 40 * chunk) return controller.close();
              pulled += chunk;
              controller.enqueue(new Uint8Array(chunk));
            },
          }),
        )) as typeof fetch,
    };
    await expect(
      getMedia(
        streaming,
        { host: 'drive', path: '/drive/v3/files/big', query: { alt: 'media' } },
        'drive.files.media',
        tooLarge,
      ),
    ).rejects.toThrow('too large');
    expect(pulled).toBeGreaterThan(MEDIA_LIMIT_BYTES);
    expect(pulled).toBeLessThanOrEqual(27 * chunk);
  });

  it('refuses a JSON answer past 1 MB as unavailable', async () => {
    const big = {
      ...ctxOf(world()),
      fetch: (async () =>
        new Response(
          JSON.stringify({ startPageToken: 'x'.repeat(JSON_LIMIT_BYTES) }),
        )) as typeof fetch,
    };
    await expect(
      getJson(
        big,
        { host: 'drive', path: '/drive/v3/changes/startPageToken' },
        'drive.changes.startPageToken',
        z.object({ startPageToken: z.string() }),
      ),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});
