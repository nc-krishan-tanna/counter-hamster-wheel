import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConnectorError } from '../../src/contract.ts';
import { getJson } from '../../src/google/client.ts';
import { isRefusal } from '../../src/google/errors.ts';
import { ERROR_BODY_MARKER, type Scripted } from './fake-google.ts';
import { ctxOf, world } from './helpers.ts';

const schema = z.object({ startPageToken: z.string() });
const req = { host: 'drive' as const, path: '/drive/v3/changes/startPageToken', token: 't' };

async function failureFor(answer: Scripted, signal?: AbortSignal) {
  const fake = world();
  fake.fail('startPageToken', answer);
  try {
    await getJson(ctxOf(fake, signal), req, 'drive.changes.startPageToken', schema);
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as Error).message).not.toContain(ERROR_BODY_MARKER);
    return error as ConnectorError;
  }
  throw new Error('expected a failure');
}

/** BR6.1: Google refusals map to C4 codes; messages hold no Google error body (NFR6.4). */
describe('error mapping', () => {
  it('401 gives auth-expired with the BR1.3 key message', async () => {
    const e = await failureFor({ status: 401, reason: 'authError' });
    expect(e.code).toBe('auth-expired');
    expect(e.message).toBe('the service account key was refused or deleted');
  });

  it('429 gives rate-limited with Retry-After, or 60 without it', async () => {
    expect(await failureFor({ status: 429, retryAfter: '17' })).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 17,
    });
    expect(await failureFor({ status: 429 })).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 60,
    });
  });

  it.each(['rateLimitExceeded', 'userRateLimitExceeded'])(
    '403 %s gives rate-limited',
    async (reason) => {
      expect(await failureFor({ status: 403, reason })).toMatchObject({
        code: 'rate-limited',
        retryAfterSeconds: 60,
      });
    },
  );

  it.each([500, 502, 503, 599])('%i gives unavailable', async (status) => {
    expect((await failureFor({ status })).code).toBe('unavailable');
  });

  it('a network error gives unavailable', async () => {
    expect((await failureFor({ network: true })).code).toBe('unavailable');
  });

  it('an aborted signal gives timeout', async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = world();
    await expect(
      getJson(ctxOf(fake, controller.signal), req, 'drive.changes.startPageToken', schema),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('an answer failing its schema gives unavailable naming only the endpoint', async () => {
    const odd = {
      ...ctxOf(world()),
      fetch: (async () =>
        new Response(JSON.stringify({ other: ERROR_BODY_MARKER }))) as typeof fetch,
    };
    const error = await getJson(odd, req, 'drive.changes.startPageToken', schema).catch(
      (e: unknown) => e as ConnectorError,
    );
    expect(error).toMatchObject({ code: 'unavailable' });
    expect((error as Error).message).toContain('drive.changes.startPageToken');
    expect((error as Error).message).not.toContain(ERROR_BODY_MARKER);
  });

  it('404 and other 403s are refusals the caller names (BR3.5, BR4.6)', async () => {
    const notFound = await failureFor({ status: 404, reason: 'notFound' });
    expect(isRefusal(notFound)).toBe(true);
    expect(notFound.code).toBe('not-supported');
    const forbidden = await failureFor({ status: 403, reason: 'forbidden' });
    expect(isRefusal(forbidden, 403)).toBe(true);
    expect(isRefusal(forbidden, 404)).toBe(false);
  });
});
