import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  FILE_LIMIT_BYTES,
  MESSAGE_LIMIT_BYTES,
  download,
  followLink,
  graphGet,
  graphUrl,
  linkPosition,
  path,
} from '../../src/microsoft/client.ts';
import { parseCredentials } from '../../src/microsoft/credentials.ts';
import { userPageSchema } from '../../src/microsoft/schemas.ts';
import { clearTokenCache, openSession } from '../../src/microsoft/token.ts';
import { DOWNLOAD, GRAPH, type FakeMicrosoft } from './fake-microsoft.ts';
import { credentials, ctxOf, world } from './helpers.ts';

const session = (fake: FakeMicrosoft) => openSession(ctxOf(fake), parseCredentials(credentials()));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );

/** The Graph client (NFR5.22, NFR5.25, security design Outbound calls). */
describe('Graph client', () => {
  beforeEach(() => clearTokenCache());

  it('builds URLs only under https://graph.microsoft.com/v1.0 with each path part encoded', () => {
    const url = graphUrl(path`/users/${'a/b?c#d'}/drive`, { $top: 5, $select: 'id,name' });
    expect(url.origin).toBe(GRAPH);
    expect(url.pathname).toBe('/v1.0/users/a%2Fb%3Fc%23d/drive');
    expect(url.searchParams.get('$top')).toBe('5');
    expect(url.searchParams.get('$select')).toBe('id,name');
  });

  it('follows a next-page link only to graph.microsoft.com over https', () => {
    expect(followLink(`${GRAPH}/v1.0/users?$skiptoken=2`).toString()).toBe(
      `${GRAPH}/v1.0/users?$skiptoken=2`,
    );
    for (const bad of [
      'https://graph.microsoft.com.evil.example/v1.0/users',
      'http://graph.microsoft.com/v1.0/users',
      'https://evil.example/v1.0/users',
      'not a url',
    ])
      expect(() => followLink(bad)).toThrow(
        expect.objectContaining({
          code: 'unavailable',
          message: 'a Graph page link pointed elsewhere',
        }),
      );
  });

  it("keeps only a link's token or skip token as the position, never its host", () => {
    expect(linkPosition(`${GRAPH}/v1.0/drives/d/root/delta?token=abc123`)).toBe('token=abc123');
    expect(linkPosition(`${GRAPH}/v1.0/drives/d/root/delta?$skiptoken=0.200&$top=5`)).toBe(
      '$skiptoken=0.200',
    );
    expect(linkPosition(`${GRAPH}/v1.0/drives/d/root/delta(token='xyz')`)).toBe('token=xyz');
    expect(() => linkPosition('https://evil.example/v1.0/x?token=1')).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  });

  it('reads and checks a page of users with the bearer token, and a page link pointing elsewhere ends the call', async () => {
    const fake = world();
    const s = session(fake);
    const users = await graphGet(s, graphUrl('/users', { $top: 2 }), 'users.list', userPageSchema);
    expect(users.value).toHaveLength(2);
    expect(fake.graphRequests()[0]!.headers.authorization).toMatch(/^Bearer /);
    fake.linkOrigin = 'https://graph.evil.example';
    const page = await graphGet(s, graphUrl('/users', { $top: 2 }), 'users.list', userPageSchema);
    expect(() => followLink(page['@odata.nextLink']!)).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  });

  it('an answer in an unexpected shape is unavailable, naming the endpoint only', async () => {
    const fake = world();
    const error = await failure(
      graphGet(session(fake), graphUrl('/users'), 'users.list', z.object({ nothing: z.string() })),
    );
    expect(error).toMatchObject({
      code: 'unavailable',
      message: 'Microsoft users.list answered in an unexpected shape',
    });
  });

  it('a JSON read stops past its byte limit; message pages may be larger', async () => {
    const fake = world();
    for (let n = 0; n < 9_000; n += 1)
      fake.user({
        id: `u-many-${n}`,
        displayName: 'x'.repeat(100),
        mail: `m${n}@contoso-test.example`,
      });
    const s = session(fake);
    const error = await failure(
      graphGet(s, graphUrl('/users', { $top: 9_999 }), 'users.list', userPageSchema),
    );
    expect(error).toMatchObject({ code: 'unavailable' });
    const big = await graphGet(
      s,
      graphUrl('/users', { $top: 9_999 }),
      'users.list',
      userPageSchema,
      MESSAGE_LIMIT_BYTES,
    );
    expect(big.value.length).toBeGreaterThan(9_000);
  });

  it('downloads file content through ctx.fetch with no bearer token, stopping at 25 MB', async () => {
    const fake = world();
    fake.item({
      id: 'big-1',
      driveId: 'd-docs',
      name: 'big.txt',
      mimeType: 'text/plain',
      streamSize: 26 * 1024 * 1024,
    });
    const s = session(fake);
    const small = await download(
      s,
      `${DOWNLOAD}/d-docs/txt-1?sig=1`,
      FILE_LIMIT_BYTES,
      'file.content',
    );
    expect(Buffer.from(small).toString()).toBe('Generated text');
    expect(fake.requests.at(-1)!.headers.authorization).toBeUndefined();
    const error = await failure(
      download(s, `${DOWNLOAD}/d-docs/big-1?sig=1`, FILE_LIMIT_BYTES, 'file.content'),
    );
    expect(error).toMatchObject({
      code: 'not-supported',
      message: 'the file is larger than 25 MB',
    });
    expect(fake.streamed).toBeLessThanOrEqual(FILE_LIMIT_BYTES + 1024 * 1024);
    expect(
      await failure(download(s, 'http://download.fixture.example/x', 10, 'file.content')),
    ).toMatchObject({
      code: 'unavailable',
    });
  });
});
