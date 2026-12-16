/**
 * Extraction (U9, contracts C1 internal `extraction` tag and settings, C3 `content.changed` and
 * `content.backfill` consumer support, C5 `extract`): runs, leases, read passages, statements,
 * sightings and strength, the daily cap, the U6 apply hook and the hourly backlog check. Other
 * modules import only from this file.
 */
export {
  BACKLOG_CHECK,
  createExtraction,
  onProposalApplied,
  type Extraction,
  type ExtractionDeps,
} from './service.ts';
export { createExtractionMetrics, type ExtractionMetrics } from './metrics.ts';
export { removeConnectionSightings } from './repo.ts';
export { registerExtractionInternalRoutes, registerExtractionSettingsRoutes } from './routes.ts';
export { itemStrength, placesSeenOf, proposalSightings, seesSources } from './views.ts';
