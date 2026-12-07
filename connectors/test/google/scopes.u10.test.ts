import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGoogleConnector } from '../../src/google/index.ts';
import { MAX_OPTIONS, SCOPES_TIME_LIMIT_MS } from '../../src/google/scopes.ts';
import { clearTokenCache } from '../../src/google/token.ts';
import { MIME } from './fake-google.ts';
import {
  ADMIN,
  ALICE,
  BOB,
  DAVE,
  NOW,
  at,
  credentials,
  ctxOf,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createGoogleConnector();
const describeScopes = (fake: ReturnType<typeof world>) =>
  connector.describeScopes(credentials(), ctxOf(fake));

/** W2 describeScopes (AC1.1.2, BR2.1, BR2.2, NFR4.12). */
describe('describeScopes', () => {
  beforeEach(() => clearTokenCache());
  afterEach(() => vi.useRealTimers());

  it('lists shared drives first, then visible folders with Workspace owners, labelled by path', async () => {
    const options = await describeScopes(world());
    expect(options.filter((o) => o.kind === 'folder')).toEqual([
      { scopeId: 'drive:d-eng', kind: 'folder', label: 'Shared drive: Engineering' },
      { scopeId: 'folder:f-alice', kind: 'folder', label: 'Alice notes' },
      { scopeId: 'folder:f-alice-sub', kind: 'folder', label: 'Alice notes / Sub' },
      { scopeId: 'folder:f-bob', kind: 'folder', label: 'Bob folder' },
      { scopeId: 'folder:f-policies', kind: 'folder', label: 'Policies' },
    ]);
  });

  it('lists groups, then active people, as meeting options', async () => {
    const options = await describeScopes(world());
    expect(options.filter((o) => o.kind === 'meeting')).toEqual([
      { scopeId: `group:${at('team')}`, kind: 'meeting', label: `Group: Team ${at('team')}` },
      { scopeId: `group:${at('sub')}`, kind: 'meeting', label: `Group: Sub ${at('sub')}` },
      { scopeId: `person:${ADMIN}`, kind: 'meeting', label: `Generated Admin ${ADMIN}` },
      { scopeId: `person:${ALICE}`, kind: 'meeting', label: `Alice Generated ${ALICE}` },
      { scopeId: `person:${BOB}`, kind: 'meeting', label: `Bob Generated ${BOB}` },
      { scopeId: `person:${DAVE}`, kind: 'meeting', label: `Dave Generated ${DAVE}` },
    ]);
  });

  it('cuts each kind at 2,000 options and every label at 200 characters', async () => {
    const fake = world();
    for (let i = 0; i < MAX_OPTIONS + 1; i += 1) {
      fake.file({
        id: `many-${i}`,
        name: `Folder ${String(i).padStart(4, '0')} ${'x'.repeat(250)}`,
        mimeType: MIME.folder,
        owner: ADMIN,
      });
      fake.user({ email: `person-${i}@example-one.test`, name: `Person ${i}` });
    }
    const options = await describeScopes(fake);
    expect(options.filter((o) => o.kind === 'folder')).toHaveLength(MAX_OPTIONS);
    expect(options.filter((o) => o.kind === 'meeting')).toHaveLength(MAX_OPTIONS);
    expect(Math.max(...options.map((o) => o.label.length))).toBe(200);
  }, 30_000);

  it('stops at 25 seconds on the fake clock and returns what it has', async () => {
    useFakeClock();
    const fake = world();
    fake.tickMs = 9_000;
    const options = await describeScopes(fake);
    expect(options.length).toBeGreaterThan(0);
    expect(options.some((o) => o.kind === 'meeting')).toBe(false);
    // No request starts after the limit (each request moves the clock 9 seconds).
    expect(fake.requests.length).toBeLessThanOrEqual(Math.ceil(SCOPES_TIME_LIMIT_MS / 9_000) + 1);
    expect(Date.now() - NOW.getTime()).toBeLessThan(SCOPES_TIME_LIMIT_MS + 9_000 * 2);
  });
});
