# Security Requirements — U8 ingestion framework

Answers are in `nfr-requirements-questions.md` (summary confirmed). Rules referenced (BRx.y) are in `../functional-design/rules.md`, workflows (Wn) in `../functional-design/functional-spec.md`. Inception NFRs are in `inception/requirements-analysis/requirements.md`; contracts in `inception/contract-design/contract-summary.md`.

## Requirements

| ID | Requirement | Measure |
|---|---|---|
| NFR5.1 | Every public U8 route checks the caller's role on the server | No credential: 401 on every route except `POST /connector-push/{pushToken}`. Connection routes, `POST /connections/{id}/sync` and `GET /source-documents/{id}/raw`: Admin only, 403 otherwise (BR2.1, BR6.2). `POST /uploads`: Contributor, Approver or Admin; a Reader gets 403 before the body is read (BR5.1). `GET /uploads/{id}`: uploader or Admin, 404 otherwise (BR5.5). `GET /source-documents/{id}`: as BR6.2, 404 when the caller may not see it. A test covers each refusal |
| NFR5.2 | Internal routes are reachable only on the internal address | Every `/internal/ingestion/*` route accepts only the worker's system credential with `X-Organisation-Id`, as U2's, U4's and U7's internal routes do; Caddy never routes them. A test calls each through the public address and with a user's session and expects refusal |
| NFR5.3 | Connection credentials and push signing secrets are sealed at rest with the install keyring | Stored only as values sealed by `@ce/db/ai-key-seal` (the U4 implementation, bound to organisation id and connection id), using `AI_KEY_ENCRYPTION_KEYS`; never in plain text in the database, a job payload, a log, an error or the object store. Key rotation re-seals them with the same start-up check U4 uses. Test: after creating a connection, the database row holds no part of the token in plain text, and opening it with another organisation's or connection's binding fails (Q1) |
| NFR5.4 | The worker holds credentials only for one sync | `api` returns the sealed value in the sync-start answer; the worker opens it in memory, passes it to the connector, and drops the reference when the sync ends; it never writes it to disk, a log or a job. The worker gets `AI_KEY_ENCRYPTION_KEYS` from the environment like `api` (Q1). Test: the worker's log lines for a full sync, a failed sync and a connector exception contain no token |
| NFR5.5 | Credentials and secrets never reach the browser | No route answers a stored credential, sealed or open; Settings shows only which fields are set. Test: `GET /connections` and `GET /connections/{id}` hold no credential field values |
| NFR5.6 | Push requests are verified and cannot be used to probe | The push token is 32 random bytes; an unknown, disabled or removed token and a suspended organisation all answer 202 with the same body and timing class, so tokens cannot be probed; a bad signature answers 401. The push route is rate-limited to 60 requests a minute per token and 600 a minute per client address, answering 429 beyond. Bodies over 1 MB are refused with 413 before verification. The body is never stored or logged (BR3.3) |
| NFR5.7 | Every request body is validated at the boundary | Connection create and update bodies allow only known fields, with credential fields matching the kind's `credentialFields`; scope ids are checked against `describeScopes` (BR2.4); unknown fields answer 422. Job payloads are checked against their schemas (C3) |
| NFR5.8 | Uploaded files are treated as hostile | Type judged from the bytes (BR5.2); 25 MB limit enforced while streaming, so a larger body is cut off; text extraction runs in the Rust extraction tool as a separate process with a 60-second time limit, a 512 MB memory limit, 200 MB uncompressed and 10,000 package-entry limits, no network access, and only the input file and an output path open (BR5.3, Q2). Tests: a zip bomb in a `.docx`, a PDF with a recursive object graph and a truncated file each end as `damaged` without the worker crashing |
| NFR5.9 | Connector code is kept away from storage and secrets | Connector packages cannot import the database, the HTTP API client, the keyring or the logger (lint rule, BR1.4). Outgoing calls to providers use HTTPS only; connectors that accept a provider address (self-run instances) pass it through U4's address guard so a connection cannot point at internal addresses |
| NFR5.10 | Object-store access is scoped and short-lived | `api` and `worker` reach the object store with one install credential from the environment; every key starts with the organisation id (BR7.1). Raw downloads for Admins use presigned links valid for 5 minutes. The object store is never exposed through Caddy |
| NFR5.11 | Encrypted in transit | Provider calls, object-store calls when hosted (Supabase Storage) and the public push address use TLS; inside Compose, MinIO traffic stays on the private network |
| NFR6.1 | No source content in logs, metrics, payloads or errors | Log fields are an allow-list (ids, kind, codes, counts, durations); job payloads carry ids and hashes only; connector error messages pass the allow-list check or are replaced by their code (BR7.2). Test: a full sync, a failed sync, an upload and an unreadable upload of documents containing a planted marker string produce log lines, metrics and dead letters without the marker (AC6.5.3) |
| NFR6.2 | Raw content and full text go only to Admins | `GET /source-documents/{id}` returns text and the raw link only to Admins; metadata as BR6.2; 403 for a non-Admin asking for raw content (AC6.5.1) |
| NFR6.3 | The discard policy keeps no raw content | Under `discard-raw-keep-excerpt`, no raw key is assigned; text is removed when released or after 7 days; an upload's file is deleted when processing ends (BR6.1). Switching to discard with "delete" removes stored raw content and released or old text (BR6.3). Test: after the purge job, no object of that organisation remains except text not yet released and younger than 7 days (AC6.5.2) |
| NFR14.1 | Organisations stay apart | Row-level security keyed on the organisation on `connections`, `push_subscriptions`, `source_documents`, `source_document_versions` and `sync_runs`; `connector_kinds` holds no organisation data. The tenant-uniqueness check (BR2.3) runs under the system role and answers yes or no only. Object keys are prefixed by organisation. The isolation check covers every new route, both internal and public, and every new job type: organisation B never reads, syncs, uploads to, downloads from or removes A's data |

## Threats considered

| Threat | Answer |
|---|---|
| A stolen database dump exposes provider tokens | NFR5.3 |
| A compromised worker leaks every organisation's tokens | NFR5.4 limits exposure to the syncs it runs; the keyring is still needed to open them |
| Forged push requests trigger syncs or probe for connections | NFR5.6 |
| A malicious upload crashes the worker or exhausts memory | NFR5.8 |
| A connector leaks content or credentials into logs | NFR5.9, NFR6.1 |
| A connection pointed at an internal address (request forgery) | NFR5.9 |
| A Contributor reads raw chat or transcripts | NFR6.2 |
| One organisation connects another's Slack workspace or reads its sources | BR2.3, NFR14.1 |

## Sources

- `nfr-requirements-questions.md` Q1, Q2.
- `../functional-design/rules.md` BR1.4, BR2.1, BR2.3, BR2.4, BR3.3, BR5.1, BR5.2, BR5.3, BR5.5, BR6.1 to BR6.3, BR7.1, BR7.2.
- `inception/requirements-analysis/requirements.md` NFR5, NFR6, NFR14.
- `inception/contract-design/contract-summary.md` C1 (worker access, organisations), C3, C4.
