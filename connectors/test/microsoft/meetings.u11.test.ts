import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ScopeSelection } from '../../src/contract.ts';
import { decodeCursor } from '../../src/microsoft/cursor.ts';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import type { FakeMicrosoft } from './fake-microsoft.ts';
import {
  DAY,
  HOUR,
  NOW,
  ago,
  credentials,
  ctxOf,
  groupScope,
  personScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createMicrosoftConnector();
const list = (
  fake: FakeMicrosoft,
  scopes: ScopeSelection[],
  cursor: string | null,
  pageSize = 100,
) => connector.listChanges({ credentials: credentials(), scopes, cursor, pageSize }, ctxOf(fake));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );
const vtt = '<v Someone>Hi.</v>';

/** The transcript pass (W6; BR3.7, BR3.9, BR1.3). */
describe('transcript pass', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('organisers are chosen people plus enabled transitive members of chosen groups, deduplicated and sorted', async () => {
    const fake = world();
    await list(fake, [groupScope('g-team'), personScope('u-bob')], null);
    const organisers = fake
      .graphRequests()
      .filter((r) => r.path.includes('getAllTranscripts'))
      .map((r) => r.path.split('/')[3]);
    // alice and bob (bob through the nested group too, once); carol is disabled.
    expect(organisers).toEqual(['u-alice', 'u-bob']);
  });

  it('reports transcripts created since meetSince minus 24 hours once, via meetSeen', async () => {
    const fake = world();
    const scopes = [personScope('u-alice')];
    const first = await list(fake, scopes, null);
    expect(first.changes).toEqual([
      { type: 'upsert', externalId: 'meet:u-alice:meet-1:tr-1', scopeId: 'person:u-alice' },
    ]);
    const cursor = decodeCursor(first.nextCursor)!;
    expect(cursor.meetSince).toBe(NOW.toISOString());
    expect(cursor.meetSeen).toHaveLength(1);
    const request = fake.graphRequests().find((r) => r.path.includes('getAllTranscripts'))!;
    expect(request.path).toContain(
      `startDateTime=${new Date(NOW.getTime() - 31 * DAY).toISOString()}`,
    );

    vi.setSystemTime(NOW.getTime() + HOUR);
    expect((await list(fake, scopes, first.nextCursor)).changes).toEqual([]);
    fake.meetings[0]!.transcripts.push({
      id: 'tr-2',
      createdDateTime: new Date().toISOString(),
      vtt,
    });
    expect((await list(fake, scopes, first.nextCursor)).changes).toEqual([
      { type: 'upsert', externalId: 'meet:u-alice:meet-1:tr-2', scopeId: 'person:u-alice' },
    ]);
  });

  it('an organiser answering 403 or 404 is skipped; every organiser refused gives the access-policy message', async () => {
    const fake = world();
    const page = await list(fake, [personScope('u-alice'), personScope('u-dave')], null);
    expect(page.changes).toHaveLength(1);
    const refused = world();
    clearTokenCache();
    expect(await failure(list(refused, [personScope('u-dave')], null))).toMatchObject({
      code: 'not-supported',
      message: 'the Teams application access policy does not allow this app to read meetings',
    });
  });

  it('a person or group that no longer exists is not-supported naming the scope', async () => {
    const fake = world();
    expect(await failure(list(fake, [personScope('u-gone')], null))).toMatchObject({
      message: 'a chosen scope is no longer reachable: person:u-gone',
    });
    expect(await failure(list(fake, [groupScope('g-gone')], null))).toMatchObject({
      message: 'a chosen scope is no longer reachable: group:g-gone',
    });
  });

  it('a tenant that does not allow transcript access gives its own message', async () => {
    const fake = world();
    fake.transcriptsDisabled = true;
    expect(await failure(list(fake, [personScope('u-alice')], null))).toMatchObject({
      message: 'the tenant does not allow apps to read meeting transcripts',
    });
  });

  it('a long organiser list pages through meetPosition, dropping nobody', async () => {
    const fake = world();
    const members = Array.from({ length: 30 }, (_, n) => `u-m${String(n).padStart(2, '0')}`);
    for (const id of members) {
      fake.user({ id, displayName: id, mail: `${id}@contoso-test.example` });
      fake.meeting({
        id: `meet-${id}`,
        organiserId: id,
        startDateTime: ago(2 * HOUR),
        transcripts: [{ id: `tr-${id}`, createdDateTime: ago(HOUR), vtt }],
      });
    }
    fake.group({ id: 'g-big', displayName: 'Big', members });
    const all: Change[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const page = await list(fake, [groupScope('g-big')], cursor, 7);
      expect(page.changes.length).toBeLessThanOrEqual(7);
      all.push(...page.changes);
      cursor = page.nextCursor;
      pages += 1;
      if (pages === 1) expect(decodeCursor(cursor)!.meetPosition).toBeGreaterThan(0);
      if (!page.hasMore || pages > 20) break;
    }
    expect(new Set(all.map((c) => c.externalId)).size).toBe(30);
  });
});
