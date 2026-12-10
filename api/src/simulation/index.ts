/**
 * Simulation (U17, contracts C1 and C7 consumers): sandboxes assessed through U5, AI scenario runs
 * through U4, conversion of a sandbox into proposals, and the expiry timer. Other modules import
 * only from this file.
 */
export { createSimulation, type Simulation, type SimulationDeps } from './service.ts';
export { registerSimulationRoutes } from './routes.ts';
export { startSimulationTimer } from './start-timer.ts';
export type { Citation, SandboxChange, SandboxRole, SandboxSession, ScenarioRun } from './types.ts';
