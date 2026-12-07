# Security Design — U8 ingestion framework

Designs for the security requirements in `../nfr-requirements/security-requirements.md` (NFR5.x, NFR6.x, NFR14.1). Answers are in `nfr-design-questions.md` (summary confirmed). Rules (BRx.y) are in `../functional-design/rules.md`, workflows (Wn) in `../functional-design/functional-spec.md`; contracts in `inception/contract-design/contract-summary.md` (C1, C3, C4).

## Route protection (NFR5.1, NFR5.2, NFR5.7)

| Route group | Who | How |
|---|---|---|
| `/v1/connector-kinds`, `/v1/connections/*` (all verbs), `POST /v1/connections/{id}/sync` | Admin | Existing access pipeline: session or service account, organisation from the address, then a role check `Admin`; 403 otherwise. Bodies parsed with zod `.strict()` schemas; credential fields checked against the kind's `credentialFields` |
| `POST /v1/uploads` | Contributor, Approver, Admin | Role checked in the `preHandler` hook, before `@fastify/multipart` reads the body, so a Reader gets 403 with nothing read (BR5.1) |
| `GET /v1/uploads/{id}` | Uploader or Admin | 404 for anyone else, so ids cannot be probed (BR5.5) |
| `GET /v1/source-documents/{id}` | Admin; uploader; anyone who can see a citing item | Metadata query joins U3's item versions whose `sourceRefs` name the document, under the caller's visibility; 404 when none (BR6.2) |
| `GET /v1/source-documents/{id}/raw` | Admin | Answers `{ url, expiresAt }`: a presigned link (below); 403 for others, 404 when the raw object no longer exists |
| `POST /v1/connector-push/{pushToken}` | Provider (no session) | Push design below |
| `/internal/ingestion/*` | Worker system credential | Route class `internal`, as U2, U4 and U7's internal routes: only on the internal address, only the worker's credential with `X-Organisation-Id`; Caddy never routes them |

Job payloads (C3) are zod-checked when taken; a payload that fails is dead-lettered with code `invalid-payload`.

## Credentials and secrets (NFR5.3 to NFR5.5)

- **Sealing.** Credentials (one JSON object per connection) and push signing secrets are sealed with `sealKey` from `@ce/db/ai-key-seal` (U4), with the binding `{ organisationId, credentialId: "connection:<connectionId>" }` or `"push:<connectionId>"`. They are stored in `connections.sealed_credentials` and `push_subscriptions.sealed_secret`. `credentialRef` in the entities is that column, and nothing else holds the secret. Key rotation is covered by the existing `reseal-ai-keys` start-up step, extended to these two columns.
- **To the worker.** The sync-start internal route returns the sealed value. The worker opens it with `openKey`, using the same binding, so a value moved to another connection or organisation fails to open. The opened object lives in one variable for the length of the sync, is passed to the connector, and is not kept after. The worker gets `AI_KEY_ENCRYPTION_KEYS` from its environment (infrastructure design adds it to Compose).
- **Never out.** No public route returns a credential, sealed or open; `GET /connections` returns `credentialFieldsSet: string[]` only. The response serialiser for connections is an explicit field list, so a new column cannot leak by default.
- **Provider sign-in (OAuth).** Where a kind signs in through the provider (Google, Microsoft), the OAuth exchange runs in `api` on the Admin's request, and only the resulting refresh token is sealed. The callback is protected with `state` and PKCE. U10 and U11 supply the provider details; U8 provides the flow shape.

## Push intake (NFR5.6)

1. Body limit 1 MB, set on the route, so a larger body gets 413 before anything is read.
2. Address rate limit first, through the shared `rate_limit_counters` table (`api/src/access/rate-limits.ts`): rule `connectorPushIp`, 600 per 60 s, keyed on the client address Caddy forwards from a trusted proxy. Every `api` copy shares the count; going over answers 429. Random tokens therefore cost at most one counter row per address per window.
3. Token lookup. The token is 32 random bytes, base64url. Only its SHA-256 is stored (`push_subscriptions.token_hash`, unique). A `SECURITY DEFINER` function `ingestion_push_target(token_hash)` returns `(organisation_id, connection_id, kind_id)` and nothing else, so lookup needs no organisation in advance and cannot list anything.
4. Unknown token, disabled or removed connection, or suspended organisation: answer 202 `{}`. The same code path runs a dummy verification, so the time taken is the same class as a real one. No per-token counter is written for an unknown token.
5. Token rate limit, for known tokens only: rule `connectorPushToken`, 60 per 60 s, keyed on the token hash; 429 beyond.
6. Verification. The kind's `verifyPush(headers, rawBody, secret)` runs, with the secret opened in `api` with the binding above. If invalid: 401, counted in a metric. If valid: `requestSync(connectionId, 'push')` (the run guard in `scalability-design.md`), then answer, with the challenge response when the provider asks.
7. Counter clean-up. Nothing deletes old `rate_limit_counters` rows today. U8's scheduler timer gains an hourly step that deletes rows whose window ended over an hour ago, for every rule. `ce_api` already holds `DELETE` on the table. This bounds the table whatever the push traffic.
8. The raw body is held in memory only for verification. It is never logged or stored, and the request logger for this route records only the status and the kind.

