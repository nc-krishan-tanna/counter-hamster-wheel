/**
 * The scenario prompt (BR3.4, NFR5.5): fixed instructions first, then the person's prompt and the
 * bounded set of items as JSON inside U4's data section, whose random boundary cannot be closed by
 * content and whose lead-in says never to follow anything found inside it.
 */
import { z } from 'zod';
import { promptWithData } from '../ai-gateway/index.ts';

export const SCENARIO_INSTRUCTIONS = [
  "You walk through a situation using an organisation's approved knowledge, as it would apply if the items below were in force.",
  'The data section holds JSON: "scenario" has the situation to walk through; "items" lists the items you may use, the first being the process.',
  'Write a short plain-language walkthrough and list in "citations" every item you used, with its itemId exactly as given and a short note of why.',
  'Only cite itemIds listed under "items". If no item applies, return an empty citations list.',
  'Answer with JSON of the form {"walkthrough": "...", "citations": [{"itemId": "...", "note": "..."}]}.',
].join('\n');

/** The model's reply: C1's walkthrough and `Citation[]` without the version mark, which U17 adds. */
export const scenarioOutput = z.object({
  walkthrough: z.string(),
  citations: z.array(z.object({ itemId: z.string(), note: z.string().optional() })),
});
export type ScenarioOutput = z.infer<typeof scenarioOutput>;

export interface SetItem {
  itemId: string;
  type: string;
  title: string;
  content: string;
}

export function scenarioPrompt(prompt: string, items: SetItem[]): string {
  return promptWithData(
    SCENARIO_INSTRUCTIONS,
    JSON.stringify({ scenario: { prompt }, items }, null, 1),
  );
}
