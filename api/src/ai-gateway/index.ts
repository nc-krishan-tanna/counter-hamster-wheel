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
