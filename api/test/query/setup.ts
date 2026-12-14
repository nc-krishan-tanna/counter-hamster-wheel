/**
 * U14 fixture: U5's (knowledge-graph fixture, U4's stub provider and a real AI gateway on it, the
 * real impact assessment) plus the knowledge query service wired to them, a movable clock, the
 * principals of acme and globex, and helpers to tell the model tasks apart and read their data.
 */
import type { Principal } from '../../src/access/principal.ts';
import {
  ANSWER_INSTRUCTIONS,
  CLASSIFY_INSTRUCTIONS,
  DRAFT_INSTRUCTIONS,
  SEARCH_TERMS_INSTRUCTIONS,
  SUMMARY_INSTRUCTIONS,
} from '../../src/query/prompt.ts';
import { createKnowledgeQuery, type KnowledgeQueryDeps } from '../../src/query/index.ts';
import { u5Fixture, type U5Fixture } from '../impact-assessment/setup.ts';
import type { OrgName } from '../u2-fixture.ts';

export const T0 = new Date('2026-12-10T10:00:00.000Z');
export const DAY = 86_400_000;
export const itemUrl = (id: string) => `https://acme.localhost/#/items/${id}`;

export type Task = 'search-terms' | 'answer' | 'classify' | 'draft' | 'summarise' | 'other';

/** Which U14 task a prompt belongs to, by its fixed instructions. */
export function taskOf(prompt: string): Task {
  if (prompt.startsWith(SEARCH_TERMS_INSTRUCTIONS)) return 'search-terms';
  if (prompt.startsWith(ANSWER_INSTRUCTIONS)) return 'answer';
  if (prompt.startsWith(CLASSIFY_INSTRUCTIONS)) return 'classify';
  if (prompt.startsWith(DRAFT_INSTRUCTIONS)) return 'draft';
  if (prompt.startsWith(SUMMARY_INSTRUCTIONS)) return 'summarise';
  return 'other';
}

/** The JSON inside a prompt's data section (U4's `promptWithData`). */
export function dataOf<T = Record<string, unknown>>(prompt: string): T {
  const m = /<<DATA (\w+)>>\n([\s\S]*)\n<<END DATA \1>>/.exec(prompt);
  if (!m?.[2]) throw new Error('prompt has no data section');
  return JSON.parse(m[2]) as T;
}

export interface AnswerData {
  question: string;
  items: { itemId: string; title: string; content: string }[];
}

export interface U14Fixture extends U5Fixture {
  clock: { now: Date };
  query(over?: Partial<KnowledgeQueryDeps>): ReturnType<typeof createKnowledgeQuery>;
  principal(org: OrgName, role?: string, id?: string): Principal;
  person(org: OrgName, role: string): Promise<Principal>;
  /** Scripts the stub per task: a reply function each; unscripted tasks get `{}`. */
  script(replies: Partial<Record<Task, (prompt: string) => unknown>>): void;
}

export async function u14Fixture(): Promise<U14Fixture> {
  const f = await u5Fixture();
  const clock = { now: new Date(T0) };
  const log = (line: Record<string, unknown>) => void f.logs.push(line);
  return {
    ...f,
    clock,
    query: (over = {}) =>
      createKnowledgeQuery({
        db: f.db,
        gateway: f.gateway,
        assess: (request, deadlineMs) =>
          f.assessment({ now: () => clock.now, deadlineMs }).assess(request),
        registry: f.registry,
        log,
        now: () => clock.now,
        ...over,
      }),
    principal(org, role = 'Contributor', id) {
      const s = f.s[org];
      return {
        kind: 'user',
        id: id ?? (role === 'Contributor' ? (s.contributorId ?? s.ownerId) : s.ownerId),
        role,
        organisationId: s.organisationId,
        via: 'session',
      };
    },
    async person(org, role) {
      const p = await f.addPerson(org, role);
      return {
        kind: 'user',
        id: p.id,
        role,
        organisationId: f.s[org].organisationId,
        via: 'session',
      };
    },
    script(replies) {
      f.stub.respond = (prompt) => {
        const task = taskOf(prompt);
        const reply = replies[task];
        if (reply) return reply(prompt);
        // U5's contradiction check: none found.
        return task === 'other' ? { contradictions: [] } : {};
      };
    },
  };
}
