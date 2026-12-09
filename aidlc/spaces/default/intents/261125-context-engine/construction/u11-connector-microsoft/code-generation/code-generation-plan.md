# Code Generation Plan — U11 Microsoft 365 connector

## Summary

- Builds: the `microsoft-365` connector in `@ce/connectors` (credentials, MSAL tokens over `ctx.fetch` with the `roles` check, Graph client, scope listing, drive feeds, channel and group-chat passes, organiser transcripts, document fetch, drive-root push), its ESLint guard, and three additive U8 changes: pending push tokens (migration `0019`), the push handshake with query, and raw-only Office/PDF documents extracted in U8's sandbox
- Touches: `connectors/src/microsoft/` (new), `connectors/src/registry.ts`, `connectors/src/contract.ts`, `connectors/docs/connector-contract.md`, `connectors/package.json`, `package-lock.json`, `eslint.config.js`, `db/src/migrations/0019_push_pending.ts`, `db/src/migrate.ts`, `db/src/schema.ts`, `api/src/ingestion/` (`repo.ts`, `push-service.ts`, `push-intake.ts`, `routes.ts`, `wire.ts`), `worker/src/ingestion/` (`push-setup-handler.ts`, `sync-handler.ts`, `upload-handler.ts`, new `extract.ts`), the `test-fixture` connector, contract C4 text
- Tests: about 130 TypeScript tests in `*.u11.test.ts` files (encoding, credentials, tokens and permissions, client and errors, scopes, drive feeds, Teams passes, fetch, push, registry and guards, leak tests, migration, repository, push intake and setup, raw-only extraction), all against a fake Microsoft behind `ctx.fetch`; no test calls Microsoft
- Adds: 1 element no requirement asks for by name: `pushToken` on the `failed` and `renewed` push reports; see Assumptions

Stories: US1.2 "Connect Microsoft 365" (AC1.2.1 to AC1.2.3), U11's share of FR5.3, FR5.7, FR5.8, FR12.2 and FR12.4. Settings screens and setup help are U19. Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). There is no frontend layer: U11 is a library, and its U8 changes have a database, a repository and an API layer.

## Checked against current documentation (tech-stack Risks)

Checked on 2026-12-08 against Microsoft Learn and the msal-js source (`dev` branch):