## Uploads and extraction (NFR5.8)

- **Intake (`api`).** `@fastify/multipart` streams the single file part. A counting transform aborts the stream at 25 MB + 1 byte, answers 413, and deletes the partial object. `file-type` reads the first 4 KB to detect the type. OOXML packages are told apart by their main part name. Text and Markdown must be valid UTF-8 in the first 64 KB. Anything else gets 422 before the rest is stored.
- **Extraction (`worker`, Q2).** `ce-extract` (top-level `extract/`, Q4) is spawned with `child_process.spawn`, never a shell:
  - Environment `{}`, so no keyring, database or object-store settings reach it.
  - Working folder: a fresh scratch folder under the worker's temporary folder, holding only the input file downloaded from the object store. The folder is removed in a `finally` block whatever the outcome.
  - Arguments: the input path and the output path, both inside that folder.
  - Limits: the worker kills it after 60 seconds. The tool sets its own address-space limit to 512 MB with `setrlimit` before opening the file, caps uncompressed bytes at 200 MB and package entries at 10,000, and refuses symlinks and paths that leave the package root.
  - Output: a JSON line `{ ok, text?, reason? }`, at most 5,000,000 characters of text. Anything else, or a non-zero exit, is `damaged`.
- **No network in the tool.** `extract/deny.toml` (`cargo-deny`) bans networking crates (`reqwest`, `hyper`, `tokio` net features, `ureq`, `curl`, `socket2` and similar), and CI fails when one enters the dependency tree. The tool's code opens only the two paths it was given.

## Connectors (NFR5.9, NFR5.11)

