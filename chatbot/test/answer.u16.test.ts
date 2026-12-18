import { afterEach, describe, expect, it } from 'vitest';
import { createQueue } from '../src/queue.ts';
import { sleep } from './helpers.ts';
import {
  daysAgo,
  result,
  rig,
  slackChannel,
  slackDm,
  slackText,
  status,
  teamsChannel,
  teamsDm,
  teamsText,
  type Rig,
} from './rig.ts';

let r: Rig;
afterEach(() => r.close());

const posts = () => r.slackPosts();

/** Step 7 (BR1 to BR4, PD1, PD2, RD1): the two-step answer through stand-in api and platforms. */
describe('two-step answers', () => {
  it('posts the closest item with owner, last reviewed and link, then the AI answer under it (AC4.2.1)', async () => {
    r = await rig();
    expect(await r.flow.run(slackDm('How much discount can I give?'))).toBe('answered');
    const [one, two] = posts();
    expect(one).toMatchObject({ channel: 'D1' });
    expect(slackText(one!)).toEqual([
      'Closest approved item',
      '"Discounts above 15% need finance approval."',
      'Owner: Priya - reviewed 12 days ago',
      'Open in Context Engine (https://acme.example/#/items/item-1)',
    ]);
    expect(slackText(two!)).toEqual([
      'AI-written answer',
      'Discounts over 15% need sign-off from finance.',
      'Sources: Discount policy (Priya)',
      'Open (https://acme.example/#/items/item-1)',
    ]);
    // Every api call is made as the matched person (BR2.5).
    for (const c of r.api.to('/v1/'))
      expect(c.headers['x-acting-chat-identity']).toBe('slack:T1:U1');
    expect(r.api.to('/v1/query/search')[0]!.url).toContain('limit=3');
  });

  it('adds the stale note after a stale item and nothing after a fresh one (AC4.5.1, AC4.5.2)', async () => {
    r = await rig({
      search: () => ({ results: [result({ freshness: 'stale', lastReviewedAt: daysAgo(120) })] }),
    });
    await r.flow.run(slackDm('discounts?'));
    expect(slackText(posts()[0]!)).toContain(
      'Note: last reviewed 120 days ago; it may be out of date.',
    );
    await r.close();
    r = await rig();
    await r.flow.run(slackDm('discounts?'));
    expect(slackText(posts()[0]!).join(' ')).not.toContain('Note:');
  });

  it('cuts the item text at a word within 300 characters', async () => {
    r = await rig({ item: () => ({ content: `${'word '.repeat(100)}end` }) });
    await r.flow.run(slackDm('long?'));
    const quote = slackText(posts()[0]!)[1]!;
    expect(quote.length).toBeLessThanOrEqual(305);
    expect(quote).toMatch(/word…"$/);
  });

  it('says nothing matches and offers the gap buttons when search finds nothing, skipping step 2 (AC4.4.1)', async () => {
    r = await rig({ search: () => ({ results: [] }) });
    expect(await r.flow.run(slackDm('unheard of?'))).toBe('no-match');
    expect(posts()).toHaveLength(1);
    expect(slackText(posts()[0]!)).toContain('Nothing approved matches.');
    const buttons = (
      posts()[0]!.blocks as {
        type: string;
        elements?: { text: { text: string }; value?: string }[];
      }[]
    ).find((b) => b.type === 'actions')!;
    expect(buttons.elements!.map((e) => e.text.text)).toEqual(['Raise a gap', 'No thanks']);
    expect(JSON.parse(buttons.elements![0]!.value!)).toEqual({ q: 'unheard of?', u: 'U1' });
    expect(r.api.to('/v1/query/answers')).toHaveLength(0);
  });

  it('after a no-match answer offers the gap; after unavailable posts nothing more', async () => {
    r = await rig({
      answers: () => ({
        status: 'no-match',
        citations: [],
        results: [result()],
        gapOffer: { question: 'q' },
      }),
    });
    expect(await r.flow.run(slackDm('q'))).toBe('no-match');
    expect(posts()).toHaveLength(2);
    expect(slackText(posts()[1]!)).toContain('None of these answers it.');
    await r.close();
    r = await rig({
      answers: () => ({ status: 'unavailable', citations: [], results: [result()] }),
    });
    expect(await r.flow.run(slackDm('q'))).toBe('unavailable');
    expect(posts()).toHaveLength(1);
  });

  it('says it cannot answer right now when the api is down, on both platforms (AC4.2.3, AC4.3.3)', async () => {
    r = await rig({
      search: () => {
        throw new Error('boom');
      },
    });
    expect(await r.flow.run(slackDm('q'))).toBe('error');
    expect(slackText(posts()[0]!)).toEqual([
      "I can't answer right now. Please try again in a few minutes.",
    ]);
    const teams = teamsDm('q', `${r.teams.url}/`);
    expect(await r.flow.run(teams)).toBe('error');
    expect(teamsText(r.teams.calls.find((c) => /activities$/.test(c.url))!.body as never)).toEqual([
      "I can't answer right now. Please try again in a few minutes.",
    ]);
  });

  it('keeps step 1 when step 2 fails and sends nothing more', async () => {
    r = await rig({
      answers: () => {
        throw new Error('boom');
      },
    });
    expect(await r.flow.run(slackDm('q'))).toBe('answered');
    expect(posts()).toHaveLength(1);
  });
});

describe('who gets answers', () => {
  it('tells an unmatched or deactivated person to get an account and returns no knowledge (AC4.6.2, AC4.6.3)', async () => {
    r = await rig({ search: () => status(403, { code: 'forbidden' }) });
    expect(await r.flow.run(slackDm('q'))).toBe('unmatched');
    expect(slackText(posts()[0]!)).toEqual([
      "I can't match your account. Ask an Admin to invite your work email.",
    ]);
    expect(posts()).toHaveLength(1);
    expect(r.api.to('/v1/query/answers')).toHaveLength(0);
  });

  it('treats a person with no email on the platform as unmatched without searching (BR4.4)', async () => {
    r = await rig({
      identity: () => ({ needsRefresh: true }),
      slackUser: () => ({ ok: true, user: { profile: {} } }),
    });
    expect(await r.flow.run(slackDm('q'))).toBe('unmatched');
    expect(r.api.to('/v1/query/search')).toHaveLength(0);
  });

  it('replies once that access is suspended, with no knowledge (US7.4)', async () => {
    r = await rig({ identity: () => status(403, { code: 'organisation-suspended' }) });
    expect(await r.flow.run(slackDm('q'))).toBe('suspended');
    expect(slackText(posts()[0]!)).toEqual([
      "Your organisation's access to Context Engine is suspended.",
    ]);
    expect(r.api.to('/v1/query/search')).toHaveLength(0);
  });
});

describe('questions and limits', () => {
  it('refuses an empty question and one over 1,500 characters without calling the api (BR1.2)', async () => {
    r = await rig();
    await r.flow.run(slackDm('   '));
    await r.flow.run(slackDm('x'.repeat(1501)));
    expect(slackText(posts()[0]!)).toEqual(['Ask me a question about how we work.']);
    expect(slackText(posts()[1]!)).toEqual([
      "That's too long for me; please ask in under 1,500 characters.",
    ]);
    expect(r.api.calls).toHaveLength(0);
    await r.flow.run(slackDm('x'.repeat(1500)));
    expect(r.api.calls.length).toBeGreaterThan(0);
  });

  it('skips step 1 when its budget is spent, posts step 2 alone and counts the miss (BR2.7)', async () => {
    r = await rig(
      {
        search: async () => {
          await sleep(300);
          return { results: [result()] };
        },
      },
      { stepOneMs: 120, searchMs: 100 },
    );
    expect(await r.flow.run(slackDm('slow?'))).toBe('answered');
    expect(posts()).toHaveLength(1);
    expect(slackText(posts()[0]!)[0]).toBe('AI-written answer');
    expect(r.metrics.step1).toEqual([['slack', expect.any(Number), true]]);
  });

  it('refreshes the identity before searching: reads the email, sends it with the direct-message reference', async () => {
    let calls = 0;
    r = await rig({ identity: () => ({ needsRefresh: calls++ === 0 }) });
    await r.flow.run(slackDm('refresh?'));
    const order = r.api.calls.map((c) => c.url.split('?')[0]);
    expect(order.slice(0, 3)).toEqual([
      '/internal/chat/identities',
      '/internal/chat/identities',
      '/v1/query/search',
    ]);
    expect(r.slack.to('/api/users.info')).toHaveLength(1);
    const second = r.api.to('/internal/chat/identities')[1]!.body as Record<string, unknown>;
    expect(second).toMatchObject({
      email: 'sam@acme.example',
      externalUserId: 'U1',
      dmReference: { channelId: 'D1' },
    });
    expect(JSON.stringify(r.api.calls)).not.toContain('xoxb-');
  });

  it('answers "busy" beyond 50 working and 200 waiting (PD1)', async () => {
    const queue = createQueue({ concurrency: 1, waiting: 1 });
    const gate: (() => void)[] = [];
    const slow = () => new Promise<void>((resolve) => gate.push(resolve));
    expect(queue.add(slow)).toBe(true);
    expect(queue.add(slow)).toBe(true);
    expect(queue.add(slow)).toBe(false);
    expect(queue.size()).toEqual({ running: 1, waiting: 1 });
    gate[0]!();
    await sleep(5);
    expect(queue.size()).toEqual({ running: 1, waiting: 0 });
    gate[1]!();
    await queue.idle();
  });
});

describe('private channel replies and equal content', () => {
  it('replies to a Slack channel question only as ephemeral messages in the thread (BR1.5)', async () => {
    r = await rig();
    await r.flow.run(slackChannel('in channel?'));
    expect(r.slack.to('/api/chat.postMessage')).toHaveLength(0);
    const eph = r.slack.to('/api/chat.postEphemeral').map((c) => c.body as Record<string, unknown>);
    expect(eph).toHaveLength(2);
    for (const e of eph) expect(e).toMatchObject({ channel: 'C1', user: 'U1', thread_ts: '50.1' });
  });

  it('answers a Teams channel question in a one-to-one conversation plus the neutral note', async () => {
    r = await rig();
    await r.flow.run(teamsChannel('in team?', `${r.teams.url}/`));
    const acts = r.teams.to('/v3/conversations/').filter((c) => /activities$/.test(c.url));
    expect(acts.map((c) => c.url.split('/')[3])).toEqual(
      expect.arrayContaining(['conv-dm', 'chan-1;messageid=9']),
    );
    const note = acts.find((c) => c.url.includes('chan-1'))!.body as { text: string };
    expect(note.text).toBe("I've sent you the answer in a direct message.");
    expect(acts.filter((c) => c.url.includes('conv-dm'))).toHaveLength(2);
    // Their direct-message reference is kept from the one-to-one conversation (BR1.5).
    const identities = r.api
      .to('/internal/chat/identities')
      .map((c) => c.body as Record<string, unknown>);
    expect(
      identities.some(
        (b) =>
          (b.dmReference as { conversationId?: string } | undefined)?.conversationId === 'conv-dm',
      ),
    ).toBe(true);
  });

  it('gives Slack and Teams the same words for the same answer (AC4.3.2)', async () => {
    r = await rig();
    await r.flow.run(slackDm('same?'));
    await r.flow.run(teamsDm('same?', `${r.teams.url}/`));
    const slack = posts().flatMap((p) => slackText(p));
    const teams = r.teams
      .to('/v3/conversations/')
      .filter((c) => /activities$/.test(c.url))
      .flatMap((c) => teamsText(c.body as never));
    expect(teams).toEqual(slack);
  });
});
