import { afterEach, describe, expect, it } from 'vitest';
import { createGapHandler } from '../src/gap.ts';
import { rig, slackLink, slackText, status, type Rig } from './rig.ts';

let r: Rig | undefined;
afterEach(async () => {
  await r?.close();
  r = undefined;
});

const click = (value: string, userId = 'U1') => ({
  platform: 'slack' as const,
  organisationId: 'org-1',
  link: slackLink,
  userId,
  value,
  target: { kind: 'slack-response', responseUrl: '' } as const,
});

/** Step 8 (BR3, AC4.4.2): the "Raise a gap" button. */
describe('gap request', () => {
  const handler = (rg: Rig) => createGapHandler({ api: rg.apiClient, replier: rg.replier });

  it('raises the gap as the person who clicked and thanks them', async () => {
    r = await rig();
    const target = { kind: 'slack-dm', channelId: 'D1' } as const;
    const out = await handler(r).handle({
      ...click(JSON.stringify({ q: 'refunds?', u: 'U1' })),
      target,
    });
    expect(out).toBe('raised');
    const call = r.api.to('/v1/gap-requests')[0]!;
    expect(call.body).toEqual({ question: 'refunds?' });
    expect(call.headers['x-acting-chat-identity']).toBe('slack:T1:U1');
    expect(slackText(r.slackPosts()[0]!)).toEqual([
      "Thanks. I've asked the owners to look at this.",
    ]);
  });

  it('does nothing on "No thanks"', async () => {
    r = await rig();
    const target = { kind: 'slack-dm', channelId: 'D1' } as const;
    expect(await handler(r).handle({ ...click(JSON.stringify({ q: '', u: 'U1' })), target })).toBe(
      'declined',
    );
    expect(r.api.to('/v1/gap-requests')).toHaveLength(0);
  });

  it('refuses a click from someone other than the person who asked, and a malformed value', async () => {
    r = await rig();
    const target = { kind: 'slack-dm', channelId: 'D1' } as const;
    expect(
      await handler(r).handle({ ...click(JSON.stringify({ q: 'x', u: 'U1' }), 'U2'), target }),
    ).toBe('refused');
    expect(await handler(r).handle({ ...click('not json'), target })).toBe('refused');
    expect(
      await handler(r).handle({
        ...click(JSON.stringify({ q: 'y'.repeat(1501), u: 'U1' })),
        target,
      }),
    ).toBe('refused');
    expect(r.api.to('/v1/gap-requests')).toHaveLength(0);
  });

  it('says it cannot do that right now when the api fails', async () => {
    r = await rig({ gap: () => status(500, { code: 'boom' }) });
    const target = { kind: 'slack-dm', channelId: 'D1' } as const;
    expect(await handler(r).handle({ ...click(JSON.stringify({ q: 'x', u: 'U1' })), target })).toBe(
      'error',
    );
    expect(slackText(r.slackPosts()[0]!)).toEqual([
      "I can't answer right now. Please try again in a few minutes.",
    ]);
  });
});