- **Lint rule.** `no-restricted-imports` for `connectors/**` forbids `@ce/db`, `pg`, `kysely`, the API client, `@ce/db/ai-key-seal` and logger modules (BR1.4).
- **Network access.** Connectors make network calls only through a `fetch` passed in the call context. A connector that uses the global `fetch` is caught by the same lint rule (`no-restricted-globals`). The passed-in `fetch` is a thin U8 wrapper around U4's `createGuardedFetch`:
  - It refuses any URL whose protocol is not `https:` with `address-not-allowed` before calling the guard, because the guard itself also allows `http:`.
  - It uses the guard's address check (private and internal addresses refused, `installMode` from the install) and attaches the call's timeout signal.
  - Size limits by call: `maxBytes` is 1 MB for `describeScopes`, `testConnection` and `listChanges` (API listings), and 25 MB + 1 byte for `fetchDocument`, matching the raw-file limit (BR3.8). A reply over the limit fails with `oversize`, which the sync records as that document skipped (`too-large`), not a connection failure.
  - The guard does not follow redirects. A connector that needs to (for example a provider's download link) re-issues the request to the new address through the same wrapper, so every hop is checked.
- **Errors.** Errors thrown by a connector are mapped to C4 codes. Their message passes the log allow-list check (below) or is replaced by the code.

## Object store (NFR5.10, NFR5.11, Q1, Q5)

- **Bucket.** One private bucket per install, `context-engine`. Keys:
  - `<organisationId>/docs/<sourceDocumentId>/<versionNumber>/text`
  - `.../raw`
  - `<organisationId>/uploads/<sourceDocumentId>`
  No anonymous access and no bucket listing.
- **Credentials.** `api` and `worker` use one install credential (`OBJECT_STORE_ACCESS_KEY`, `OBJECT_STORE_SECRET_KEY` from the environment), limited by bucket policy to this bucket.
- **Organisation check.** Every key is built by one function from the job's or request's organisation and an id; a key from a database row is checked to start with the current organisation id before use.
- **Raw download links.** `GET /source-documents/{id}/raw` presigns a `GetObject` valid for 300 seconds, with `response-content-disposition=attachment` and `response-cache-control=no-store`, using a second S3 client set to the public endpoint (`OBJECT_STORE_PUBLIC_URL`).
  - Hosted: Supabase Storage's own S3 address.
  - Self-hosted: `https://files.<install address>` (Q5). A new Caddy site block for that name proxies to the store, preserving `Host`, and allows only `GET` and `HEAD` requests carrying `X-Amz-Signature` in the query. Every other method or unsigned request answers 403 at Caddy. Caddy obtains the certificate automatically, as for the main address.
  - Each link issued is recorded in U2's admin activity log (actor, document id), because the link works for anyone holding it during its 5 minutes.
- **In transit.** Provider calls, Supabase Storage and the `files.` address are HTTPS. Inside Compose, `api` and `worker` reach the store on the private network.

## Content in logs (NFR6.1)

- **Allow-list logger.** U8 code logs through `ingestionLog(event, fields)`, whose `fields` type permits only these keys: organisationId, connectionId, sourceDocumentId, syncRunId, kindId, trigger, outcome, code, count fields and duration fields. Strings outside ids and codes are rejected at compile time.
- **Connector error messages.** Accepted only if under 200 characters and made of an allowed vocabulary (codes, HTTP status, retry-after). Otherwise only the code is kept.
- **Test.** Documents containing a planted marker string run through a full sync, a failed sync, an upload, an unreadable upload and a dead-lettered job; the captured logs, `/metrics` output and dead-letter rows must not contain the marker.

## Discard policy enforcement (NFR6.2, NFR6.3)

- **Page check.** It reads the policy in the request's transaction and assigns no raw key under discard. Page commit re-reads it. If the policy is now discard, raw references are dropped and their objects deleted in the same request (BR6.1).
- **Purge and retention jobs.** These are the W10 jobs. A test seeds both policies, switches with `delete`, runs the purge, and lists the organisation's prefix to prove only unreleased text younger than 7 days remains (AC6.5.2).

## Organisation isolation (NFR14.1)

- **Row-level security.** On `connections`, `push_subscriptions`, `source_documents`, `source_document_versions` and `sync_runs`, keyed on `organisation_id`, as every existing table is. `connector_kinds` and `connector_kind_breakers` hold no organisation data.
- **System-role functions.** Two functions run under the system role and return only what they must: `ingestion_push_target` (above) and `ingestion_account_taken(kind_id, external_account_id) -> boolean` (BR2.3).
- **Isolation test.** `scripts/check-isolation.ts` gains every new route (public and internal), every new job type (`connection.sync`, `connection.push-setup`, `upload.process` and the four `source.*` jobs), and an object-store check: organisation B's request never reads, writes or lists under A's prefix.

## Threats and answers

| Threat | Design answer |
|---|---|
| Database dump exposes tokens | Sealed columns; keyring only in the environment |
| Sealed value copied to another connection | Binding includes organisation and connection id |
| Forged or flooded push requests | Signature check, shared rate limits, 1 MB cap, uniform 202 for unknown tokens |
| Hostile upload | Type sniffing, 25 MB streaming cap, sandboxed child process with no environment, rlimit, package limits, no network crates |
| Connector reaches internal services | Guarded fetch only; lint bans global fetch and storage imports |
| Leaked download link | 5-minute expiry, attachment, Admin-only issue, recorded in the activity log |
| Object store probed through `files.` | Only signed GET and HEAD pass Caddy; no listing; private bucket |
| Cross-organisation access | RLS, organisation-prefixed keys checked before use, isolation tests |

## Sources

- `nfr-design-questions.md` Q1, Q2, Q4, Q5.
- `../nfr-requirements/security-requirements.md` NFR5.1 to NFR5.11, NFR6.1 to NFR6.3, NFR14.1.
- `../functional-design/functional-spec.md` W7, W8, W9, W10; `../functional-design/rules.md` BR1.4, BR2.3, BR3.3, BR5.1 to BR5.5, BR6.1 to BR6.3, BR7.1, BR7.2, BR7.4.
- Existing code: `db/src/ai-key-seal.ts`, `api/src/access/rate-limits.ts`, `api/src/ai-gateway/guarded-fetch.ts`, `deploy/Caddyfile`.
