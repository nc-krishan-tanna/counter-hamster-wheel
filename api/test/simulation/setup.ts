/**
 * U17 fixture: U5's (knowledge-graph fixture, U4's stub provider and a real AI gateway on it, the
 * real impact assessment) plus the simulation service wired to them, a movable clock, and the
 * principals of acme and globex.
 */
import { randomUUID } from 'node:crypto';
import type { Principal } from '../../src/access/principal.ts';
import {
  createSimulation,
  type Simulation,
  type SimulationDeps,
} from '../../src/simulation/index.ts';
import { u5Fixture, type PromptData, type U5Fixture } from '../impact-assessment/setup.ts';
import type { OrgName } from '../u2-fixture.ts';

export const T0 = new Date('2026-12-10T10:00:00.000Z');
export const HOUR = 3_600_000;

export interface ScenarioPromptData {
  scenario: { prompt: string };
  items: { itemId: string; type: string; title: string; content: string }[];
}

/** The JSON inside the scenario prompt's data section. */
export function scenarioData(prompt: string): ScenarioPromptData {
  const m = /<<DATA (\w+)>>\n([\s\S]*)\n<<END DATA \1>>/.exec(prompt);
  if (!m?.[2]) throw new Error('prompt has no data section');
  return JSON.parse(m[2]) as ScenarioPromptData;
}

export type { PromptData };

export interface U17Fixture extends U5Fixture {
  /** The clock the simulation reads; tests move it with `advance`. */
  clock: { now: Date };
  advance(ms: number): void;
  simulation(over?: Partial<SimulationDeps>): Simulation;
  principal(org: OrgName, role?: string, id?: string): Principal;
  /** A new active person in `org` with their own role, as a principal. */
  person(org: OrgName, role: string): Promise<Principal>;
  counts(): Promise<Record<'items' | 'item_versions' | 'links' | 'proposals', number>>;
}

export async function u17Fixture(): Promise<U17Fixture> {
  const f = await u5Fixture();
  const clock = { now: new Date(T0) };
  const log = (line: Record<string, unknown>) => void f.logs.push(line);
  return {
    ...f,
    clock,
    advance(ms) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    simulation: (over = {}) =>
      createSimulation({
        db: f.db,
        gateway: f.gateway,
        assessment: f.assessment({ now: () => clock.now }),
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
    async counts() {
      const out: Record<string, number> = {};
      for (const t of ['items', 'item_versions', 'links', 'proposals'])
        out[t] = Number((await f.su(`SELECT count(*) AS n FROM ${t}`)).rows[0]!.n);
      return out as Record<'items' | 'item_versions' | 'links' | 'proposals', number>;
    },
  };
}

export const newId = () => randomUUID();
