/**
 * WF3 and WF4 Ask conversations (BR5.1 to BR5.6, BR6.1; AC3.6.1, AC3.6.2; NFR2.6, NFR10.3). Web
 * people only, each conversation private to its creator. A turn reads the conversation, makes its
 * model calls outside any transaction, then saves the person's message and the engine's reply in
 * one transaction that locks the conversation row, re-checks it is the person's and alive, checks
 * the 200-message limit and, for a draft, creates the U6 draft in the same transaction (reliability
 * design). A described change is assessed by U5 and shown before any draft; a draft is made only on
 * the person's yes, once per impact message.
 */
import { z } from 'zod';
import { canPropose, type Principal } from '../access/principal.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { DETAILS, ProblemError, notFound } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import type { Assessment, AssessmentRequest } from '../impact-assessment/index.ts';
import { createDraftInTransaction, discardDraftsInTransaction } from '../proposals/index.ts';
import { answerQuestion, citationOf, promptItems } from './answer.ts';
import { BUDGETS, startDeadline, type Deadline } from './deadline.ts';
import { classifyOutput, classifyPrompt, draftOutput, draftPrompt, type Turn } from './prompt.ts';
import {
  appendMessages,
  countMessages,
  deleteConversation,
  getMessage,
  hasReply,
  insertConversation,
  listConversations,
  messagesOf,
  openConversation,
  type NewMessage,
} from './repo.ts';
import { parseInput, text, type ItemUrl, type QueryContext, type Search } from './search.ts';
import {
  QUERY_LIMITS,
  type Conversation,
  type ConversationMessage,
  type ProposedDraft,
  type SearchResult,
} from './types.ts';

/** The engine's fixed reply sentences: never built from content (NFR6.1). */
export const REPLIES = {
  noMatch: 'Nothing approved answers this yet. You can ask for it to be written down.',
  unavailable: 'I cannot answer right now. Here is what the search found.',
  impact: 'Here is what this change would affect. Do you want a draft of it?',
  notAllowed: 'You need a Contributor role to propose changes.',
  draftReady: 'Your draft is ready to review.',
  draftDeclined: 'No draft was made.',
} as const;

const textInput = z.object({ text: text(QUERY_LIMITS.question) }).strict();
const actionInput = z
  .object({ action: z.enum(['create-draft', 'decline-draft']), respondsTo: z.string().max(64) })
  .strict();
const messageInput = z.union([textInput, actionInput]);
const listInput = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.number().int().min(1).max(QUERY_LIMITS.listPage).optional(),
});

export interface ConversationDeps {
  assess: (request: AssessmentRequest, deadlineMs: number) => Promise<Assessment>;
  deadlineMs?: number;
}

/** BR5.1: signed-in people on the web; never a service account or a chat user. */
function requirePerson(principal: Principal) {
  if (principal.kind !== 'user' || principal.via === 'system') throw new ProblemError('forbidden');
}

const unavailableReply = (results: SearchResult[], citationsDropped = 0): NewMessage => ({
  author: 'engine',
  kind: 'unavailable',
  text: REPLIES.unavailable,
  results,
  ...(citationsDropped > 0 ? { citationsDropped } : {}),
});

const turnsOf = (messages: ConversationMessage[]): Turn[] =>
  messages.slice(-QUERY_LIMITS.context).map((m) => ({ author: m.author, text: m.text }));

