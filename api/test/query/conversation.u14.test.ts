import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { listDraftsFor } from '../../src/proposals/index.ts';
import { promptOf } from '../../../test/stub-model-provider.ts';
import type { KgItem } from '../kg-fixture.ts';
import {
  dataOf,
  itemUrl,
  T0,
  taskOf,
  u14Fixture,
  type AnswerData,
  type U14Fixture,
} from './setup.ts';

/**
 * U14 plan Step 16 (WF3, WF4; BR5.1 to BR5.6; AC3.6.1, AC3.6.2; NFR2.6, NFR10.3) against U3's
 * real search, U5's real assessment, U6's real drafts and U4's stub provider.
 */
describe('Ask conversations', () => {
  let f: U14Fixture;
  let rule: KgItem;

  beforeAll(async () => {
    f = await u14Fixture();
    rule = await f.item('acme', {
      type: 'business-rule-or-policy',
      title: 'Refund rule',
      content: 'Refunds are paid within 30 days.',
    });
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.stub.mode = 'ok';
    f.stub.delayFor = undefined;
    f.stub.requests.length = 0;
    f.clock.now = new Date(T0);
    await f.su('DELETE FROM conversations');
    await f.su('DELETE FROM drafts');
    await f.removeModel();
    await f.configureModel('acme');
    f.script({
      'search-terms': () => ({ words: 'refund' }),
      classify: (p) => ({
        kind: /change|should be/i.test(dataOf<{ message: string }>(p).message)
          ? 'change'
          : 'question',
      }),
      answer: (p) => ({
        answers: true,
        answer: 'Within 30 days.',
        citations: dataOf<AnswerData>(p).items.map((i) => ({ itemId: i.itemId })),
      }),
      draft: (p) => ({
        kind: 'change',
        itemId: dataOf<AnswerData>(p).items[0]?.itemId,
        changes: { content: 'Refunds are paid within 14 days.' },
        reason: 'Faster refunds',
      }),
    });
  });

  const contributor = () => f.principal('acme', 'Contributor');
  const q = () => f.query();
  const start = (text: string, who: Principal = contributor()) =>
    q().startConversation(who, { text }, itemUrl);
  const say = (id: string, body: unknown, who: Principal = contributor()) =>
    q().postMessage(who, id, body, itemUrl);
  const drafts = async (who: Principal = contributor()) => listDraftsFor(f.db, who);
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e as { code: string };
    }
    throw new Error('expected a refusal');
  };

  it('a question gets an answer message with citations (AC3.6.1)', async () => {
    const { conversation, messages } = await start('How fast are refunds paid?');
    expect(conversation).toMatchObject({ title: 'How fast are refunds paid?' });
    expect(messages).toMatchObject([
      { position: 1, author: 'person', kind: 'question', text: 'How fast are refunds paid?' },
      {
        position: 2,
        author: 'engine',
        kind: 'answer',
        text: 'Within 30 days.',
        citations: [{ itemId: rule.itemId, status: 'approved' }],
      },
    ]);
    const again = await say(conversation.conversationId, { text: 'And for gift cards?' });
    expect(again.messages.map((m) => m.position)).toEqual([3, 4]);
    // The answer call carries the conversation so far as context (BR5.3).
    const prompts = f.stub.requests.map((r) => JSON.stringify(r.body));
    expect(prompts.at(-1)).toContain('How fast are refunds paid?');
  });

  it('a described change gets an impact message with U5’s assessment and no draft (BR5.3)', async () => {
    const { messages } = await start('The refund rule should be 14 days.');
    const impact = messages[1]!;
    expect(messages[0]).toMatchObject({ kind: 'change-description' });
    expect(impact).toMatchObject({
      kind: 'impact',
      proposedChange: { kind: 'change', itemId: rule.itemId, reason: 'Faster refunds' },
      assessment: { status: 'complete', riskLevel: expect.any(String) },
    });
    expect(await drafts()).toEqual([]);
  });

  it('create-draft makes one U6 draft with the draft-ready message; a second reply is 409 (BR5.4)', async () => {
    const { conversation, messages } = await start('The refund rule should be 14 days.');
    const id = conversation.conversationId;
    const impact = messages[1]!.messageId;
    const made = await say(id, { action: 'create-draft', respondsTo: impact });
    expect(made.messages).toMatchObject([
      { kind: 'draft-ready', respondsTo: impact, draftId: expect.any(String) },
    ]);
    const mine = await drafts();
    expect(mine).toMatchObject([
      {
        draftId: made.messages[0]!.draftId,
        kind: 'change',
        itemId: rule.itemId,
        changes: { content: 'Refunds are paid within 14 days.' },
        reason: 'Faster refunds',
      },
    ]);
    expect((await refusal(say(id, { action: 'decline-draft', respondsTo: impact }))).code).toBe(
      'conflict',
    );
    expect(await drafts()).toHaveLength(1);
  });

  it('two concurrent yes clicks make one draft, never a draft without its message (BR5.4, NFR10.3)', async () => {
    const { conversation, messages } = await start('The refund rule should be 14 days.');
    const body = { action: 'create-draft', respondsTo: messages[1]!.messageId };
    const both = await Promise.allSettled([
      say(conversation.conversationId, body),
      say(conversation.conversationId, body),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await drafts()).toHaveLength(1);
  });

  it('decline-draft records draft-declined and creates nothing', async () => {
    const { conversation, messages } = await start('The refund rule should be 14 days.');
    const out = await say(conversation.conversationId, {
      action: 'decline-draft',
      respondsTo: messages[1]!.messageId,
    });
    expect(out.messages).toMatchObject([{ kind: 'draft-declined' }]);
    expect(await drafts()).toEqual([]);
  });

  it('a Reader describing a change gets not-allowed, with no assessment and no draft (BR5.5)', async () => {
    const reader = await f.person('acme', 'Reader');
    const { conversation, messages } = await start('The refund rule should be 14 days.', reader);
    expect(messages[1]).toMatchObject({ kind: 'not-allowed' });
    const tasks = f.stub.requests.map((r) => taskOf(promptOf(r.body)));
    expect(tasks).not.toContain('draft');
    // U5's contradiction prompt was never sent.
    expect(tasks).not.toContain('other');
    expect(
      (
        await refusal(
          say(
            conversation.conversationId,
            { action: 'create-draft', respondsTo: messages[1]!.messageId },
            reader,
          ),
        )
      ).code,
    ).toBe('forbidden');
  });

  it('service accounts and chat users are refused; another person, organisation or an expired conversation is 404 (BR5.1, BR5.2, BR6.1)', async () => {
    const agent: Principal = { ...contributor(), kind: 'service-account' };
    const chat: Principal = { ...contributor(), via: 'system' };
    expect((await refusal(start('Hello?', agent))).code).toBe('forbidden');
    expect((await refusal(start('Hello?', chat))).code).toBe('forbidden');
    const { conversation } = await start('How fast are refunds paid?');
    const id = conversation.conversationId;
    const admin = f.principal('acme', 'Admin');
    expect((await refusal(q().getConversation(admin, id))).code).toBe('not-found');
    expect((await refusal(q().getConversation(f.principal('globex', 'Admin'), id))).code).toBe(
      'not-found',
    );
    f.clock.now = new Date(T0.getTime() + 8 * 86_400_000);
    expect((await refusal(q().getConversation(contributor(), id))).code).toBe('not-found');
    expect((await refusal(say(id, { text: 'Still there?' }))).code).toBe('not-found');
  });

  it('the 201st message is 409 conversation-full, before any model call (BR5.6)', async () => {
    const { conversation } = await start('How fast are refunds paid?');
    const id = conversation.conversationId;
    await f.su(
      `INSERT INTO conversation_messages (conversation_id, organisation_id, position, author, kind, text)
       SELECT $1, $2, g, 'person', 'question', 'filler' FROM generate_series(3, 200) g`,
      [id, f.s.acme.organisationId],
    );
    f.stub.requests.length = 0;
    expect((await refusal(say(id, { text: 'One more?' }))).code).toBe('conversation-full');
    expect(f.stub.requests).toHaveLength(0);
  });

  it('two concurrent turns are saved in order with no lost message (NFR10.3)', async () => {
    const { conversation } = await start('How fast are refunds paid?');
    const id = conversation.conversationId;
    await Promise.all([say(id, { text: 'First?' }), say(id, { text: 'Second?' })]);
    const { messages } = await q().getConversation(contributor(), id);
    expect(messages.map((m) => m.position)).toEqual([1, 2, 3, 4, 5, 6]);
    // Each person message is followed by its own reply.
    expect(messages.map((m) => m.author)).toEqual([
      'person',
      'engine',
      'person',
      'engine',
      'person',
      'engine',
    ]);
    expect(
      messages
        .filter((m) => m.author === 'person')
        .map((m) => m.text)
        .sort(),
    ).toEqual(['First?', 'How fast are refunds paid?', 'Second?'].sort());
  });

  it('a conversation deleted while the model works saves nothing of the turn', async () => {
    const { conversation } = await start('How fast are refunds paid?');
    const id = conversation.conversationId;
    f.stub.delayFor = (p) => (taskOf(p) === 'answer' ? 500 : 0);
    const turn = say(id, { text: 'And now?' });
    await new Promise((r) => setTimeout(r, 200));
    await q().deleteConversation(contributor(), id);
    expect((await refusal(turn)).code).toBe('not-found');
    const { rows } = await f.su(`SELECT count(*)::int AS n FROM conversation_messages`);
    expect(rows[0]!.n).toBe(0);
  });

  it('with the model down a question is unavailable with the search results (BR3.7)', async () => {
    await f.removeModel();
    const { messages } = await start('refund');
    expect(messages[1]).toMatchObject({
      kind: 'unavailable',
      results: [{ itemId: rule.itemId }],
    });
  });

  it('a message the model cannot read is unavailable with the search results and no answer call (WF3 step 3)', async () => {
    f.script({ 'search-terms': () => ({ words: 'refund' }), classify: () => ({ nonsense: true }) });
    const { messages } = await start('refund');
    expect(messages[1]).toMatchObject({ kind: 'unavailable', results: [{ itemId: rule.itemId }] });
    const tasks = f.stub.requests.map((r) => taskOf(promptOf(r.body)));
    expect(tasks).not.toContain('answer');
  });

  it('classify, draft and the assessment keep within the 28 s deadline with the stub at 3 s each (NFR2.6)', async () => {
    // Search words have their own 1.5 s budget (search tests); the slow calls are the others.
    f.stub.delayFor = (p) => (taskOf(p) === 'search-terms' ? 0 : 3_000);
    const started = performance.now();
    const { messages } = await start('The refund rule should be 14 days.');
    expect(performance.now() - started).toBeLessThan(28_000);
    expect(messages[1]).toMatchObject({ kind: 'impact' });
  }, 40_000);

  it('lists my conversations newest first and deletes one with its unsubmitted draft', async () => {
    const first = await start('How fast are refunds paid?');
    f.clock.now = new Date(T0.getTime() + 60_000);
    const second = await start('The refund rule should be 14 days.');
    await say(second.conversation.conversationId, {
      action: 'create-draft',
      respondsTo: second.messages[1]!.messageId,
    });
    const list = await q().listConversations(contributor(), {});
    expect(list.conversations.map((c) => c.conversationId)).toEqual([
      second.conversation.conversationId,
      first.conversation.conversationId,
    ]);
    await q().deleteConversation(contributor(), second.conversation.conversationId);
    expect(await drafts()).toEqual([]);
    expect(
      (await q().listConversations(contributor(), {})).conversations.map((c) => c.conversationId),
    ).toEqual([first.conversation.conversationId]);
  });
});
