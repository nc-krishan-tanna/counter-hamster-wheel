/**
 * U9 prompts and output shapes (security design SC5; C5 `extract` gains these two shapes). Source
 * passages, candidate items and nearby proposals always go in the data section (NFR6.6); output
 * ids are checked against the list sent, so an id the model invents is dropped.
 */
import { z } from 'zod';
import { promptWithData } from '@ce/api/ai-gateway/index';

const lines = (...l: string[]) => l.join('\n');
const json = (value: unknown) => JSON.stringify(value);

export const STATEMENTS_INSTRUCTIONS = lines(
  'You find the rules, decisions and process steps an organisation states in its own documents.',
  'The data section holds JSON with "passages": each has an "index", its "text", and the text "before" and "after" it for context only.',
  'Return {"statements": [...]}: one entry per rule, decision or process step stated in a passage\'s "text".',
  'Each entry: "kind" (rule, decision or process-step), "confidence" (high, medium or low) that it is a real rule',
  'of the organisation, "passage" (the index it came from) and "wording" (one plain sentence stating it).',
  'Chat, questions and opinions are not statements. Return an empty list when there are none.',
);
export const statementsOutput = z.object({
  statements: z
    .array(
      z.object({
        kind: z.enum(['rule', 'decision', 'process-step']),
        confidence: z.enum(['high', 'medium', 'low']),
        passage: z.number().int().min(0),
        wording: z.string().min(1).max(500),
      }),
    )
    .max(200),
});
export type FoundStatement = z.infer<typeof statementsOutput>['statements'][number];

export const COMPARE_INSTRUCTIONS = lines(
  "You compare one statement found in a document with an organisation's existing knowledge items.",
  'The data section holds JSON: the "statement", the "itemTypes" allowed and the candidate "items" (itemId, title, content).',
  'Answer with JSON: "decision" is already-says (an item already states it), changes-item (it changes one item)',
  'or new-item (no item covers it); "targetItemId" is that item\'s itemId exactly as given, or null for new-item;',
  '"related" lists up to 5 other itemIds it relates to; for changes-item, "content" is the item\'s whole new content;',
  'for new-item, "title", "type" (one of itemTypes) and "content" describe the new item. Use null where not needed.',
);
export const compareOutput = z.object({
  decision: z.enum(['already-says', 'changes-item', 'new-item']),
  targetItemId: z.string().max(64).nullable(),
  related: z.array(z.string().max(64)).max(5),
  title: z.string().max(200).nullable(),
  type: z.string().max(64).nullable(),
  content: z.string().max(20_000).nullable(),
});
export type Compared = z.infer<typeof compareOutput>;

export const SAME_INSTRUCTIONS = lines(
  'You say which earlier proposals make the same change as a new statement, in any wording.',
  'The data section holds JSON: the "statement" and the "proposals" (proposalId, title, content).',
  'Answer {"same": [...]} with the proposalIds, exactly as given, that make the same change; an empty list when none do.',
);
export const sameOutput = z.object({ same: z.array(z.string().max(64)).max(10) });

export interface PromptPassage {
  index: number;
  text: string;
  before: string;
  after: string;
}

export const statementsPrompt = (passages: PromptPassage[]) =>
  promptWithData(STATEMENTS_INSTRUCTIONS, json({ passages }));

export const comparePrompt = (
  statement: string,
  itemTypes: string[],
  items: { itemId: string; title: string; content: string }[],
) => promptWithData(COMPARE_INSTRUCTIONS, json({ statement, itemTypes, items }));

export const samePrompt = (
  statement: string,
  proposals: { proposalId: string; title: string | null; content: string | null }[],
) => promptWithData(SAME_INSTRUCTIONS, json({ statement, proposals }));
