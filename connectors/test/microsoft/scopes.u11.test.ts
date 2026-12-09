import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScopeOption } from '../../src/contract.ts';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { MAX_OPTIONS_PER_KIND } from '../../src/microsoft/scopes.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import { credentials, ctxOf, useFakeClock, world } from './helpers.ts';

const connector = createMicrosoftConnector();
const ofKind = (options: ScopeOption[], kind: string) => options.filter((o) => o.kind === kind);

/** describeScopes (W2; AC1.2.2, BR2.1 to BR2.3 as narrowed by Q2 A, NFR4.13). */
describe('describeScopes', () => {
  beforeEach(() => clearTokenCache());
  afterEach(() => vi.useRealTimers());

  it('folder options: sites, their libraries, folders three levels deep labelled by path, then OneDrives and their top folders', async () => {
    const fake = world();
    fake.item({
      id: 'f-l2',
      driveId: 'd-docs',
      name: 'Deep',
      kind: 'folder',
      parentId: 'f-hr-sub',
    });
    fake.item({ id: 'f-l4', driveId: 'd-docs', name: 'Deeper', kind: 'folder', parentId: 'f-l2' });
    const folders = ofKind(await connector.describeScopes(credentials(), ctxOf(fake)), 'folder');
    expect(folders.map((o) => [o.scopeId, o.label])).toEqual([
      ['site:s-pol', 'Site: Policies'],
      ['library:d-archive', 'Policies / Archive'],
      ['library:d-docs', 'Policies / Documents'],
      ['folder:d-docs:f-hr', 'Policies / Documents / HR'],
      ['folder:d-docs:f-hr-sub', 'Policies / Documents / HR / Contracts'],
      ['folder:d-docs:f-l2', 'Policies / Documents / HR / Contracts / Deep'],
      ['folder:d-docs:f-legal', 'Policies / Documents / Legal'],
      ['onedrive:d-od-alice', 'OneDrive: Alice Generated alice@contoso-test.example'],
      ['folder:d-od-alice:f-notes', 'OneDrive: Alice Generated / Notes'],
      ['onedrive:d-od-bob', 'OneDrive: Bob Generated bob@contoso-test.example'],
    ]);
    expect(folders.map((o) => o.scopeId)).not.toContain('folder:d-docs:f-l4');
  });

  it('channel options: team channels, then group chats found through active users, each once, never one-to-one or meeting chats', async () => {
    const fake = world();
    const options = await connector.describeScopes(credentials(), ctxOf(fake));
    expect(ofKind(options, 'channel').map((o) => [o.scopeId, o.label])).toEqual([
      ['channel:t-eng:c-gen', 'Engineering / General'],
      ['channel:t-eng:c-design', 'Engineering / Design'],
      ['chat:chat-plan', 'Group chat: Planning'],
      ['chat:chat-untitled', 'Group chat: Alice Generated, Bob Generated, Carol Generated'],
    ]);
    const chatRequests = fake.graphRequests().filter((r) => r.path.endsWith('/chats'));
    expect(chatRequests.every((r) => r.url.includes('chatType+eq+%27group%27'))).toBe(true);
    expect(fake.requests.some((r) => r.path.includes('chat-11'))).toBe(false);
  });

  it('meeting options are groups then people only: no channel meetings (Q2 A)', async () => {
    const fake = world();
    const meetings = ofKind(await connector.describeScopes(credentials(), ctxOf(fake)), 'meeting');
    expect(meetings.map((o) => [o.scopeId, o.label])).toEqual([
      ['group:g-sub', 'Group: Sub'],
      ['group:g-team', 'Group: Team'],
      ['person:u-alice', 'Alice Generated alice@contoso-test.example'],
      ['person:u-bob', 'Bob Generated bob@contoso-test.example'],
      ['person:u-dave', 'Dave Generated dave@contoso-test.example'],
    ]);
    expect(meetings.some((o) => o.scopeId.startsWith('channelmeetings:'))).toBe(false);
  });

  it(`cuts each kind at ${MAX_OPTIONS_PER_KIND} and labels at 200 characters`, async () => {
    const fake = world();
    for (let n = 0; n < 2_001; n += 1)
      fake.group({
        id: `g-many-${String(n).padStart(4, '0')}`,
        displayName: `G${'x'.repeat(250)}`,
        members: [],
      });
    const meetings = ofKind(await connector.describeScopes(credentials(), ctxOf(fake)), 'meeting');
    expect(meetings).toHaveLength(MAX_OPTIONS_PER_KIND);
    expect(Math.max(...meetings.map((o) => o.label.length))).toBe(200);
  });

  it('stops collecting group chats at 20 seconds and the whole call at 25 seconds, returning what it has', async () => {
    useFakeClock();
    const fake = world();
    fake.slowed.push({ match: /\/chats$/, ms: 21_000 });
    const options = await connector.describeScopes(credentials(), ctxOf(fake));
    // The first user's chats arrive after the 20-second mark: no more chat lookups.
    expect(fake.graphRequests().filter((r) => r.path.endsWith('/chats'))).toHaveLength(1);
    expect(ofKind(options, 'channel').length).toBeGreaterThanOrEqual(2);

    vi.useRealTimers();
    useFakeClock();
    clearTokenCache();
    const slow = world();
    slow.slowed.push({ match: /\/root\/children$/, ms: 26_000 });
    const partial = await connector.describeScopes(credentials(), ctxOf(slow));
    expect(ofKind(partial, 'folder').length).toBeGreaterThan(0);
    expect(slow.graphRequests().some((r) => r.path.endsWith('/teams'))).toBe(false);
  });
});
