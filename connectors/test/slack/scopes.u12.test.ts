import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSlackConnector } from '../../src/slack/index.ts';
import { credentials, ctxOf, useFakeClock, world } from './helpers.ts';

const connector = createSlackConnector();

/** describeScopes (W2; AC1.3.2, BR2.1, NFR4.14, NFR6.10). */
describe('describeScopes', () => {
  afterEach(() => vi.useRealTimers());

  it('asks only for public and private channels, archived ones left out', async () => {
    const fake = world();
    await connector.describeScopes(credentials(), ctxOf(fake));
    expect(fake.methods()).toEqual(['conversations.list']);
    for (const r of fake.calls('conversations.list')) {
      expect(r.form.types).toBe('public_channel,private_channel');
      expect(r.form.exclude_archived).toBe('true');
    }
  });

  it('labels channels, marking private and shared ones, sorted by label', async () => {
    const fake = world();
    expect(await connector.describeScopes(credentials(), ctxOf(fake))).toEqual([
      { scopeId: 'channel:C0GENERAL1', kind: 'channel', label: '#general' },
      { scopeId: 'channel:G0PRIVATE1', kind: 'channel', label: '#hr-private (private)' },
      {
        scopeId: 'channel:C0SHARED01',
        kind: 'channel',
        label: '#partners (shared with other companies)',
      },
      { scopeId: 'channel:C0RANDOM01', kind: 'channel', label: '#random' },
    ]);
  });

  it('never offers or requests direct messages', async () => {
    const fake = world();
    const options = await connector.describeScopes(credentials(), ctxOf(fake));
    expect(options.some((o) => o.scopeId.includes('D0DIRECT01'))).toBe(false);
    for (const r of fake.requests) expect(r.form.types ?? '').not.toMatch(/\bim\b|mpim/);
  });

  it('cuts a label at 200 characters', async () => {
    const fake = world();
    fake.channel({
      id: 'C0LONGNAME',
      name: 'l'.repeat(250),
      isPrivate: true,
      isShared: true,
      messages: [],
    });
    const option = (await connector.describeScopes(credentials(), ctxOf(fake))).find((o) =>
      o.scopeId.endsWith('C0LONGNAME'),
    );
    expect(option!.label).toHaveLength(200);
    expect(option!.label.startsWith('#lll')).toBe(true);
  });

  it('pages through next_cursor and returns at most 2,000', async () => {
    const fake = world();
    fake.pageLimit = 500;
    for (let i = 0; i < 2_001; i += 1)
      fake.channel({
        id: `C0N${String(i).padStart(5, '0')}`,
        name: `n-${String(i).padStart(5, '0')}`,
        messages: [],
      });
    const options = await connector.describeScopes(credentials(), ctxOf(fake));
    expect(options).toHaveLength(2_000);
    expect(fake.calls('conversations.list').length).toBeGreaterThan(1);
    expect(fake.calls('conversations.list')[1]!.form.cursor).toBeTruthy();
  });

  it('stops at 25 seconds on the fake clock and returns what it has', async () => {
    useFakeClock();
    const fake = world();
    for (let i = 0; i < 6; i += 1)
      fake.channel({ id: `C0EXTRA${i}`, name: `extra-${i}`, messages: [] });
    fake.pageLimit = 2;
    fake.tickMs = 10_000;
    const options = await connector.describeScopes(credentials(), ctxOf(fake));
    // 10 channels in 5 pages; the clock passes 25 seconds during the third.
    expect(fake.calls('conversations.list')).toHaveLength(3);
    expect(options).toHaveLength(6);
  });
});
