import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ScopeSelection } from '../../src/contract.ts';
import { decodeCursor } from '../../src/google/cursor.ts';
import { createGoogleConnector } from '../../src/google/index.ts';
import { clearTokenCache } from '../../src/google/token.ts';
import { MIME } from './fake-google.ts';
import {
  ALICE,
  BOB,
  CAROL,
  DAVE,
  EVE,
  NOW,
  at,
  credentials,
  ctxOf,
  groupScope,
  personScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createGoogleConnector();
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const SCOPES = [personScope(ALICE), groupScope(at('team'))];

const list = (
  fake: ReturnType<typeof world>,
  cursor: string | null,
  scopes: ScopeSelection[] = SCOPES,
  pageSize = 100,
) => connector.listChanges({ credentials: credentials(), scopes, cursor, pageSize }, ctxOf(fake));

function transcript(
  fake: ReturnType<typeof world>,
  organiser: string,
  n: number,
  state = 'FILE_GENERATED',
  ended = daysAgo(1),
) {
  fake.file({
    id: `t-doc-${n}`,
    name: `Transcript ${n}`,
    mimeType: MIME.doc,
    owner: organiser,
    text: `Spoken ${n}`,
  });
  fake.meeting({
    id: `m-${n}`,
    organiser,
    endTime: ended,
    transcripts: [
      { id: `t-${n}`, state, ...(state === 'FILE_GENERATED' ? { documentId: `t-doc-${n}` } : {}) },
    ],
  });
}

/** W5 (BR3.6, BR3.7, NFR1.2). */
describe('listChanges: Meet transcripts', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('reads organisers from chosen people and groups (nested, deduplicated) and reports saved transcripts once', async () => {
    const fake = world();
    transcript(fake, ALICE, 1);
    transcript(fake, BOB, 2, 'STARTED');
    transcript(fake, DAVE, 3);
    transcript(fake, ALICE, 4, 'FILE_GENERATED', daysAgo(40));
    const page = await list(fake, null);
    expect(page.changes).toEqual<Change[]>([
      { type: 'upsert', externalId: `meet:${ALICE}:t-doc-1`, scopeId: `person:${ALICE}` },
      { type: 'upsert', externalId: `meet:${DAVE}:t-doc-3`, scopeId: `group:${at('team')}` },
    ]);
    expect(page.hasMore).toBe(false);
    // The Meet calls were made as each organiser; eve (outside the Workspace) never got a token.
    const meetSubjects = fake.requests
      .filter((r) => r.path === '/v2/conferenceRecords')
      .map((r) => r.subject);
    expect(meetSubjects).toEqual([ALICE, BOB, DAVE]);
    expect(fake.subjects()).not.toContain(EVE);
    const cursor = decodeCursor(page.nextCursor)!;
    expect(cursor.phase).toBe('incremental');
    expect(cursor.meetSince).toBe(NOW.toISOString());
    expect(cursor.meetPosition).toBeUndefined();
  });

  it('reports a transcript not yet generated on a later check, and never one twice', async () => {
    const fake = world();
    transcript(fake, ALICE, 1);
    transcript(fake, BOB, 2, 'STARTED');
    const first = await list(fake, null);
    expect(first.changes.map((c) => c.externalId)).toEqual([`meet:${ALICE}:t-doc-1`]);
    fake.file({
      id: 't-doc-2',
      name: 'Transcript 2',
      mimeType: MIME.doc,
      owner: BOB,
      text: 'Spoken 2',
    });
    fake.meetings.find((m) => m.id === 'm-2')!.transcripts = [
      { id: 't-2', state: 'FILE_GENERATED', documentId: 't-doc-2' },
    ];
    vi.setSystemTime(NOW.getTime() + 120_000);
    const second = await list(fake, first.nextCursor);
    expect(second.changes).toEqual([
      { type: 'upsert', externalId: `meet:${BOB}:t-doc-2`, scopeId: `group:${at('team')}` },
    ]);
    // The search looks back a day before the last pass.
    const filter = new URL(
      fake.requests.filter((r) => r.path === '/v2/conferenceRecords').at(-1)!.url,
    ).searchParams.get('filter');
    expect(filter).toBe(`end_time>="${new Date(NOW.getTime() - 86_400_000).toISOString()}"`);
  });

  it('skips a suspended organiser and one Meet refuses, without failing the check', async () => {
    const fake = world();
    fake.groups.get(at('team'))!.members.push(CAROL);
    fake.users.get(BOB)!.noMeet = true;
    transcript(fake, DAVE, 3);
    const page = await list(fake, null);
    expect(page.changes.map((c) => c.externalId)).toEqual([`meet:${DAVE}:t-doc-3`]);
    expect(fake.subjects()).not.toContain(CAROL);
  });

  it('pages a long organiser list through meetPosition, dropping no one', async () => {
    const fake = world();
    const people = Array.from({ length: 30 }, (_, i) => at(`p${String(i).padStart(2, '0')}`));
    fake.group({ email: at('big'), name: 'Big', members: people });
    people.forEach((p, i) => {
      fake.user({ email: p, name: `P ${i}` });
      transcript(fake, p, 100 + i);
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let calls = 0; calls < 20; calls += 1) {
      const page = await list(fake, cursor, [groupScope(at('big'))], 7);
      seen.push(...page.changes.map((c) => c.externalId));
      expect(page.changes.length).toBeLessThanOrEqual(7);
      cursor = page.nextCursor;
      if (!page.hasMore) break;
      expect(decodeCursor(cursor)!.meetPosition).toBeGreaterThan(0);
    }
    expect(seen.sort()).toEqual(people.map((p, i) => `meet:${p}:t-doc-${100 + i}`).sort());
  });
});
