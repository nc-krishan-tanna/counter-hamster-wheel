import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY, T0, itemUrl, u14Fixture, type U14Fixture } from './setup.ts';

/** U14 plan Step 18 (WF7; BR6.2; NFR5.5): the Admin's Ask settings. */
describe('Ask settings', () => {
  let f: U14Fixture;

  beforeAll(async () => {
    f = await u14Fixture();
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.clock.now = new Date(T0);
    await f.su('DELETE FROM ask_settings');
    await f.su('DELETE FROM conversations');
    await f.removeModel();
  });

  const admin = () => f.principal('acme', 'Admin', f.s.acme.ownerId);

  it('reads the default of 7 days before anything is saved', async () => {
    expect(await f.query().getAskSettings(admin())).toEqual({
      conversationRetentionDays: 7,
      updatedBy: null,
      updatedAt: null,
    });
  });

  it('saves 1 to 90 days with who and when, and refuses 0, 91 and fractions', async () => {
    for (const days of [0, 91, 2.5, '7'])
      await expect(
        f.query().saveAskSettings(admin(), { conversationRetentionDays: days }),
      ).rejects.toMatchObject({
        code: 'validation-failed',
        errors: [{ field: 'conversationRetentionDays' }],
      });
    expect(await f.query().saveAskSettings(admin(), { conversationRetentionDays: 90 })).toEqual({
      conversationRetentionDays: 90,
      updatedBy: f.s.acme.ownerId,
      updatedAt: T0,
    });
    expect((await f.query().getAskSettings(admin())).conversationRetentionDays).toBe(90);
  });

  it('is for Admins only', async () => {
    for (const p of [
      f.principal('acme', 'Approver'),
      { ...admin(), kind: 'service-account' as const },
    ]) {
      await expect(f.query().getAskSettings(p)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(
        f.query().saveAskSettings(p, { conversationRetentionDays: 3 }),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
  });

  it('a shorter retention applies at once to existing conversations (BR6.2)', async () => {
    const me = await f.person('acme', 'Reader');
    const { conversation } = await f.query().startConversation(me, { text: 'Hello?' }, itemUrl);
    f.clock.now = new Date(T0.getTime() + 4 * DAY);
    await f.query().getConversation(me, conversation.conversationId);
    await f.query().saveAskSettings(admin(), { conversationRetentionDays: 3 });
    await expect(f.query().getConversation(me, conversation.conversationId)).rejects.toMatchObject({
      code: 'not-found',
    });
  });
});
