/**
 * The simulation service routes and the timer use: one object built from its dependencies.
 * The organisation always comes from the principal's database transaction, never from input.
 */
import { Registry } from 'prom-client';
import type { AiGateway } from '../ai-gateway/index.ts';
import type { Db } from '../db/pool.ts';
import type { ImpactAssessment } from '../impact-assessment/index.ts';
import { createConverter } from './convert.ts';
import { createSimulationMetrics } from './metrics.ts';
import { createSandboxCreator } from './sandbox.ts';
import { createScenarioRunner } from './scenario.ts';

export interface SimulationDeps {
  db: Db;
  gateway: AiGateway;
  assessment: Pick<ImpactAssessment, 'assess'>;
  registry?: Registry;
  /** One structured line per call (metadata only). */
  log?: (line: Record<string, unknown>) => void;
  /** The clock for lifetimes and timings (tests pass their own). */
  now?: () => Date;
  newId?: () => string;
  /** The scenario's model time limit; U4's 30 seconds when left out. */
  scenarioTimeoutMs?: number;
}

export function createSimulation(deps: SimulationDeps) {
  const shared = {
    db: deps.db,
    metrics: createSimulationMetrics(deps.registry ?? new Registry()),
    log: deps.log ?? (() => undefined),
    now: deps.now ?? (() => new Date()),
  };
  return {
    createSandbox: createSandboxCreator({
      ...shared,
      assessment: deps.assessment,
      ...(deps.newId ? { newId: deps.newId } : {}),
    }),
    convertSandbox: createConverter(shared),
    runScenario: createScenarioRunner({
      ...shared,
      gateway: deps.gateway,
      ...(deps.scenarioTimeoutMs ? { timeoutMs: deps.scenarioTimeoutMs } : {}),
    }),
  };
}

export type Simulation = ReturnType<typeof createSimulation>;
