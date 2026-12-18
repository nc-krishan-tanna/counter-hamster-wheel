import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDedupe } from '../src/dedupe.ts';
import { createKeyStore, type Lookup } from '../src/keys.ts';
import type { Link } from '../src/types.ts';
import { verifySlack } from '../src/verify/slack.ts';
import { verifyTeams, type TeamsValidator } from '../src/verify/teams.ts';
import { slackHeaders } from './helpers.ts';

const slackLink = (team: string, secret = 'secret-a'): Link => ({
  chatWorkspaceId: `link-${team}`,
  externalWorkspaceId: team,
  credentials: { botToken: `xoxb-${team}`, signingSecret: secret },
});
const body = (o: object) => JSON.stringify(o);

/** Step 6 (SD1 to SD3, BR1.1, BR1.3, BR5.4, BR5.5): signature checks and organisation lookup. */
describe('slack signature check', () => {
  const now = Date.now();
  const check = (
    raw: string,
    o: { secret?: string; at?: number; links?: Link[]; kind?: 'events' | 'interactions' } = {},
  ) =>
    verifySlack({
      kind: o.kind ?? 'events',
      links: o.links ?? [slackLink('T1')],
      headers: slackHeaders(raw, o.secret ?? 'secret-a', o.at ?? now),
      rawBody: Buffer.from(raw),
      nowMs: now,
    });

  it('accepts a matching secret within 5 minutes and returns the link of the body team_id', () => {
    const raw = body({ type: 'event_callback', team_id: 'T1', event_id: 'E1', event: {} });
    expect(check(raw)).toMatchObject({
      ok: true,
      kind: 'event',
      link: { externalWorkspaceId: 'T1' },
    });
    expect(check(raw, { at: now - 299_000 })).toMatchObject({ ok: true });
  });

  it('refuses a wrong secret, an old or future timestamp and missing headers with the same answer', () => {
    const raw = body({ type: 'event_callback', team_id: 'T1', event_id: 'E1' });
    for (const verdict of [
      check(raw, { secret: 'other' }),
      check(raw, { at: now - 301_000 }),
      check(raw, { at: now + 301_000 }),
      verifySlack({
        kind: 'events',
        links: [slackLink('T1')],
        headers: {},
        rawBody: Buffer.from(raw),
        nowMs: now,
      }),
    ])
      expect(verdict).toMatchObject({ ok: false });
  });

  it('fails closed for a link with no signing secret, even for a signature made with an empty key (R-01)', () => {
    const raw = body({ type: 'event_callback', team_id: 'T1', event_id: 'E1', event: {} });
    const noSecret: Link = {
      chatWorkspaceId: 'link-T1',
      externalWorkspaceId: 'T1',
      credentials: { botToken: 'xoxb-T1' },
    };
    for (const secret of ['', undefined])
      expect(
        check(raw, {
          secret: '',
          links: [secret === undefined ? noSecret : slackLink('T1', '')],
        }),
      ).toMatchObject({ ok: false, reason: 'signature' });
  });

  it('refuses an event whose team_id is not the link that matched the signature', () => {
    const raw = body({ type: 'event_callback', team_id: 'T-OTHER', event_id: 'E2' });
    expect(check(raw)).toMatchObject({ ok: false, reason: 'workspace' });
  });

  it('with two links sharing a secret picks the one whose team_id matches', () => {
    const links = [slackLink('T1'), slackLink('T2')];
    const raw = body({ type: 'event_callback', team_id: 'T2', event_id: 'E3' });
    expect(check(raw, { links })).toMatchObject({ ok: true, link: { externalWorkspaceId: 'T2' } });
  });

  it('answers url_verification on the signature alone', () => {
    const raw = body({ type: 'url_verification', challenge: 'abc123' });
    expect(check(raw)).toEqual({ ok: true, kind: 'url_verification', challenge: 'abc123' });
    expect(check(raw, { secret: 'wrong' })).toMatchObject({ ok: false });
  });

  it('reads a button click from the payload field and checks team.id', () => {
    const raw = `payload=${encodeURIComponent(body({ type: 'block_actions', team: { id: 'T1' }, user: { id: 'U1' } }))}`;
    const verdict = check(raw, { kind: 'interactions' });
    expect(verdict).toMatchObject({
      ok: true,
      kind: 'interaction',
      payload: { user: { id: 'U1' } },
    });
    const other = `payload=${encodeURIComponent(body({ type: 'block_actions', team: { id: 'T9' } }))}`;
    expect(check(other, { kind: 'interactions' })).toMatchObject({ ok: false });
  });
});

