/**
 * NFR14.3 CI check: every route in api/openapi/v1.yaml and every MCP tool must have an isolation
 * test named `isolation: <METHOD> <path>` or `isolation: tool <name>` under api/test/isolation/.
 * U4 (NFR14.2) adds the internal routes outside /v1 and the organisation tables listed below
 * (`isolation: table <name>`).
 * Exits 1 listing the missing ones.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Routes outside /v1 that act for an organisation (internal address only). */
export const INTERNAL_ROUTES = [
  'POST /internal/ai/complete',
  // U7: the worker's lookup for the `notification` email kind.
  'GET /internal/emails/notification/{subjectId}',
  // U8: the worker's sync, push, upload and the extraction hand-off routes (contract C1).
  'POST /internal/ingestion/connections/{connectionId}/sync-runs',
  'POST /internal/ingestion/sync-runs/{syncRunId}/page-check',
  'POST /internal/ingestion/sync-runs/{syncRunId}/page-commit',
  'POST /internal/ingestion/sync-runs/{syncRunId}/finish',
  'POST /internal/ingestion/connections/{connectionId}/push-setup',
  'PUT /internal/ingestion/connections/{connectionId}/push',
  'POST /internal/ingestion/connections/{connectionId}/listener',
  'DELETE /internal/ingestion/connections/{connectionId}/listener',
  'POST /internal/ingestion/connections/{connectionId}/sync-requests',
  'GET /internal/ingestion/uploads/{sourceDocumentId}',
  'POST /internal/ingestion/uploads/{sourceDocumentId}/result',
  'GET /internal/ingestion/source-documents/{sourceDocumentId}/versions/{contentHash}',
  'POST /internal/ingestion/source-documents/{sourceDocumentId}/versions/{contentHash}/release',
  // U13: the worker's export routes and the run renewal (security design, Isolation).
  'POST /internal/ingestion/sync-runs/{syncRunId}/renew',
  'GET /internal/ingestion/exports/{exportImportId}',
  'POST /internal/ingestion/exports/{exportImportId}/scan-result',
  'POST /internal/ingestion/exports/{exportImportId}/fail',
  // U9: the worker's extraction routes (contract C1 internal `extraction` tag, BR6.7).
  'POST /internal/extraction/runs',
  'POST /internal/extraction/runs/{runId}/claim',
  'POST /internal/extraction/runs/{runId}/renew',
  'POST /internal/extraction/runs/{runId}/reservations',
  'POST /internal/extraction/runs/{runId}/pause',
  'POST /internal/extraction/runs/{runId}/batches',
  'POST /internal/extraction/runs/{runId}/finish',
  'GET /internal/extraction/source-documents/{sourceDocumentId}/read-passages',
  'POST /internal/extraction/sightings',
  'GET /internal/extraction/proposals/nearby',
  // U16: the chatbot's internal routes (security design, Isolation; observations name no organisation).
  'GET /internal/chat/organisations/by-address/{address}',
  'POST /internal/chat/identities',
  'GET /internal/chat/notifications/{id}',
  'POST /internal/chat/notifications/{id}/chat-delivered',
  'POST /internal/chat/workspaces/{id}/health',
];

/** U4 (NFR14.2): organisation tables that carry their own isolation tests; U5 and U7 add theirs. */
export const ISOLATED_TABLES = [
  'ai_model_configs',
  'ai_provider_credentials',
  'risk_settings',
  'notifications',
  'notification_preferences',
  'reminder_log',
  'freshness_runs',
  // U8.
  'connections',
  'push_subscriptions',
  'source_documents',
  'source_document_versions',
  'sync_runs',
  // U12 (security design, The U8 push changes).
  'push_pending_changes',
  // U13 (security design, Isolation).
  'export_imports',
  // U17 (security design, Isolation).
  'sandbox_sessions',
  'scenario_runs',
  // U6 (security design, Isolation).
  'approval_parties',
  'approvals',
  'change_requests',
  'supports',
  'reassessment_links',
  'drafts',
  'gap_requests',
  'support_settings',
  // U14 (security design, Isolation).
  'conversations',
  'conversation_messages',
  'ask_settings',
  'life_summaries',
  // U19 (NFR14.1).
  'organisation_logos',
  // U9 (security design, Isolation).
  'extraction_documents',
  'extraction_runs',
  'read_passages',
  'extraction_statements',
  'sightings',
  'item_strength',
  'extraction_usage',
  'extraction_settings',
  // U16 (security design, Isolation).
  'chat_workspace_links',
  'chat_identity_links',
];

/**
 * U5 (infrastructure review finding 1): routes that must keep an isolation test. They are in
 * api/openapi/v1.yaml too; listing them here keeps the check even if the document moves them.
 */
