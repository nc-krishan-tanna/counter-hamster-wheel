# Security Design — u15-mcp-server

Upstream: `nfr-requirements/security-requirements.md` (NFR5.1 to NFR5.11, NFR6.1, NFR9.1, NFR14.1, NFR14.2), `functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md` (C1, C2).

## SD1 Account purpose on the Principal (NFR5.1)

No migration. The pipeline rebuilds every bearer-key principal through `identity/services.ts loadPrincipal`, which already reads the account with `repo.getServiceAccount` (its columns include `purpose`). `loadPrincipal` adds `purpose: a.purpose` to the service-account principal, and the `Principal` type gains optional `purpose?: 'agent' | 'extraction'` (only service accounts set it). The worker's system principal built from internal tokens (`systemPrincipal` in `access/pipeline.ts`) sets no `purpose`. `auth_service_account` and its grants stay as they are. (NFR5.1's migration is not needed; the requirement — purpose reaches the gate — is met.)

## SD2 The /mcp gate (NFR5.2, NFR5.3, NFR5.4)

In the `/mcp` route in `api/src/app.ts`, before `handleMcpRequest`:

```text
no principal or not a service account   -> 401 unauthenticated   (mcp_refused_total{reason="unauthenticated"})
principal.purpose !== 'agent'           -> 403 forbidden         (mcp_refused_total{reason="not-agent"})
```

The second line refuses the extraction account and every pipeline system principal (no purpose). Other organisation's address (404) and suspended organisation (403) stay in the pipeline, ahead of the route. Each refusal writes one log line: `{ event: 'mcp_refused', reason, organisationId? }`, never the key (the logger already redacts `authorization`).

## SD3 Tools by role (NFR5.5)

`createMcpServer(ctx, principal, ...)` registers `search_knowledge`, `get_item`, `get_item_links`, `ask` always and `propose_change` only when `principal.role === 'Contributor'`. `TOOL_NAMES` stays the list of every tool (now five) and drives the isolation check; tests use a Contributor agent for `propose_change`. A Reader's call to `propose_change` gets the installed SDK's (1.32.2) unknown-tool reply: a result with `isError: true` and the text "Tool propose_change not found"; no handler runs and nothing is stored. Tests assert `isError: true` and that the text contains `not found`, not the exact wording or a JSON-RPC error.

## SD4 Rate limits (NFR5.8, NFR5.9)

- New `LIMITS.mcpRead = { name: 'mcp_read', windowSeconds: 60, max: 300 }`, checked with `hitLimit(db, LIMITS.mcpRead, principal.serviceAccountId)` before each read tool.
- `ask` calls the shared `limitAnswer(db, principal)` (moved from `query/routes.ts` to `query/limit.ts`; U14's routes call the same function) on `LIMITS.askAnswer` keyed on the organisation.
- Both throw `ProblemError('rate-limited')` with `retryAfter`; the MCP `tool()` wrapper puts `retryAfter` in the `isError` JSON beside `code`, `title`, `errors`.
- Accepted trade-off (functional design Q1): `ask` shares the organisation's 60 a minute with people; one busy agent can use it up for up to a minute.

## SD5 Admin list route (NFR5.7, NFR14.2)

`GET /v1/service-accounts` with `signedIn('get', '/service-accounts', 'admin')` (U2's admin action: 403 for others, including service accounts). `identity/services.ts listServiceAccounts` runs `inOrg` (organisation transaction, row-level security): `service_accounts` where `purpose = 'agent'`, left join `"user"` (Better Auth's table, outside row-level security) on `"user".id = service_accounts.created_by AND "user".organisation_id = <the organisation>` for `"user".name`, order `status = 'active' desc, created_at desc`, limit 200. Reply has no key field. Isolation test `isolation: route GET /v1/service-accounts` in `api/test/isolation/isolation.u15.test.ts`.

## SD6 The key on screen (NFR5.10)

Settings → AI agents keeps the create reply's `token` only in React component state of the "key created" dialog; closing the dialog clears it. No `localStorage`, `sessionStorage`, URL or query cache entry. The copy button uses `navigator.clipboard.writeText`. `web` has no logger for it; a test asserts storage stays empty and the list query result never holds `token`.

## SD7 Logging without words (NFR6.1)

The `tool()` wrapper writes one line per call: `{ event: 'mcp_tool', tool, serviceAccountId, organisationId, outcome, durationMs }`. Tool arguments and results are never passed to the logger. A test scans captured log lines for the question, search words and item text of a call.

## SD8 Body size (NFR5.11)

No route limit: `/mcp` keeps Fastify's 1 MB default (no global `bodyLimit` is set), which covers `propose_change`'s largest valid body (a 100 KB item body plus fields); larger gets 413. A test sends 1.1 MB and expects 413.

## SD9 Isolation (NFR14.1)

`ask` joins `TOOL_NAMES`; `api/test/isolation/isolation.u15.test.ts` holds `isolation: tool ask` (the folder `scripts/check-isolation.ts` reads).

## Summary

- The account's purpose is carried on the Principal (no migration); `/mcp` lets only agents in.
- Readers don't get the propose tool; limits are 300 reads per agent and the shared 60 answers.
- The key is shown once and never stored or logged; calls are logged without words.
