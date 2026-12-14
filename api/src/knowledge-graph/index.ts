/**
 * The KnowledgeGraph module (U3; contract C7). Other code imports it only through this file;
 * `KnowledgeGraphWriter` only from the decide path (U1's api/src/domain/decide.ts until U6's
 * module), enforced by the lint rule in eslint.config.js (NFR5.2).
 */
export { KnowledgeGraphWriter, approvalPartiesFor } from './writer.ts';
export type {
  ApplyApproval,
  ApplyInput,
  ApplyResult,
  ApprovalParties,
  ApprovalParty,
  ApproverTarget,
  Approvers,
  TypeChange,
} from './writer.ts';
// U14 (C7 additive): search results and citations show restricted sources as U3's item page does.
export { KnowledgeGraphReader, freshnessOf, visibleSources } from './reader.ts';
export { checkChange as checkProposalChange, checkOwners } from './validate.ts';
export { handleUserDeactivated, UNOWNED_NOTICE } from './deactivation.ts';
export { bindKnowledgeGraphMetrics } from './metrics.ts';
export { refreshKnowledgeGraphGauges } from './gauges.ts';
export type { HistoryEntry, Difference } from './history.ts';
export type { GraphKey, GraphNode } from './repo/graph.ts';
export type { ItemLink } from './repo/links.ts';
export { GRAPH_PAGE_MAX } from './repo/graph.ts';
export { SEARCH_MAX_RESULTS } from './repo/search.ts';
