/**
 * ImpactAssessment (U5, contract C7): blast radius, contradiction check and risk level for a
 * proposed change. Other modules import only from this file: `assess`, the risk-settings service,
 * the C7 types and, for app.ts, the route registration.
 */
export { createImpactAssessment, type AssessDeps, type ImpactAssessment } from './assess.ts';
export { registerImpactAssessmentRoutes } from './routes.ts';
export { createRiskSettings, type RiskSettingsService, type RiskSettingsView } from './settings.ts';
export type {
  ActorRole,
  Assessment,
  AssessmentRequest,
  Contradiction,
  ProposedChange,
  RiskLevel,
  Subject,
} from './types.ts';