export function createConversations(ctx: QueryContext, search: Search, deps: ConversationDeps) {
  /** BR5.3: the model reads the message as a question or a change, or cannot (WF3 step 3). */
  async function classify(
    principal: Principal,
    message: string,
    history: Turn[],
    deadline: Deadline,
  ): Promise<'question' | 'change' | 'unavailable'> {
    const timeoutMs = deadline.budget(BUDGETS.classify);
    if (timeoutMs === 0) return 'unavailable';
    const r = await ctx.gateway.forOrganisation(principal.organisationId).complete({
      task: 'answer',
      prompt: classifyPrompt(message, history),
      outputSchema: classifyOutput,
      timeoutMs,
      pool: 'ask',
    });
    return r.status === 'ok' ? r.output.kind : 'unavailable';
  }

  async function answerReply(
    principal: Principal,
    question: string,
    history: Turn[],
    itemUrl: ItemUrl,
    deadline: Deadline,
  ): Promise<NewMessage> {
    const a = await answerQuestion(ctx, search, principal, question, itemUrl, deadline, history);
    if (a.status === 'answered')
      return {
        author: 'engine',
        kind: 'answer',
        text: a.answer ?? '',
        citations: a.citations,
        citationsDropped: a.citationsDropped,
      };
    if (a.status === 'no-match')
      return {
        author: 'engine',
        kind: 'no-match',
        text: REPLIES.noMatch,
        results: a.results,
        ...(a.gapOffer ? { gapOffer: a.gapOffer } : {}),
      };
    return unavailableReply(a.results, a.citationsDropped);
  }

  /** WF4 steps 1 to 5: the draft input, U5's assessment and the impact reply. */
  async function changeReply(
    principal: Principal,
    description: string,
    history: Turn[],
    itemUrl: ItemUrl,
    deadline: Deadline,
  ): Promise<NewMessage> {
    // BR5.5: a Reader is told at once; nothing is searched, worked out or assessed.
    if (!canPropose(principal))
      return { author: 'engine', kind: 'not-allowed', text: REPLIES.notAllowed };
    const results = await search.forQuestion(principal, description, itemUrl, deadline);
    const timeoutMs = deadline.budget(BUDGETS.draft);
    if (timeoutMs === 0) return unavailableReply(results);
    const items = await promptItems(ctx, principal.organisationId, results);
    const r = await ctx.gateway.forOrganisation(principal.organisationId).complete({
      task: 'draft',
      prompt: draftPrompt(description, items, history),
      outputSchema: draftOutput,
      timeoutMs,
    });
    if (r.status !== 'ok') return unavailableReply(results);
    const d = r.output;
    // Only an item that was sent may be changed; a new item needs its type, title and content.
    const target = d.kind === 'change' ? results.find((x) => x.itemId === d.itemId) : undefined;
    const typeKey = d.kind === 'change' ? target?.type : d.changes.type;
    if (
      !typeKey ||
      (d.kind === 'change' && !target) ||
      (d.kind === 'create' && (!d.changes.title || !d.changes.content))
    )
      return unavailableReply(results);
    const proposedChange: ProposedDraft = {
      kind: d.kind,
      ...(d.kind === 'change' && d.itemId ? { itemId: d.itemId } : {}),
      changes: d.changes,
      reason: d.reason,
    };
    let assessment: Assessment;
    try {
      assessment = await deps.assess(
        {
          organisationId: principal.organisationId,
          subject: 'draft',
          actorRole: principal.role.toLowerCase() as AssessmentRequest['actorRole'],
          changes: [
            {
              action: d.kind === 'create' ? 'create' : 'update',
              typeKey,
              ...(proposedChange.itemId ? { itemId: proposedChange.itemId } : {}),
              ...(d.changes.title !== undefined ? { title: d.changes.title } : {}),
              ...(d.changes.content !== undefined ? { content: d.changes.content } : {}),
            },
          ],
        },
        deadline.left(),
      );
    } catch (error) {
      // The model's draft input broke U5's limits (a type key that cannot be one): invalid output.
      if (error instanceof ProblemError && error.code === 'validation-failed')
        return unavailableReply(results);
      throw error;
    }
    // shortcut: cites the affected items among the search results only; label the rest through
    // U3 if people miss affected items that the search did not find.
    const affected = new Set([...assessment.directlyAffected, proposedChange.itemId ?? '']);
    return {
      author: 'engine',
      kind: 'impact',
      text: REPLIES.impact,
      citations: results.filter((x) => affected.has(x.itemId)).map(citationOf),
      proposedChange,
      assessment,
    };
  }

  /** The person's message read and replied to (WF3 steps 3 to 5). */
  async function reply(
    principal: Principal,
    message: string,
    history: Turn[],
    itemUrl: ItemUrl,
  ): Promise<{ kind: 'question' | 'change-description'; reply: NewMessage }> {
    const deadline = startDeadline(deps.deadlineMs);
    const kind = await classify(principal, message, history, deadline);
    // WF3 step 3: unread, the message gets the search results with `unavailable`.
    if (kind === 'unavailable')
      return {
        kind: 'question',
        reply: unavailableReply(await search.forQuestion(principal, message, itemUrl, deadline)),
      };
    return kind === 'change'
      ? {
          kind: 'change-description',
          reply: await changeReply(principal, message, history, itemUrl, deadline),
        }
      : {
          kind: 'question',
          reply: await answerReply(principal, message, history, itemUrl, deadline),
        };
  }

  /**
   * One transaction per turn (reliability design): the conversation (new, or locked and re-checked),
   * the 200-message limit, then the messages `build` returns.
   */
  async function save(
    principal: Principal,
    target: { conversationId: string } | { title: string },
    adding: number,
    build: (trx: OrgTransaction, conversationId: string) => Promise<NewMessage[]>,
  ): Promise<{ conversation: Conversation; messages: ConversationMessage[] }> {
    const now = ctx.now();
    try {
      return await withOrganisation(ctx.db, principal.organisationId, async (trx) => {
        const conversation =
          'title' in target
            ? await insertConversation(trx, { userId: principal.id, title: target.title, now })
            : await openConversation(trx, target.conversationId, principal.id, now, { lock: true });
        if (!conversation) throw notFound();
        const id = conversation.conversationId;
        if ((await countMessages(trx, id)) + adding > QUERY_LIMITS.messages)
          throw new ProblemError('conversation-full');
        const messages = await appendMessages(trx, id, await build(trx, id), now);
        return { conversation: { ...conversation, lastMessageAt: now }, messages };
      });
    } catch (error) {
      // BR5.4: two replies to one impact message raced; the second rolled back, draft and all.
      if ((error as { code?: string }).code === '23505')
        throw new ProblemError('conflict', [], DETAILS.alreadyReplied);
      throw error;
    }
  }

  /** Reads the conversation before any model call: missing is 404, full is 409. */
  async function precheck(principal: Principal, conversationId: string, adding: number) {
    if (!isUuid(conversationId)) throw notFound();
    return withOrganisation(
      ctx.db,
      principal.organisationId,
      async (trx) => {
        const c = await openConversation(trx, conversationId, principal.id, ctx.now());
        if (!c) throw notFound();
        const messages = await messagesOf(trx, conversationId);
        if (messages.length + adding > QUERY_LIMITS.messages)
          throw new ProblemError('conversation-full');
        return messages;
      },
      { readOnly: true },
    );
  }

  function logTurn(principal: Principal, conversationId: string, kind: string, started: number) {
    ctx.log({
      msg: 'conversation turn',
      organisationId: principal.organisationId,
      conversationId,
      kind,
      ms: Math.round(performance.now() - started),
    });
  }

  return {
    /** `POST /conversations` with the first message. */
    async startConversation(principal: Principal, input: unknown, itemUrl: ItemUrl) {
      requirePerson(principal);
      const { text: message } = parseInput(textInput, input);
      const started = performance.now();
      const r = await reply(principal, message, [], itemUrl);
      const out = await save(
        principal,
        { title: message.slice(0, QUERY_LIMITS.title) },
        2,
        async () => [{ author: 'person', kind: r.kind, text: message }, r.reply],
      );
      logTurn(principal, out.conversation.conversationId, r.reply.kind, started);
      return out;
    },

    /** `POST /conversations/{id}/messages`: a message, or a yes or no to an impact message. */
    async postMessage(
      principal: Principal,
      conversationId: string,
      input: unknown,
      itemUrl: ItemUrl,
    ): Promise<{ messages: ConversationMessage[] }> {
      requirePerson(principal);
      const body = parseInput(messageInput, input);
      const started = performance.now();
      if ('text' in body) {
        const history = turnsOf(await precheck(principal, conversationId, 2));
        const r = await reply(principal, body.text, history, itemUrl);
        const out = await save(principal, { conversationId }, 2, async () => [
          { author: 'person', kind: r.kind, text: body.text },
          r.reply,
        ]);
        logTurn(principal, conversationId, r.reply.kind, started);
        return { messages: out.messages };
      }
      // BR5.5: only Contributors and above make drafts.
      if (body.action === 'create-draft' && !canPropose(principal))
        throw new ProblemError('forbidden');
      await precheck(principal, conversationId, 1);
      const out = await save(principal, { conversationId }, 1, async (trx, id) => {
        const impact = isUuid(body.respondsTo)
          ? await getMessage(trx, id, body.respondsTo)
          : undefined;
        if (impact?.kind !== 'impact' || !impact.proposedChange)
          throw new ProblemError('validation-failed', [
            { field: 'respondsTo', message: 'Must be an impact message of this conversation.' },
          ]);
        if (await hasReply(trx, impact.messageId))
          throw new ProblemError('conflict', [], DETAILS.alreadyReplied);
        if (body.action === 'decline-draft')
          return [
            {
              author: 'engine',
              kind: 'draft-declined',
              text: REPLIES.draftDeclined,
              respondsTo: impact.messageId,
            },
          ];
        const p = impact.proposedChange;
        const draft = await createDraftInTransaction(trx, principal, {
          kind: p.kind,
          itemId: p.itemId ?? null,
          changes: p.changes,
          reason: p.reason,
        });
        return [
          {
            author: 'engine',
            kind: 'draft-ready',
            text: REPLIES.draftReady,
            draftId: draft.draftId,
            respondsTo: impact.messageId,
          },
        ];
      });
      logTurn(principal, conversationId, out.messages[0]?.kind ?? 'none', started);
      return { messages: out.messages };
    },

    async getConversation(principal: Principal, conversationId: string) {
      requirePerson(principal);
      if (!isUuid(conversationId)) throw notFound();
      return withOrganisation(
        ctx.db,
        principal.organisationId,
        async (trx) => {
          const conversation = await openConversation(trx, conversationId, principal.id, ctx.now());
          if (!conversation) throw notFound();
          return { conversation, messages: await messagesOf(trx, conversationId) };
        },
        { readOnly: true },
      );
    },

    async listConversations(principal: Principal, input: unknown) {
      requirePerson(principal);
      const o = parseInput(listInput, input);
      return withOrganisation(
        ctx.db,
        principal.organisationId,
        (trx) => listConversations(trx, principal.id, ctx.now(), o),
        { readOnly: true },
      );
    },

    /** Deletes the conversation, its messages and the drafts it made that were not submitted. */
    async deleteConversation(principal: Principal, conversationId: string) {
      requirePerson(principal);
      if (!isUuid(conversationId)) throw notFound();
      await withOrganisation(ctx.db, principal.organisationId, async (trx) => {
        const c = await openConversation(trx, conversationId, principal.id, ctx.now(), {
          lock: true,
        });
        if (!c) throw notFound();
        const drafts = (await messagesOf(trx, conversationId)).flatMap((m) =>
          m.kind === 'draft-ready' && m.draftId ? [m.draftId] : [],
        );
        await discardDraftsInTransaction(trx, drafts);
        await deleteConversation(trx, conversationId);
      });
    },
  };
}

export type Conversations = ReturnType<typeof createConversations>;