- **MSAL network client: confirmed.** `@azure/msal-node` 7.2.4 (depends on `@azure/msal-common` 16.18.0 and `jsonwebtoken`) accepts `system.networkClient` implementing `sendGetRequestAsync` and `sendPostRequestAsync`, returning `{ headers, body, status }`. For `https://login.microsoftonline.com/<tenant>` it uses built-in metadata, so client credentials only POST to `/<tenant>/oauth2/v2.0/token`; a test asserts no other request is made. Token errors arrive as `ServerError` with the AADSTS number in `errorNo` (`700016` unknown app, `90002` unknown tenant, `7000215` invalid secret, `7000222` expired secret): BR1.3 maps on `errorNo`. Pinned `"@azure/msal-node": "7.2.4"`.
- **`roles` claim: documented; decided (Q1 A).** Client-credential tokens carry the granted application permissions in `roles` and the tenant in `tid` (access token claims reference). Microsoft advises clients to treat tokens as opaque; the person chose to read the claim anyway (Q1 A, below), with no extra permission. A token whose payload does not decode or has no `roles` gives `auth-expired` 'Microsoft returned a token U11 cannot check; try again or contact support', never a guess.
- **Teams messages: confirmed, with one design note.** `GET /teams/{t}/channels/{c}/messages` works app-only with `ChannelMessage.Read.All`; results come newest change first across each reply chain, `$top` at most 50, replies not included (read through `/messages/{id}/replies`). Channel `delta` is no longer documented in v1.0, so BR3.6 pages the list until it reaches messages older than `chatSince` minus 10 minutes, as designed (no delta). `GET /chats/{id}/messages` with `$filter` and `$orderby` both on `lastModifiedDateTime` works app-only with `Chat.Read.All`. Chats are listed per user (`/users/{id}/chats?$filter=chatType eq 'group'`), as BR2.2 already says. **The Teams APIs are no longer metered** (since 25 August 2025). Microsoft's protected-API page is gone, so whether a tenant needs Microsoft's approval is unconfirmed; a refusal is handled by the 403 check either way.
- **Transcripts: confirmed for organisers, with two tenant settings.** `GET /users/{o}/onlineMeetings/getAllTranscripts(meetingOrganizerUserId='{o}',startDateTime=...)` is in v1.0 with `OnlineMeetingTranscript.Read.All`; it needs an application access policy for the organiser, and the tenant must allow Graph access to transcripts (else 403 `GraphAccessToTranscriptsDisabled`). Content: `/transcripts/{id}/content?$format=text/vtt`; when speaker attribution is off it answers 403 `SpeakerAttributionNotAllowed`, and U11 retries once with `Accept: application/vnd.microsoft.graph.transcript+text`. `GraphAccessToTranscriptsDisabled` gets its own BR1.3 message ('the tenant does not allow apps to read meeting transcripts'). **It does not cover channel meetings: BR3.8 is left for later (Q2 A, below).**
- **Drive push and delta: confirmed.** Subscriptions on `/drives/{id}/root` with `changeType: updated` work app-only for SharePoint and OneDrive for Business; maximum expiry 42,300 minutes; `clientState` up to 128 characters (U11's is 43). The handshake is a POST with `validationToken` in the query, answered 200 `text/plain` with the token within 10 seconds. Delta token length is undocumented (examples 100 to 150 characters): the 20-feed and 10-feed caps stand, and the size check refuses rather than cuts (NFR4.13). An expired delta token (Graph 410 `resyncRequired`) restarts that feed's full listing. `@microsoft.graph.downloadUrl` is pre-authenticated for an hour; `/content` answers 302 to it, which `ctx.fetch` does not follow, so U11 reads the item with `$select` including `@microsoft.graph.downloadUrl` and downloads from it (security design, Outbound calls).
- **Permissions: confirmed.** All ten BR1.4 names exist as application permissions.
- **`html-to-text`: confirmed.** Latest 10.0.1 ships no types; `@types/html-to-text` 9.0.4 types the same `convert()` API. Pinned `"html-to-text": "10.0.1"` (dependencies) and `"@types/html-to-text": "9.0.4"` (devDependencies).

## Decisions taken while planning (asked 2026-12-08, message ab17c5da)

- **Q1 A. Read the roles in the token.** No `Application.Read.All`; BR1.4 is unchanged.
- **Q2 A. Leave channel meetings for later.** `describeScopes` offers people and groups as meeting options, not `channelmeetings:` (BR2.3 narrowed); BR3.8 is not built in this Unit and is listed as `Deferred` in the traceability. A follow-up adds it once a route is proven on a real tenant.

## Review follow-ups carried into this plan

- NFR design review (Minor, R-01 of `../nfr-design/reviews/review-01.md`): `subscribed` stores `tokenHash(body.pushToken)` as today and clears the pending columns only when the pending hash equals it; `failed` and `renewed` clear pending only when it matches the job's token (Steps 6, 7, 33, 34). A failed renew fallback leaves an active row with a dead subscription id, which heals at the next plan (renew answers `not-supported`, then a fresh subscribe); a test covers it.
- NFR design review (Minor): migration `0019` drops and recreates `ingestion_push_target` (return columns change), with `SECURITY DEFINER`, `SET search_path`, `REVOKE` and `GRANT` again (Steps 3, 4).
- NFR design review (Minor): extraction lives in `worker/src/ingestion/upload-handler.ts`; the raw-only path reuses it, and the sync handler's empty-text skip is bypassed for raw-only documents (Steps 36, 37).
- NFR design review (Minor): the code-generation traceability lists every tech-stack NFR id (Step 40).
- Infrastructure design review (Minor): `db/test/ingestion-schema.u8.test.ts` expects three columns from `ingestion_push_target`; Step 3 updates it. A repository test runs the older `getPushSubscription` reading on a row with a null `token_hash` (Step 6). `@types/html-to-text` is pinned (above); a registry test checks both runtime dependencies are exact pins (Step 30).

## Steps

### Setup

- [x] **Step 1. Structure.**
  - Create `connectors/src/microsoft/` with `index.ts`, `manifest.ts`, `credentials.ts`, `cursor.ts`, `token.ts`, `client.ts`, `schemas.ts`, `errors.ts`, `scopes.ts`, `drives.ts`, `chats.ts`, `meetings.ts`, `vtt.ts`, `html.ts`, `fetch-document.ts`, `push.ts` (security design, Module and boundary). Empty exports only.
  - Add `"@azure/msal-node": "7.2.4"` and `"html-to-text": "10.0.1"` to `dependencies` and `"@types/html-to-text": "9.0.4"` to `devDependencies` in `connectors/package.json`; run `npm install` to update `package-lock.json` (NFR12.13, NFR12.14).
  - In `eslint.config.js`, add the block for `connectors/src/microsoft/**` after U8's connector block: `no-restricted-globals` for `fetch`, `XMLHttpRequest`, `WebSocket`; `no-restricted-imports` with U8's `connectorForbidden` patterns plus `node:http`, `node:https`, `node:net`, `node:tls`, `node:dgram`, `http`, `https`, `net`, `tls`, `dgram`, `undici`, `axios` (NFR5.22).
- [x] **Step 2. Test runner readiness.**
  - Add `connectors/test/microsoft/fake-microsoft.ts`: an in-memory fake answering through a `ctx.fetch` function, with routes for the token endpoint and Graph (`users`, `users/{id}/drive`, `users/{id}/chats`, `groups`, `groups/{id}/transitiveMembers`, `sites`, `sites/{id}/drives`, `drives/{id}/root/children`, `drives/{id}/items/{id}`, `drives/{id}/items/{id}/children`, `drives/{id}/root/delta`, `teams`, `teams/{t}/channels`, `teams/{t}/channels/{c}/messages` and `/replies`, `chats/{id}`, `chats/{id}/messages`, `users/{o}/onlineMeetings/getAllTranscripts(...)`, `users/{o}/onlineMeetings/{m}`, `.../transcripts/{id}/content`, `subscriptions`, `subscriptions/{id}`) and a download host. It issues unsigned test tokens with a scripted `tid` and `roles`, records every request, scripts the errors in `unit-test-instructions.md`, pages through `@odata.nextLink` and `@odata.deltaLink`, and delays by a fake clock. Seeded with made-up tenants, people, sites, files, messages and transcripts (NFR11.4).
  - Add `connectors/test/microsoft/helpers.ts` (a call context with the fake fetch, an `AbortSignal`, a fake clock, a secret from `randomBytes`).
  - Run `npx vitest run --coverage.enabled=false u11.test` and record that it runs (no U11 tests yet).

### Data model: migration 0019 (U8 change, NFR5.24)

- [x] **Step 3. Red.** `db/test/push-pending.u11.test.ts`, and update `db/test/ingestion-schema.u8.test.ts` for the new function shape:
  - After `0019`, `push_subscriptions` has `pending_token_hash text` (unique) and `pending_since timestamptz`, both nullable, and `token_hash` is nullable and still unique (NFR5.24).
  - `ingestion_push_target(hash)` returns `organisation_id`, `connection_id`, `kind_id`, `pending`: `pending` false for a `token_hash` match; true for a `pending_token_hash` match within 10 minutes of `pending_since`; no row for an older pending hash.
  - The function is `SECURITY DEFINER`, callable by `ce_api`, not by PUBLIC; row-level security still isolates `push_subscriptions` by organisation (NFR14.1).
  - Rows written before `0019` keep working (fixture rows from `0018`).
  - Record the failing output.
- [x] **Step 4. Green.** `db/src/migrations/0019_push_pending.ts` (add the two columns, drop `NOT NULL` on `token_hash`, `DROP FUNCTION ingestion_push_target(text)` and create it again with the `pending` column, `SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE ... TO ce_api`); register it in `db/src/migrate.ts`; `PushSubscriptionsTable` in `db/src/schema.ts` gains `pending_token_hash: string | null`, `pending_since: Date | null`, and `token_hash: string | null`.
- [x] **Step 5. Refactor** while green.

### Repository: pending push tokens (U8 change)

- [x] **Step 6. Red.** `api/test/ingestion/push-repo.u11.test.ts`:
  - `setPendingPushToken(trx, connectionId, hash, now)` creates the row when there is none, or sets only the pending columns on an existing row, leaving `token_hash`, subscription id and sealed secret untouched.
  - `upsertPushSubscription` (on `subscribed`) stores the reported token's hash as `token_hash` with id, expiry and secret, and clears the pending columns only when the pending hash equals it.
  - `clearPendingPushToken(trx, connectionId, hash)` clears the pending columns only when they hold that hash, and deletes the row when it then has no `token_hash`.
  - `getPushSubscription` reads a row with a null `token_hash` without error (older code on the new schema; infrastructure review).
  - Record the failing output.
- [x] **Step 7. Green.** `api/src/ingestion/repo.ts`: the two new functions and the `upsertPushSubscription` change.
- [x] **Step 8. Refactor** while green; `api/test/ingestion/repo.u8.test.ts` stays green.

### Connector data shapes: cursor, subscription id, credentials, answer schemas

- [x] **Step 9. Red.** `connectors/test/microsoft/encoding.u11.test.ts`, `credentials.u11.test.ts`:
  - MicrosoftCursor round-trips through base64url JSON with `version: 1` (`entities.md`: `phase`, `scopesDigest`, `driveTokens`, `fullListing {feedIndex, skipToken}`, `chatSince`, `chatPosition`, `meetSince`, `meetPosition`, `meetSeen`); one that does not decode, has another version or is over 4,000 characters reads as null (NFR5.25, BR3.1); near the limit `meetSeen` is cut oldest first; delta tokens that alone do not fit throw `not-supported` with NFR4.13's message (BR3.4).
  - MicrosoftSubscription (Graph subscription ids) round-trips; a bad one reads as null; over 400 characters does not fit (BR5.5).
  - `scopesDigest` is the same for the same scopes in any order.
  - Credentials: GUID `tenantId` and `clientId`, secret 1 to 500 characters; each failure gives `auth-expired` naming the field without its value (NFR5.25, BR1.2).
  - Answer schemas: a drive item, a delta page, a channel message, a chat, a transcript and a user with extra fields parse to only what U11 reads; a missing required field fails.
  - Record the failing output.
- [x] **Step 10. Green.** `cursor.ts` (NFR12.16), `credentials.ts` (MicrosoftCredentials), `schemas.ts` (DriveItemView, ChannelThreadView, ChatDayView, TranscriptView and the answer shapes).
- [x] **Step 11. Refactor** while green.

### Calls to Microsoft: client, errors, tokens and permissions

- [x] **Step 12. Red.** `client.u11.test.ts`, `errors.u11.test.ts`, `token.u11.test.ts`:
  - The client builds URLs only under `https://graph.microsoft.com/v1.0` with encoded path parts; a `nextLink` or `deltaLink` to another host or `http:` gives `unavailable`; the cursor keeps only the delta link's `token` (NFR5.22).
  - Errors per BR6.1: token refusals map on `errorNo` to BR1.3's messages; 401 gives `auth-expired`; 429 and 503 with `Retry-After` give `rate-limited` with its seconds, else 60; other 5xx and network errors give `unavailable`; an aborted signal gives `timeout`; a schema mismatch gives `unavailable`; 410 `resyncRequired` restarts that feed. Messages hold no Graph error body (NFR6.6).
  - 403 check (NFR5.26, security design): the first 403 of a call mints one fresh token; a missing BR1.4 permission gives `auth-expired` naming it; none missing gives the caller's refusal; a second 403 in the same call mints nothing more; `GraphAccessToTranscriptsDisabled` gives its BR1.3 message.
  - Token: MSAL's network adapter sends the request through `ctx.fetch` to `login.microsoftonline.com/<tenant>/oauth2/v2.0/token` only, with the `.default` scope; `roles` and `tid` are read from the payload; a token without `roles` gives `auth-expired` (Q1 A).
  - Cache (NFR5.21, BR6.3): reuse for the same tenant, client and secret; not within 5 minutes of expiry; a changed secret gets no cached token; never past 1,000 entries; `useCache: false` always mints and never writes.
  - A response read stops past its byte limit (25 MB file, 4 MB message page, 1 MB otherwise).
  - Record the failing output.
- [x] **Step 13. Green.** `client.ts`, `errors.ts`, `token.ts` (GraphAccessToken, BR6.1 to BR6.3).
- [x] **Step 14. Refactor** while green.

### Business logic: connect and scope options

- [x] **Step 15. Red.** `connect.u11.test.ts`, `scopes.u11.test.ts`:
  - `testConnection` (AC1.2.1, AC1.2.3, BR1.2): with every permission it returns `tid` as `externalAccountId` after one page of users, in at most 3 requests, and always mints fresh; each missing permission is named; unknown tenant, unknown app and refused or expired secret give their BR1.3 messages; a `tid` different from `tenantId` is refused (NFR14.5).
  - `describeScopes` (AC1.2.2, BR2.1 to BR2.3): sites, libraries, folders three levels deep labelled by path, OneDrives and their top folders; teams' channels, then group chats found through active users, each once, never one-to-one or meeting chats; meeting options are groups then people only (Q2 A: no `channelmeetings:`); each kind cut at 2,000; group chats stop at 20 seconds and the whole call at 25 seconds on the fake clock, returning what it has (NFR4.13).
  - Record the failing output.
- [x] **Step 16. Green.** `scopes.ts` (ScopeOption), `testConnection` and `describeScopes` in `index.ts`; `manifest.ts` (MicrosoftManifest: kind `microsoft-365`, webhook push, folder, channel and meeting scope kinds, `tenantId`, `clientId` and secret `clientSecret` fields, frozen `REQUIRED_PERMISSIONS`; BR1.1, BR1.4).
- [x] **Step 17. Refactor** while green.

### Business logic: drive feeds

- [x] **Step 18. Red.** `drives.u11.test.ts`:
  - Feeds: a site scope gives one feed per library; scopes on one drive share a feed; more than 20 feeds gives `not-supported` (BR2.7, BR3.4).
  - Null or stale cursor: each feed's delta is read from the start; only files under a chosen scope up to 50 levels are reported, once, with the first scope (BR2.4, BR2.5); folders and packages are skipped; the feed's token is kept; then `chatSince` and `meetSince` are set 30 days back (BR3.1).
  - Incremental: changes per feed from its token; a deleted item is a delete; a file moved out of scope is not reported; a new feed is listed in full first (BR3.2, BR3.3).
  - Each call stops at `pageSize` and 45 seconds with `hasMore` true and the cursor at the next unread position (BR3.4, NFR4.13).
  - A chosen site, drive or folder answering 404, or 403 with all permissions, gives `not-supported` naming its scope and reports no deletes (BR3.5).
  - Record the failing output.
- [x] **Step 19. Green.** `drives.ts` (DriveFeed), the drive part of `listChanges` in `index.ts`.
- [x] **Step 20. Refactor** while green.

### Business logic: channel, chat and transcript passes

- [x] **Step 21. Red.** `chats.u11.test.ts`, `meetings.u11.test.ts`:
  - Channels: root messages changed at or after `chatSince` minus 10 minutes are found by paging the newest-first list until older; one upsert per conversation as `thread:<team>:<channel>:<root>`; a deleted root is a delete; a channel or chat not chosen is never requested (BR3.6, AC1.2.2).
  - Group chats: messages filtered and ordered by `lastModifiedDateTime`; one upsert per UTC day as `chatday:<chat>:<day>`.
  - More than 200 channel-kind scopes gives `not-supported` (BR3.4); a long pass pages through `chatPosition` with no conversation dropped, and `chatSince` moves to the pass start when done; a fixture with 200 busy conversations and fake per-request delays records the page at which the last conversation is reached (NFR1.3, R-05).
  - Transcripts: organisers are chosen people plus enabled transitive members of chosen groups, deduplicated and sorted (BR3.9); transcripts created since `meetSince` minus 24 hours are reported once as `meet:<organiser>:<meeting>:<transcript>` via `meetSeen`; an organiser answering 403 or 404 is skipped; every organiser refused gives the BR1.3 access-policy message; a long organiser list pages through `meetPosition` (BR3.7).
  - A Teams scope refused with all permissions present fails the whole call, naming the scope (security design, Refused scopes); a connection with only folder scopes makes no Teams request.
  - Record the failing output.
- [x] **Step 22. Green.** `chats.ts`, `meetings.ts`, the Teams part of `listChanges` in `index.ts`.
- [x] **Step 23. Refactor** while green.

### Business logic: reading one document

- [x] **Step 24. Red.** `fetch.u11.test.ts`, `vtt.u11.test.ts`, `html.u11.test.ts`:
  - DOCX, PPTX, XLSX and PDF (by `mimeType`, or by extension when it is missing or `application/octet-stream`, NFR12.15) give raw-only documents: `raw`, `mediaType`, no `text`, kind `document` (BR4.1); downloaded from `@microsoft.graph.downloadUrl` through `ctx.fetch`.
  - Text and Markdown give `text` (invalid UTF-8 replaced) and `raw` with the type (BR4.2); other types give `not-supported` naming the type (BR4.3); over 25 MB is refused before download, and a 26 MB stream stops at the limit.
  - `thread:` gives root and replies oldest first as '<author> (<time>):' blocks, deleted replies left out, title, link, author and latest time per BR4.4; a deleted root gives `not-supported`.
  - `chatday:` gives that UTC day's messages per BR4.5; none left gives `not-supported`.
  - `meet:` gives '<speaker>: <words>' lines with one speaker's consecutive cues joined, from WebVTT; `SpeakerAttributionNotAllowed` retries once with the plain transcript type; title, link, author, time per BR4.6; a deleted transcript gives `not-supported`.
  - HTML bodies keep line breaks and list items; mentions become names; attachments, cards and images become their markers; system messages are left out (BR4.7).
  - Title, link and author cut at 500, 2,000 and 200; past 5,000,000 characters gives `not-supported` without building the rest (BR4.8, NFR4.13).
  - Record the failing output.
- [x] **Step 25. Green.** `fetch-document.ts`, `vtt.ts`, `html.ts` (`html-to-text`), `fetchDocument` in `index.ts` (NFR10.10: one document refused alone).
- [x] **Step 26. Refactor** while green.

### Business logic: push

- [x] **Step 27. Red.** `push.u11.test.ts`:
  - `subscribe` creates one subscription per drive feed on `/drives/{id}/root`, `changeType: updated`, the callback, `clientState` the secret, expiry 42,300 minutes; returns the earliest expiry and a 43-character secret; no feeds gives `not-supported`; more than 10 feeds is refused before any create; one failed create deletes those made and throws its code (BR5.1, BR5.5, NFR5.23).
  - `renew` extends each; a 404 gives `not-supported` (BR5.2). `unsubscribe` deletes each; 404 counts as deleted; a bad id returns with nothing deleted (BR5.3, NFR5.25).
  - `verifyPush`: a 1 to 1,024 printable-character `validationToken` echoes as 200 `text/plain`, also with an empty secret; empty, longer or non-printable is invalid; otherwise an empty secret, an unparseable body, an empty `value` list, or any `clientState` of the wrong length or value is invalid; all matching is valid (BR5.4, NFR5.23).
  - Record the failing output.
- [x] **Step 28. Green.** `push.ts`, the four push operations in `index.ts`.
- [x] **Step 29. Refactor** while green.

### Connector entry, registry and guards

- [x] **Step 30. Red.** `registry.u11.test.ts`, `guards.u11.test.ts`:
  - The registry lists `microsoft-365` once and U8's start-up contract check accepts it (`connectors/test/check.u8.test.ts` stays green) (BR1.1, NFR12.11); `connectors/package.json` pins both runtime dependencies exactly.
  - Every C4 operation passes with `globalThis.fetch` replaced by a stub that throws; every request's origin is the token host, Graph or the fixture download host (NFR5.22).
  - ESLint (Node API `lintText` with a path under `connectors/src/microsoft/`) rejects a planted global `fetch` and a `node:https` import.
  - `REQUIRED_PERMISSIONS` equals BR1.4 and no file under `connectors/src/microsoft/` names a permission containing `Write` (NFR5.19).
  - Leak tests: a secret, tenant and client with a planted marker, and fixtures with a marker in file names, message bodies, chat topics and meeting subjects; every error path throws messages without the marker, and the secret marker appears only in the token request body (NFR5.20, NFR6.6).
  - Record the failing output.
- [x] **Step 31. Green.** Register the connector in `connectors/src/registry.ts`; fix whatever the guards find.
- [x] **Step 32. Refactor** while green.

### API: pending push tokens and the handshake (U8 change, NFR5.24, BR5.6)

- [x] **Step 33. Red.** `api/test/ingestion/push-pending.u11.test.ts`, `worker/test/ingestion/push-setup.u11.test.ts`, using U8's fixtures and the `test-fixture` connector with a scripted `verifyPush`:
  - `plan()` for `subscribe` and for `renew` stores the new token's hash as pending; the active token, id and secret stay.
  - The route passes the query (string values, at most 10 keys) to `pushIntake` and `verifyPush`; a POST with no body or a `text/plain` body is accepted.
  - A handshake to a pending token gets the echo and queues nothing; a notification to a pending token gets 202, queues nothing and records no push; a pending token older than 10 minutes gets 202 as unknown; the per-token rate limit applies.
  - `subscribed` makes the token active; `failed` after a first subscribe leaves no row; `failed` after a renew leaves the active row, id and secret; two overlapping plans never leave a token Graph was not given active; a renew fallback that fails leaves the dead-id row, and the next plan subscribes afresh.
  - An active token behaves as today, including 401 on `valid` false; a Google push (no query) is unchanged.
  - Record the failing output.
- [x] **Step 34. Green.**
  - `connectors/src/contract.ts`: `verifyPush` input gains `query: Record<string, string>`.
  - `api/src/ingestion/routes.ts` passes `r.query`; `push-intake.ts` adds the pending branch before the inactive check; `push-service.ts` stores pending in `plan()` and uses the repository changes in `record()`; `wire.ts`: the `failed` and `renewed` report bodies gain optional `pushToken`.
  - `worker/src/ingestion/push-setup-handler.ts` sends `pushToken` with `failed` and `renewed`.
  - `test-fixture` connector: scripted `verifyPush` with a challenge.
- [x] **Step 35. Refactor** while green; U8's and U10's existing push tests stay green.

### Raw-only documents in U8 (BR4.1, NFR6.8)

- [x] **Step 36. Red.** `worker/test/ingestion/sync-raw.u11.test.ts`, `connectors/test/contract.u11.test.ts`, using the `test-fixture` connector returning a raw-only document and the `ce-extract` stand-in:
  - `fetchedDocumentSchema` accepts a document with `raw` and an extractable `mediaType` and no `text`; one with neither, or `raw` of another type and no `text`, is a contract violation.
  - The sync handler runs the extractor on raw-only bytes, then stores the extracted text as any other document; empty extracted text is skipped as `empty`; an extractor failure is skipped and counted as `unreadable`; it is not skipped as `empty` before extraction.
  - With the keep-raw policy off, no raw object is stored; with it on, the bytes are stored as today.
  - Record the failing output.
- [x] **Step 37. Green.**
  - `connectors/src/contract.ts`: `text` optional with a refinement (text, or raw with a PDF, DOCX, PPTX or XLSX `mediaType`).
  - `worker/src/ingestion/extract.ts`: `runTool` moved out of `upload-handler.ts` as `extractText(bytes, { binary, killAfterMs, scratchRoot })` (scratch folder created and removed inside); `upload-handler.ts` uses it unchanged in behaviour.
  - `worker/src/ingestion/sync-handler.ts`: for a raw-only document, `extractText` before `hashText`.
  - `test-fixture` connector: a scripted raw-only document.
- [x] **Step 38. Refactor** while green; `upload-process.u8.test.ts` and `sync.u8.test.ts` stay green.

### Finish

- [x] **Step 39. Configuration and documentation.** No new environment variable or container (infrastructure design). Regenerate `connectors/docs/connector-contract.md` with `npm run docs -w @ce/connectors`; add the two C4 changes (`verifyPush` query; raw-only documents) to C4 in `inception/contract-design/contract-summary.md`. The connector's setup facts (app registration, the BR1.4 permissions with admin consent, the application access policy and the tenant transcript setting for meetings, Microsoft's approval for Teams messages where it applies, a short secret expiry) go in `code-summary.md` for U19's help text.
- [x] **Step 40. Checks.** Run the unit-scoped commands in `unit-test-instructions.md`, `npm run lint`, `npm run typecheck`, `npm run format:check` and `npm run check:connector-docs`; write `code-summary.md`, `source-manifest.json` and `traceability.json` (every BR, AC and NFR id of this Unit, BR3.8 as `Deferred` with the person's words).

## Story and rule traceability

| Story / AC | Rules | Steps |
|---|---|---|
| AC1.2.1 connect with an app registration | BR1.1, BR1.2, BR1.4 | 9, 10, 12, 13, 15, 16, 30, 31 |
| AC1.2.2 choose sites, channels, chats and meetings | BR2.1 to BR2.7, BR3.1 to BR3.7, BR3.9, BR4.1 to BR4.8 | 15 to 26, 36, 37 |
| AC1.2.3 withdrawn consent is caught and named | BR1.2, BR1.3, BR6.1 | 12, 13, 15, 16 |
| FR5.3 instant updates for files | BR5.1 to BR5.7 | 3 to 8, 27 to 29, 33 to 35 |
| NFR5, NFR6 safety | BR6.2, BR6.3 | 12, 13, 30, 31 |

## Assumptions

- **`pushToken` on the `failed` and `renewed` push reports** (Step 34, `api/src/ingestion/wire.ts`). Not named by any requirement; the NFR design review asked that `failed` and `renewed` clear a pending token only when it is the job's own, so a second overlapping plan's token is not cleared. Optional, so older workers' reports still parse; without it the pending token simply ends at its 10-minute life.

## Testing Contract

```json
{
  "version": 1,
  "methodology": "tdd",
  "source": "team",
  "ordering": "For each testable layer, write a failing test first, then write the smallest code that makes it pass, then refactor with the tests green before moving on.",
  "scope": "mvp",
  "test_strategy": "standard",
  "project_type": "greenfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop`, `classic` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "We write tests first. For every piece of work, the failing test comes before\nthe code that makes it pass.\n\n- **Methodology**: tdd\n- **Methodology evidence**: The team chose \"tests first (TDD): write the test,\n  then the code that passes it\" in the practices interview (Q3) and confirmed\n  it in the summary.\n- **Ordering**: For each testable layer, write a failing test first, then write\n  the smallest code that makes it pass, then refactor with the tests green\n  before moving on.\n- **Coverage floor**: at least 80% line coverage.\n- **CI**: the tests run in CI on every change; a failing test blocks the merge.\n- **Languages**: the rules apply equally to TypeScript and Rust code.\n- **Not allowed**: tests that pass whatever the code does.\n- **Tooling (suggestion only, not yet chosen)**: Vitest for TypeScript and\n  `cargo test` for Rust; the final choice is made with the tech stack."
    }
  ],
  "obligations": {
    "strategy": "standard",
    "strategy_volume": [
      "Five to eight tests per component.",
      "Unit tests plus integration tests for key boundaries.",
      "Add E2E, performance, or security tests when requirements demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "tdd",
    "runner_step": "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - Red: write the failing tests and record the failing command output.",
      "Data model / database behavior - Green: implement only enough behavior to pass.",
      "Data model / database behavior - Refactor: improve the implementation while tests stay green.",
      "Repository / data access - Red: write the failing tests and record the failing command output.",
      "Repository / data access - Green: implement only enough behavior to pass.",
      "Repository / data access - Refactor: improve the implementation while tests stay green.",
      "Business logic - Red: write the failing tests and record the failing command output.",
      "Business logic - Green: implement only enough behavior to pass.",
      "Business logic - Refactor: improve the implementation while tests stay green.",
      "API / endpoint - Red: write the failing tests and record the failing command output.",
      "API / endpoint - Green: implement only enough behavior to pass.",
      "API / endpoint - Refactor: improve the implementation while tests stay green.",
      "Frontend behavior - Red: write the failing tests and record the failing command output.",
      "Frontend behavior - Green: implement only enough behavior to pass.",
      "Frontend behavior - Refactor: improve the implementation while tests stay green.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:4232200055261e476dfc540400b6618e7b87dc3265c0b469380d0545ccd3cfdb",
  "contract_sha256": "sha256:fb0bd51ccf810376990d1c04c1e9d9aaadfab99ac6a76ee650436c1e4ba5d355"
}
```
