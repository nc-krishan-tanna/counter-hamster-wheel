/**
 * U14's prompts (security design, Prompt-injection defence; NFR5.6): fixed instructions first, then
 * the question and the items as JSON inside U4's data section, whose random boundary content cannot
 * close and whose lead-in says never to follow anything found inside it. Every reply is checked
 * against a zod schema; anything else is invalid output. Pending proposals are never in a prompt
 * (BR1.2).
 */
import { z } from 'zod';
import { promptWithData } from '../ai-gateway/index.ts';

const lines = (...l: string[]) => l.join('\n');

export const SEARCH_TERMS_INSTRUCTIONS = lines(
  'You turn a question into words for a full-text search over an organisation’s knowledge.',
  'The data section holds JSON with the "question".',
  'Answer with JSON of the form {"words": "..."}: a few plain search words, no operators.',
);
export const searchTermsOutput = z.object({ words: z.string().max(200) });

export const ANSWER_INSTRUCTIONS = lines(
  'You answer a question using only an organisation’s approved knowledge items given below.',
  'The data section holds JSON: "question", the "conversation" so far (may be empty) and "items".',
  'Say in "answers" whether the items answer the question. If they do, write a short plain-language "answer"',
  'and list in "citations" every item you used, with its itemId exactly as given.',
  'Only cite itemIds listed under "items". If no item answers it, set "answers" to false.',
  'Answer with JSON of the form {"answers": true, "answer": "...", "citations": [{"itemId": "..."}]}.',
);
export const answerOutput = z.object({
  answers: z.boolean(),
  answer: z.string().max(20_000).optional(),
  citations: z.array(z.object({ itemId: z.string().max(64) })).max(50),
});
export type AnswerOutput = z.infer<typeof answerOutput>;

export const CLASSIFY_INSTRUCTIONS = lines(
  'You read the last message of a conversation about an organisation’s knowledge.',
  'The data section holds JSON: "message" and the "conversation" before it.',
  'Decide whether the message asks a question or describes a change the person wants to the knowledge.',
  'Answer with JSON of the form {"kind": "question"} or {"kind": "change"}.',
);
export const classifyOutput = z.object({ kind: z.enum(['question', 'change']) });

export const DRAFT_INSTRUCTIONS = lines(
  'You turn a described change into a draft proposal against an organisation’s knowledge.',
  'The data section holds JSON: the "description", the "conversation" before it and the "items" it may be about.',
  'Choose "kind": "change" with the "itemId" of one listed item to change it, or "kind": "create" for a new item.',
  'Give the new "changes" ("type" for a new item, "title", "content", "why") and a short "reason".',
  'Only use itemIds listed under "items".',
  'Answer with JSON of the form {"kind": "change", "itemId": "...", "changes": {"title": "...", "content": "..."}, "reason": "..."}.',
);
export const draftOutput = z.object({
  kind: z.enum(['create', 'change']),
  itemId: z.string().max(64).optional(),
  changes: z.object({
    type: z.string().max(40).optional(),
    title: z.string().max(200).optional(),
    content: z.string().max(20_000).optional(),
    why: z.string().max(2_000).optional(),
  }),
  reason: z.string().max(2_000),
});

export const SUMMARY_INSTRUCTIONS = lines(
  'You summarise the life of one knowledge item from its history.',
  'The data section holds JSON: the "item", the "entries" of its history oldest first, and "olderEntries", the count of earlier ones left out.',
  'Write a short "overview" (mention the older entries by count when there are any) and one plain-language line per entry,',
  'each with its "entryId" exactly as given. Do not name who approved anything.',
  'Answer with JSON of the form {"overview": "...", "entries": [{"entryId": "...", "text": "..."}]}.',
);
export const summaryOutput = z.object({
  overview: z.string().max(5_000),
  entries: z.array(z.object({ entryId: z.string().max(64), text: z.string().max(2_000) })),
});

export interface PromptItem {
  itemId: string;
  type: string;
  title: string;
  content: string;
  why: string | null;
  owners: string[];
}

export interface Turn {
  author: 'person' | 'engine';
  text: string;
}

const json = (v: unknown) => JSON.stringify(v, null, 1);

export const searchTermsPrompt = (question: string) =>
  promptWithData(SEARCH_TERMS_INSTRUCTIONS, json({ question }));

export const answerPrompt = (question: string, items: PromptItem[], conversation: Turn[] = []) =>
  promptWithData(ANSWER_INSTRUCTIONS, json({ question, conversation, items }));

export const classifyPrompt = (message: string, conversation: Turn[]) =>
  promptWithData(CLASSIFY_INSTRUCTIONS, json({ message, conversation }));

export const draftPrompt = (description: string, items: PromptItem[], conversation: Turn[]) =>
  promptWithData(DRAFT_INSTRUCTIONS, json({ description, conversation, items }));

export const summaryPrompt = (
  item: { title: string; type: string },
  entries: Record<string, unknown>[],
  olderEntries: number,
) => promptWithData(SUMMARY_INSTRUCTIONS, json({ item, entries, olderEntries }));
