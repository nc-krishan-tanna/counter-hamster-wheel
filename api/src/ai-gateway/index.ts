/**
 * AIGateway (U4, contract C5): the one way the engine reaches an AI model. Other modules import
 * only from this file (C7 lint rule): the C5 interface, the settings service and the result types.
 */
export {
  createAiGateway,
  type AiGateway,
  type CompleteInput,
  type GatewayDeps,
} from './complete.ts';
export { promptWithData } from './prompt.ts';
// U8 (security design NFR5.9): connectors reach providers through the same guard.
export { createGuardedFetch, GuardError, type GuardKind } from './guarded-fetch.ts';
export type { InstallMode, Resolver } from './address-guard.ts';
export { registerAiGatewayRoutes } from './routes.ts';
export { KeyringError, parseKeyring, type Keyring } from './seal.ts';
export {
  createModelSettings,
  type ModelSettings,
  type ModelSettingsView,
  type SaveInput,
} from './settings.ts';
export type {
  ConnectionTestResult,
  ModelResult,
  Task,
  Tier,
  UnavailableReason,
  Usage,
} from './types.ts';