export const REQUIRED_ROUTES = [
  'POST /v1/assessments',
  'GET /v1/settings/risk',
  'PUT /v1/settings/risk',
  // U7 (security design).
  'GET /v1/notifications',
  'POST /v1/notifications/{notificationId}/read',
  'GET /v1/notification-preferences',
  'PUT /v1/notification-preferences',
  'GET /v1/me/items/attention',
  'POST /v1/items/{itemId}/confirmations',
  // U8 (security design, Isolation test).
  'GET /v1/connector-kinds',
  'GET /v1/connections',
  'POST /v1/connections',
  'PATCH /v1/connections/{connectionId}',
  'DELETE /v1/connections/{connectionId}',
  'GET /v1/connections/{connectionId}/scope-options',
  'POST /v1/connections/{connectionId}/sync',
  'POST /v1/connector-push/{pushToken}',
  'POST /v1/uploads',
  'GET /v1/uploads/{sourceDocumentId}',
  'GET /v1/source-documents/{sourceDocumentId}',
  'GET /v1/source-documents/{sourceDocumentId}/raw',
  // U13 (security design, Isolation).
  'POST /v1/connections/{connectionId}/exports',
  'GET /v1/connections/{connectionId}/exports',
  'GET /v1/exports/{exportImportId}',
  'PUT /v1/exports/{exportImportId}/projects',
  // U17 (security design, Isolation).
  'POST /v1/sandboxes',
  'POST /v1/sandboxes/{sandboxId}/scenarios',
  'POST /v1/sandboxes/{sandboxId}/draft',
  // U14 (security design, Isolation).
  'POST /v1/query/answers',
  'GET /v1/conversations',
  'POST /v1/conversations',
  'GET /v1/conversations/{conversationId}',
  'DELETE /v1/conversations/{conversationId}',
  'POST /v1/conversations/{conversationId}/messages',
  'GET /v1/items/{itemId}/life-summary',
  'GET /v1/settings/ask',
  'PUT /v1/settings/ask',
  // U6 (security design, Isolation).
  'PUT /v1/proposals/{proposalId}',
  'POST /v1/proposals/{proposalId}/withdrawal',
  'POST /v1/proposals/{proposalId}/support',
  'GET /v1/settings/support',
  'PUT /v1/settings/support',
  'GET /v1/drafts',
  'POST /v1/drafts',
  'GET /v1/drafts/{draftId}',
  'PUT /v1/drafts/{draftId}',
  'DELETE /v1/drafts/{draftId}',
  'POST /v1/drafts/{draftId}/submission',
  'GET /v1/gap-requests',
  'POST /v1/gap-requests',
  'POST /v1/gap-requests/{gapRequestId}/acceptance',
  'POST /v1/gap-requests/{gapRequestId}/dismissal',
  // U19 (NFR14.1).
  'GET /v1/dead-letters',
  'POST /v1/dead-letters/{deadLetterId}/retry',
  'POST /v1/dead-letters/{deadLetterId}/discard',
  'GET /v1/directory',
  'GET /v1/users/{userId}/ownership',
  'GET /v1/invitations',
  'POST /v1/settings/organisation/logo',
  'GET /v1/organisation/logo',
  'GET /v1/signup',
  'GET /v1/signup/address-availability',
];

export function findMissing(input: {
  routes: string[];
  tools: string[];
  testNames: string[];
  /** U2 (NFR14.3): every job type needs `isolation: job <type>` too. */
  jobs?: string[];
  /** U4 (NFR14.2): organisation tables need `isolation: table <name>`. */
  tables?: string[];
}): string[] {
  const names = new Set(input.testNames);
  return [
    ...input.routes.map((r) => `isolation: ${r}`),
    ...input.tools.map((t) => `isolation: tool ${t}`),
    ...(input.jobs ?? []).map((j) => `isolation: job ${j}`),
    ...(input.tables ?? []).map((t) => `isolation: table ${t}`),
  ].filter((expected) => !names.has(expected));
}

export async function collectFromRepo(root = ROOT) {
  const doc = JSON.parse(readFileSync(join(root, 'api/openapi/v1.yaml'), 'utf8')) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const routes = [
    ...Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.keys(ops).map((method) => `${method.toUpperCase()} /v1${path}`),
    ),
    ...INTERNAL_ROUTES,
  ];
  for (const route of REQUIRED_ROUTES) if (!routes.includes(route)) routes.push(route);
  const { TOOL_NAMES } = await import(join(root, 'api/src/mcp/server.ts'));
  const dir = join(root, 'api/test/isolation');
  const testNames = readdirSync(dir)
    .filter((f) => f.endsWith('.test.ts'))
    .flatMap((f) =>
      [...readFileSync(join(dir, f), 'utf8').matchAll(/['"`](isolation: [^'"`]+)['"`]/g)].map(
        (m) => m[1] ?? '',
      ),
    );
  const { JOB_TYPES } = await import(join(root, 'db/src/queues.ts'));
  return {
    routes,
    tools: [...(TOOL_NAMES as readonly string[])],
    jobs: [...(JOB_TYPES as readonly string[])],
    tables: [...ISOLATED_TABLES],
    testNames,
  };
}

if (import.meta.main) {
  const missing = findMissing(await collectFromRepo());
  if (missing.length > 0) {
    console.error(
      `Missing isolation tests (NFR14.3):\n${missing.map((m) => `  - ${m}`).join('\n')}`,
    );
    process.exit(1);
  }
  console.log('Every route, MCP tool, job type and listed table has an isolation test.');
}
