import { beforeEach, describe, expect, it } from 'vitest';
import { parseCredentials } from '../../src/google/credentials.ts';
import { MAX_FEEDS, resolveFeeds } from '../../src/google/subjects.ts';
import { clearTokenCache, openSession, tokenFor } from '../../src/google/token.ts';
import {
  ADMIN,
  ALICE,
  BOB,
  DAVE,
  EVE,
  credentials,
  ctxOf,
  driveScope,
  folderScope,
  personScope,
  world,
} from './helpers.ts';

const sessionOf = (fake: ReturnType<typeof world>) =>
  openSession(ctxOf(fake), parseCredentials(credentials()));

/** BR2.6, BR3.4, NFR5.18: who each chosen scope is read as. */
describe('resolveFeeds', () => {
  beforeEach(() => clearTokenCache());

  it('reads a folder as its owner, and folders with one owner share a feed', async () => {
    const fake = world();
    const feeds = await resolveFeeds(sessionOf(fake), [
      folderScope('f-alice'),
      folderScope('f-bob'),
      folderScope('f-alice-sub'),
    ]);
    expect(feeds).toEqual([
      {
        key: `user:${ALICE}`,
        actAs: ALICE,
        folderIds: ['f-alice', 'f-alice-sub'],
        scopeIds: ['folder:f-alice', 'folder:f-alice-sub'],
      },
      { key: `user:${BOB}`, actAs: BOB, folderIds: ['f-bob'], scopeIds: ['folder:f-bob'] },
    ]);
  });

  it('reads a shared drive as its first organiser in the Workspace, else its first member', async () => {
    const fake = world();
    fake.drive({
      id: 'd-two',
      name: 'Two',
      members: [
        { email: EVE, role: 'organizer' },
        { email: DAVE, role: 'reader' },
        { email: ALICE, role: 'writer' },
      ],
    });
    const feeds = await resolveFeeds(sessionOf(fake), [driveScope('d-eng'), driveScope('d-two')]);
    expect(feeds.map((f) => [f.key, f.actAs, f.driveId])).toEqual([
      ['drive:d-eng', BOB, 'd-eng'],
      ['drive:d-two', DAVE, 'd-two'],
    ]);
    expect(fake.subjects()).not.toContain(EVE);
  });

  it('skips a folder whose owner is outside the Workspace and mints no token for them', async () => {
    const fake = world();
    const session = sessionOf(fake);
    expect(await resolveFeeds(session, [folderScope('f-eve')])).toEqual([]);
    expect(fake.subjects()).toEqual([ADMIN]);
    expect(session.allowed.has(EVE)).toBe(false);
  });

  it('allows only confirmed people: a subject outside the call set throws', async () => {
    const fake = world();
    const session = sessionOf(fake);
    await resolveFeeds(session, [folderScope('f-alice'), personScope(DAVE)]);
    expect([...session.allowed].sort()).toEqual([ADMIN, ALICE]);
    await expect(tokenFor(session, DAVE)).rejects.toThrow(/not one the call may act as/);
  });

  it('a shared drive with nobody in the Workspace is no longer reachable (BR3.5)', async () => {
    const fake = world();
    fake.drive({ id: 'd-out', name: 'Out', members: [{ email: EVE, role: 'organizer' }] });
    await expect(resolveFeeds(sessionOf(fake), [driveScope('d-out')])).rejects.toMatchObject({
      code: 'not-supported',
      message: 'a chosen scope is no longer reachable: drive:d-out',
    });
  });

  it('refuses more than 40 feeds as not-supported (BR3.4)', async () => {
    const fake = world();
    const scopes = Array.from({ length: MAX_FEEDS + 1 }, (_, i) => {
      fake.drive({
        id: `d-${i}`,
        name: `Drive ${i}`,
        members: [{ email: BOB, role: 'organizer' }],
      });
      return driveScope(`d-${i}`);
    });
    await expect(resolveFeeds(sessionOf(fake), scopes)).rejects.toMatchObject({
      code: 'not-supported',
      message: 'the chosen folders have more than 40 owners and shared drives; choose fewer',
    });
  });
});
