/** U14 helpers for tests through the HTTP app (routes, isolation, end-to-end stub replies). */
import { expect } from 'vitest';
import type { U2Api } from '../http/u2-harness.ts';
import { dataOf, taskOf, type AnswerData } from './setup.ts';

/** The stub's reply per U14 task; U4's connection test gets `{ ok: true }`, U5's check none. */
export function u14Replies(prompt: string): unknown {
  switch (taskOf(prompt)) {
    case 'search-terms':
      return { words: dataOf<{ question: string }>(prompt).question };
    case 'answer':
      return {
        answers: true,
        answer: 'Refunds are paid within 30 days.',
        citations: dataOf<AnswerData>(prompt).items.map((i) => ({ itemId: i.itemId })),
      };
    case 'classify':
      return { kind: 'question' };
    case 'summarise':
      return {
        overview: 'A rule.',
        entries: dataOf<{ entries: { entryId: string }[] }>(prompt).entries.map((e) => ({
          entryId: e.entryId,
          text: 'Created.',
        })),
      };
    default:
      return prompt.includes('<<DATA') ? { contradictions: [] } : { ok: true };
  }
}

/** Saves an AI model for the cookie's organisation, pointing at the stub. */
export async function saveModel(f: U2Api, cookie: string, org: 'acme' | 'globex' = 'acme') {
  const saved = await f.call({
    method: 'PUT',
    url: '/v1/settings/ai-model',
    org,
    cookie,
    body: {
      main: {
        connection: 'provider',
        provider: 'anthropic',
        model: 'acme-model',
        key: 'test-key-not-real-u14',
      },
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
}
