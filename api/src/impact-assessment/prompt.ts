/**
 * The contradiction prompt (BR2.2, BR2.5, NFR5.4): fixed instructions first, then the changes and
 * candidates as JSON inside U4's data section, whose random boundary content cannot close and
 * whose instructions say never to follow anything found inside it.
 */
import { z } from 'zod';
import { promptWithData } from '../ai-gateway/index.ts';
import type { Candidate } from './candidates.ts';
import { LIMITS, type ProposedChange } from './types.ts';

export const CONTRADICTION_INSTRUCTIONS = [
  "You check whether proposed changes to an organisation's approved knowledge contradict approved items.",
  'The data section holds JSON: "changes" lists what is proposed; "candidates" lists approved items.',
  'Report every candidate that a change contradicts, with its itemId exactly as given and a short explanation of at most 500 characters.',
  'Only name itemIds listed under "candidates". If nothing contradicts, return an empty list.',
  'Answer with JSON of the form {"contradictions": [{"itemId": "...", "explanation": "..."}]}.',
].join('\n');

/**
 * The model's reply. Structured output needs an object at the top, so the C5 list
 * `{ itemId, explanation }[]` is wrapped in `contradictions`.
 */
export const contradictionOutput = z.object({
  contradictions: z.array(z.object({ itemId: z.string(), explanation: z.string() })),
});
export type ContradictionOutput = z.infer<typeof contradictionOutput>;

export function contradictionPrompt(changes: ProposedChange[], candidates: Candidate[]): string {
  const data = {
    changes: changes.map((c) => ({
      action: c.action,
      ...(c.itemId ? { itemId: c.itemId } : {}),
      type: c.typeKey,
      title: c.title ?? '',
      content: (c.content ?? '').slice(0, LIMITS.candidateContent),
    })),
    candidates,
  };
  return promptWithData(CONTRADICTION_INSTRUCTIONS, JSON.stringify(data, null, 1));
}
