import { afterEach, describe, expect, it } from 'vitest';
import { createDeliver } from '../src/deliver.ts';
import { rig, slackLink, slackText, status, teamsLink, type Rig } from './rig.ts';

let r: Rig | undefined;
afterEach(async () => {
  await r?.close();
  r = undefined;
});

const read = (over: object = {}) => ({
  platform: 'slack',
  externalWorkspaceId: 'T1',
  externalUserId: 'U1',
  dmReference: { channelId: 'D1' },
  text: '3 items are overdue for review',
  url: 'https://acme.example/#/notifications',
  link: slackLink,
  ...over,
});

/** Step 9 (BR6, RD2): a notification goes to the person's direct message, then is marked delivered. */
describe('notification delivery', () => {
  const deliver = (rg: Rig) => createDeliver({ api: rg.apiClient, replier: rg.replier });

  it('posts to the Slack direct message and marks the notification delivered once', async () => {
    r = await rig({ notification: () => read() });
    expect(await deliver(r)({ organisationId: 'org-1', notificationId: 'n1' })).toBe('delivered');
    const post = r.slackPosts()[0]!;
    expect(post.channel).toBe('D1');
    expect(slackText(post)).toEqual([
      '3 items are overdue for review',
      'Open in Context Engine (https://acme.example/#/notifications)',
    ]);
    expect(r.api.to('/internal/chat/notifications/n1/chat-delivered')).toHaveLength(1);
  });

  it('posts to a Teams one-to-one conversation', async () => {
    r = await rig({
      notification: () =>
        read({
          platform: 'teams',
          externalWorkspaceId: 'tenant-1',
          dmReference: { serviceUrl: `${r!.teams.url}/`, conversationId: 'conv-1' },
          link: teamsLink,
        }),
    });
    expect(await deliver(r)({ organisationId: 'org-1', notificationId: 'n2' })).toBe('delivered');
    expect(r.teams.to('/v3/conversations/conv-1/activities')).toHaveLength(1);
    expect(r.api.to('/internal/chat/notifications/n2/chat-delivered')).toHaveLength(1);
  });

  it('skips a notification already sent or one that no longer exists', async () => {
    r = await rig({ notification: () => status(409, { code: 'already-sent' }) });
    expect(await deliver(r)({ organisationId: 'org-1', notificationId: 'n3' })).toBe('skipped');
    await r.close();
    r = await rig({ notification: () => status(404, { code: 'not-found' }) });
    expect(await deliver(r)({ organisationId: 'org-1', notificationId: 'n4' })).toBe('skipped');
    expect(r.slackPosts()).toHaveLength(0);
  });

  it('fails (so the job retries) when the platform refuses or the api is down, and sends nothing marked', async () => {
    r = await rig({
      notification: () => read(),
      slackPost: () => ({ ok: false, error: 'ratelimited' }),
    });
    expect(await deliver(r)({ organisationId: 'org-1', notificationId: 'n5' })).toBe('failed');
    expect(r.api.to('/chat-delivered')).toHaveLength(0);
    await r.close();
    r = await rig({ notification: () => status(500, { code: 'boom' }) });
    expect(await deliver(r)({ organisationId: 'org-1', notificationId: 'n6' })).toBe('failed');
  });
});