describe('teams token check', () => {
  const link: Link = {
    chatWorkspaceId: 'link-teams',
    externalWorkspaceId: 'tenant-1',
    credentials: { appId: 'app-1', appPassword: 'pw' },
  };
  const activity = (o: object = {}) => ({
    id: 'A1',
    type: 'message',
    serviceUrl: 'https://smba.trafficmanager.net/emea/',
    channelData: { tenant: { id: 'tenant-1' } },
    ...o,
  });
  const ok: TeamsValidator = async () => ({ serviceUrl: 'https://smba.trafficmanager.net/emea/' });

  it('chooses the link by tenant and accepts a valid token with the matching service address', async () => {
    const seen: string[] = [];
    const verdict = await verifyTeams({
      links: [link],
      authHeader: 'Bearer t',
      activity: activity(),
      validate: async (l) => (seen.push(l.chatWorkspaceId), { serviceUrl: activity().serviceUrl }),
      allowTestHosts: false,
    });
    expect(verdict).toMatchObject({ ok: true, link: { chatWorkspaceId: 'link-teams' } });
    expect(seen).toEqual(['link-teams']);
  });

  it('fails closed for a link missing its app id or password, without asking the validator (R-01)', async () => {
    let asked = 0;
    const verdict = await verifyTeams({
      links: [{ ...link, credentials: { appId: 'app' } }],
      authHeader: 'Bearer t',
      activity: activity(),
      validate: async () => (asked++, { serviceUrl: activity().serviceUrl }),
      allowTestHosts: false,
    });
    expect(verdict).toMatchObject({ ok: false });
    expect(asked).toBe(0);
  });

  it('refuses an unknown tenant, a rejected token, a non-https or mismatched service address', async () => {
    const run = (a: object, validate: TeamsValidator = ok, allowTestHosts = false) =>
      verifyTeams({
        links: [link],
        authHeader: 'Bearer t',
        activity: activity(a),
        validate,
        allowTestHosts,
      });
    expect(await run({ channelData: { tenant: { id: 'other' } } })).toMatchObject({ ok: false });
    expect(
      await run({}, async () => {
        throw new Error('bad token');
      }),
    ).toMatchObject({ ok: false });
    expect(await run({ serviceUrl: 'http://smba.trafficmanager.net/emea/' })).toMatchObject({
      ok: false,
    });
    expect(await run({ serviceUrl: 'https://evil.example/' })).toMatchObject({ ok: false });
    expect(
      await run({}, async () => ({ serviceUrl: 'https://smba.trafficmanager.net/other/' })),
    ).toMatchObject({ ok: false });
    expect(
      await verifyTeams({
        links: [link],
        authHeader: '',
        activity: activity(),
        validate: ok,
        allowTestHosts: false,
      }),
    ).toMatchObject({ ok: false });
  });

  it('allows an http stand-in service address only with test hosts on', async () => {
    const a = activity({ serviceUrl: 'http://127.0.0.1:9999/' });
    const validate: TeamsValidator = async () => ({ serviceUrl: 'http://127.0.0.1:9999/' });
    expect(
      await verifyTeams({
        links: [link],
        authHeader: 'Bearer t',
        activity: a,
        validate,
        allowTestHosts: true,
      }),
    ).toMatchObject({ ok: true });
    expect(
      await verifyTeams({
        links: [link],
        authHeader: 'Bearer t',
        activity: a,
        validate,
        allowTestHosts: false,
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('duplicate events', () => {
  afterEach(() => vi.useRealTimers());
  it('drops an event id seen in the last 10 minutes and accepts it after', () => {
    vi.useFakeTimers();
    const dedupe = createDedupe({ now: () => Date.now() });
    expect(dedupe.seen('slack:E1')).toBe(false);
    expect(dedupe.seen('slack:E1')).toBe(true);
    expect(dedupe.seen('teams:E1')).toBe(false);
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(dedupe.seen('slack:E1')).toBe(false);
  });
});

describe('key store', () => {
  let t = 1_000_000;
  const now = () => t;
  beforeEach(() => {
    t = 1_000_000;
  });
  const org = (id: string) => ({ organisationId: id, status: 'active', links: [slackLink('T1')] });

  it('looks up once, then serves from memory for 5 minutes', async () => {
    const lookup = vi.fn<Lookup>(async () => org('o1'));
    const store = createKeyStore({ lookup, now });
    expect((await store.get('acme', 'slack'))?.organisationId).toBe('o1');
    await store.get('acme', 'slack');
    expect(lookup).toHaveBeenCalledTimes(1);
    t += 5 * 60_000 + 1;
    await store.get('acme', 'slack');
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('remembers an unknown address for 1 minute only, bounded at 10,000 addresses', async () => {
    const lookup = vi.fn<Lookup>(async () => null);
    const store = createKeyStore({ lookup, now, maxLookupsPerMinute: 1_000_000 });
    expect(await store.get('ghost', 'slack')).toBeNull();
    expect(await store.get('ghost', 'slack')).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
    t += 60_001;
    await store.get('ghost', 'slack');
    expect(lookup).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 10_050; i++) await store.get(`unknown-${i}`, 'slack');
    expect(store.negativeSize()).toBeLessThanOrEqual(10_000);
  });

  it('caps uncached lookups at 600 a minute and refuses the rest without calling the api', async () => {
    const lookup = vi.fn<Lookup>(async () => null);
    const store = createKeyStore({ lookup, now });
    for (let i = 0; i < 650; i++) await store.get(`a-${i}`, 'slack');
    expect(lookup).toHaveBeenCalledTimes(600);
    t += 60_001;
    await store.get('fresh', 'slack');
    expect(lookup).toHaveBeenCalledTimes(601);
  });

  it('keeps an organisation address cached when the api is down, but refuses a new one', async () => {
    let up = true;
    const lookup = vi.fn<Lookup>(async () => {
      if (!up) throw new Error('api down');
      return org('o1');
    });
    const store = createKeyStore({ lookup, now });
    await store.get('acme', 'slack');
    up = false;
    expect((await store.get('acme', 'slack'))?.organisationId).toBe('o1');
    await expect(store.get('other', 'slack')).rejects.toThrow('api down');
  });
});
