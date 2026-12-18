import { afterEach, describe, expect, it } from 'vitest';
import { BlockedHostError, createOutbound } from '../src/http.ts';
import { noMatchCard } from '../src/content.ts';
import { rig, slackLink, teamsLink, type Rig } from './rig.ts';

let r: Rig | undefined;
afterEach(async () => {
  await r?.close();
  r = undefined;
});
const card = noMatchCard('q', 'U1');

/** Step 7 (SD3, SD4, BR5.6): the one place that posts, and the one place that makes calls out. */
describe('outbound allow-list', () => {
  const out = (allowTestHosts: boolean) =>
    createOutbound({ slackApiUrl: 'https://slack.com/api', allowTestHosts });

  it('refuses hosts outside the platforms, plain http and bad addresses before sending anything', async () => {
    for (const [url, to] of [
      ['https://evil.example/steal', 'static'],
      ['http://slack.com/api/chat.postMessage', 'static'],
      ['https://hooks.slack.com.evil.example/x', 'slack-response-url'],
      ['https://slack.com/api/x', 'slack-response-url'],
      ['https://evil.example/', 'teams-service'],
      ['not a url', 'static'],
    ] as const)
      await expect(out(false).fetch(url, {}, to)).rejects.toBeInstanceOf(BlockedHostError);
  });

  it('allows loopback stand-ins only with test hosts on', async () => {
    await expect(out(false).fetch('http://127.0.0.1:1/', {})).rejects.toBeInstanceOf(
      BlockedHostError,
    );
    await expect(out(true).fetch('http://127.0.0.1:1/', {})).rejects.not.toBeInstanceOf(
      BlockedHostError,
    );
  });
});

describe('replier', () => {
  it('posts a Slack channel reply only as ephemeral, and a response_url reply to hooks.slack.com only', async () => {
    r = await rig();
    const s = r!.replier.session(slackLink, {
      kind: 'slack-ephemeral',
      channelId: 'C1',
      userId: 'U1',
    });
    expect(await s.send(card)).toBe(true);
    expect(r!.slack.to('/api/chat.postEphemeral')).toHaveLength(1);
    expect(r!.slack.to('/api/chat.postMessage')).toHaveLength(0);
    // A response_url on a loopback test host is let through and a real foreign one is not.
    const via = r!.replier.session(slackLink, {
      kind: 'slack-response',
      responseUrl: `${r!.slack.url}/hooks/response`,
    });
    expect(await via.send(card)).toBe(true);
    expect(
      await r!.replier
        .session(slackLink, { kind: 'slack-response', responseUrl: 'https://evil.example/' })
        .send(card),
    ).toBe(false);
  });

  it('reports a rejected Slack token as a key problem and a good post as proof the keys work', async () => {
    r = await rig({ slackPost: () => ({ ok: false, error: 'invalid_auth' }) });
    expect(
      await r!.replier.session(slackLink, { kind: 'slack-dm', channelId: 'D1' }).send(card),
    ).toBe(false);
    expect(r!.keyResults).toEqual([['link-slack', false]]);
    await r.close();
    r = await rig({ slackPost: () => ({ ok: false, error: 'channel_not_found' }) });
    await r!.replier.session(slackLink, { kind: 'slack-dm', channelId: 'D1' }).send(card);
    expect(r!.keyResults).toEqual([]);
    await r.close();
    r = await rig();
    await r!.replier.session(slackLink, { kind: 'slack-dm', channelId: 'D1' }).send(card);
    expect(r!.keyResults).toEqual([['link-slack', true]]);
  });

  it('fetches one Teams token and reuses it, sending it as a bearer token to the service address', async () => {
    r = await rig();
    const target = {
      kind: 'teams-dm',
      serviceUrl: `${r!.teams.url}/`,
      conversationId: 'c1',
    } as const;
    const s = r!.replier.session(teamsLink, target);
    await s.send(card);
    await s.send(card);
    expect(r!.teams.to('/ms/')).toHaveLength(1);
    const posts = r!.teams.to('/v3/');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers.authorization).toBe('Bearer teams-token');
  });

  it('does not call an unreachable Teams service address a key problem', async () => {
    r = await rig();
    const s = r!.replier.session(teamsLink, {
      kind: 'teams-dm',
      serviceUrl: 'http://127.0.0.1:1/',
      conversationId: 'c',
    });
    expect(await s.send(card)).toBe(false);
    expect(r!.keyResults.filter(([, ok]) => !ok)).toEqual([]);
  });
});
