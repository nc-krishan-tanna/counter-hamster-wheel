# Functional Specification — U8 ingestion framework

Source of truth for U8's workflows and state machines. Data shape is in `entities.md`, decision logic in `rules.md`; the entity-relationship view and rules summary at the end are derived from them. Answers are in `functional-design-questions.md` (summary confirmed).

Inputs: `inception/units-generation/unit-of-work.md` (U8), `inception/units-generation/unit-of-work-story-map.md`, `inception/user-stories/stories.md`, `inception/requirements-analysis/requirements.md`, `inception/domain-design/components.md` (Ingestion) and `inception/contract-design/contract-summary.md` (C1, C3, C4, C8).

## Scope

U8 implements the stories US1.5 (upload a document), US1.8 (add a new kind of connection), US1.9 (see connection health) and its share of US6.5 (control sensitive content), from `stories.md`. It covers FR5.1, FR5.6, FR5.7, FR5.8, FR12.2, FR12.4, NFR6, NFR10 and NFR13.

U8 builds:
- the connector contract (C4, with the additive push operations below), the shared connector registry and its start-up check, and generated contract documentation;
- the connection lifecycle and the `connections` routes in `api` (C1);
- syncing: the scheduler in `api`, the `connection.sync` handler in `worker`, push intake in `api`, and `content.changed` publishing;
- upload in `api` and its text extraction in `worker`;
- source-document storage in an S3-compatible object store behind a small storage interface (Q8), under the sensitive-content policy, with retention and purge;
- health, failure isolation, notifications on failure and recovery, and metrics;
- a test connector kind (`test-fixture`), registered only when the install's test flag is set, used to prove the contract end to end.

U8 does not build: the Google, Microsoft, Slack and ChatGPT connectors and their push (U10 to U13); extraction and proposals (U9, which needs U6); the Settings screens and the map banner (U19, U18); the MinIO container and its deployment settings (U8's infrastructure design).

## Where each part runs

The worker touches the database only for the job queue (C1 worker access rule, BR7.4). So:

| Container | U8 does there |
|---|---|
| `api` | Owns every U8 table. Connections routes, uploads, source-document reads, push intake, the per-minute scheduler timer, health changes and notifications, the content-removal jobs (on its job runner, as U7's daily check does), and the `/internal/ingestion/*` routes the worker calls. Uses the registry for `testConnection`, `describeScopes` and `verifyPush` only. Reads and writes the object store. |
| `worker` | Calls connectors (`listChanges`, `fetchDocument`, `subscribe`, `renew`, `unsubscribe`, `listen`), reads connection credentials from the secret store, extracts text from uploads, and writes text and raw objects to keys `api` assigned. Holds no U8 state of its own. |

Internal routes, all on the internal address with the worker's system credential and `X-Organisation-Id` set to the job's organisation:

- `POST /internal/ingestion/connections/{id}/sync-runs` starts a run. It answers the run id, kind, scopes and cursor, or `skip` when the connection is disabled, removed or not due.
- `POST /internal/ingestion/sync-runs/{runId}/page-check` takes the page's entries: external id, content hash, metadata, or a deletion. For each entry it answers `unchanged` or `store`, with the object keys to write; a raw key is given only under the keep policy.
- `POST /internal/ingestion/sync-runs/{runId}/page-commit` takes the stored entries, their paragraph indexes and `nextCursor`. In one transaction it writes documents, versions, `content.changed` jobs and the cursor.
- `POST /internal/ingestion/sync-runs/{runId}/finish` takes the outcome, counts and error code. It applies health (BR4.1), notifications (BR4.3) and `nextCheckAt` (BR3.1).
- `PUT /internal/ingestion/connections/{id}/push` records the push subscription after the worker subscribes or renews it, or clears it.
- `POST /internal/ingestion/uploads/{sourceDocumentId}/result` takes the extracted text key and paragraph index, or the unreadable reason.
- `GET /internal/ingestion/source-documents/{id}/versions/{contentHash}` and `POST .../release` are for U9 (W12).

## Workflows

### W1 Start-up: register connector kinds (BR1.1, BR1.2)

1. `api` and `worker` each load every entry in the shared connector registry and run the contract checks in BR1.2.
2. `api` upserts a `ConnectorKind` row for each: `available`, or `refused` with the reason. Kinds in the table but missing from the registry become `refused` ("no longer installed").
3. For every active connection of a refused kind, `api` sets health `failed` with failure kind `connector-unavailable` and the kind's reason, and notifies Admins (BR4.3).
4. The worker never runs a refused kind. Its sync of such a connection finishes at once as `failed` with `connector-unavailable`.
5. Neither container stops starting because of a refused kind.

### W2 Create a connection (`api`) (BR2.1 to BR2.3, BR2.8)

1. An Admin picks an available kind and enters its credential fields.
2. `api` calls `testConnection(credentials)` with a 30-second limit. On error it answers the code and message and stores nothing.
3. On success it checks the tenant rule (BR2.3), stores the credentials in the secret store, and saves the connection with no scopes and health `waiting-first-sync`. It writes the admin activity entry.
4. `api` calls `describeScopes` and returns the options. The Admin chooses scopes (W3).

### W3 Choose or change scopes (`api`) (BR2.4, BR2.5)

1. The Admin submits the chosen scope ids.
2. `api` re-reads `describeScopes` and refuses ids it does not offer.
3. It saves the scopes. If a scope was added, it resets the cursor.
4. It queues `connection.push-setup` (W6) when push is not active, and queues a sync with trigger `first-run` (or `sync-now` on later changes).

### W4 Sync one connection (`connection.sync`, worker with `api`) (BR3.4 to BR3.9, BR4.1 to BR4.3, BR6.1)

1. The worker takes the job and starts a run through `api`. If `api` answers `skip` (suspended organisation, disabled or removed connection), the job completes.
2. The worker reads the credentials from the secret store and calls `listChanges(scopes, cursor)` page by page.
3. For each change it calls `fetchDocument`, checks it against the schema (BR1.2), and normalises and hashes the text (BR3.6). A document it cannot use is skipped and counted (BR3.8). Deletions pass through as deletions (BR3.7).
4. The worker sends the page to `page-check`. `api` answers `unchanged` or `store` with object keys, following the policy (BR6.1).
5. The worker writes the text, and the raw bytes where a raw key was given, to the object store.
6. The worker sends `page-commit` with `nextCursor`. `api` writes the page's documents, versions, `content.changed` jobs (idempotency key `sourceDocumentId:contentHash`) and the cursor in one transaction (BR3.5). Objects written before a commit that never came are removed by the orphan cleanup (W10).
7. The worker stops at the end of the listing, after 500 documents, or after 8 minutes. In the last two cases it queues a `continuation` sync.
8. The worker calls `finish` with the outcome, counts and any error. `api` applies BR4.1 (including the all-skipped rule), BR4.3 and `nextCheckAt`, with the provider's retry-after when rate-limited. The job completes even when the sync failed (BR4.2).

### W5 Scheduler (`api` timer, every minute) (BR3.1, BR3.2)

1. List active organisations through U2's Tenancy interface.
2. For each, queue `connection.sync` for every active connection whose `nextCheckAt` has passed. Skip connections failed for access or `connector-unavailable`: they wait for the Admin (BR4.5).
3. Queue `connection.push-setup` for connections whose push is missing (when their kind supports it) or expires within 24 hours.
4. Delete expired text (`textExpiresAt` passed) through the object store and null the references.
5. Once a day per organisation, queue `source.retention` (BR6.4) and `source.orphan-cleanup` (W10).

### W6 Set up push (`connection.push-setup`, worker with `api`) (BR3.2)

1. Webhook kinds, when the install's public address is set: the worker calls `subscribe` (or `renew`) with `callbackUrl = <public address>/v1/connector-push/<pushToken>`. It stores the signing secret in the secret store, then records the subscription id, secret reference and expiry through `PUT /internal/ingestion/connections/{id}/push`. `api` sets `pushActive`.
2. Listen kinds: the worker starts the connector's `listen(credentials, scopes, onChange, signal)`. `onChange` queues `connection.sync` with trigger `push`, through the job queue. The worker records the listener as active the same way. A dropped listener is restarted by the next push-setup job.
3. On any failure, `pushActive` is false and the connection falls back to the 2-minute check. Push trouble is never shown as a connection failure.

### W7 Receive a push (`api`, public) (BR3.3)

1. The provider calls `POST /v1/connector-push/{pushToken}`.
2. `api` resolves the token. If it is unknown, disabled, removed or suspended, it answers 202 and does nothing.
3. It calls the kind's `verifyPush`. When the provider asks, it answers the handshake. If the request is valid, it queues `connection.sync` with trigger `push`; the singleton key merges repeats.
4. It answers within 2 seconds. The body is never stored or logged.

### W8 Upload a document (`api`, then worker) (BR5.1 to BR5.5, BR6.1)

1. A Contributor or above sends `POST /v1/uploads` (multipart, `Idempotency-Key`). Readers are refused before the body is read.
2. `api` checks the size and the type from the bytes (BR5.2). It streams the file to the object store at `<organisationId>/uploads/<sourceDocumentId>`.
3. In one transaction it creates the `SourceDocument` on the organisation's upload connection, with status `processing` and `uploadObjectRef` set, and queues `upload.process {sourceDocumentId}`. It answers 202 with the source document id and status. The orphan cleanup never removes a referenced object.
4. The worker reads the file, extracts text with limits (BR5.3), writes the text to a key `api` assigned when the job was queued, and calls the upload result route.
   - Unreadable: `api` sets status `unreadable` and the reason, deletes the file, nulls `uploadObjectRef`, and notifies the uploader.
   - Readable: `api` stores version 1 by BR3.6 and publishes `content.changed`, and status becomes `active`. Under keep, the file becomes the version's `rawContentRef`. Under discard, `api` deletes the file and nulls `uploadObjectRef` (BR6.1).
5. The uploader polls `GET /v1/uploads/{sourceDocumentId}` (BR5.5).

### W9 Read a source document (`api`) (BR6.2)

1. `GET /v1/source-documents/{id}` returns metadata to Admins, to the uploader of their own upload, and to people who can see an item citing it. Everyone else gets 404.
2. Admins also get the text and a short-lived raw download link, while the content still exists.
3. A non-Admin request for raw content gets 403.

### W10 Content removal jobs (`api` job runner) (BR2.7, BR6.1, BR6.3, BR6.4)

- `source.remove-content {connectionId}`: unsubscribes push, by queuing a worker `connection.push-setup` with `remove`. It also deletes the secret and the connection's text and raw objects in batches of 200, and nulls their references.
- `source.purge-raw {}`: deletes the organisation's raw objects, plus text objects that extraction released or that are older than 7 days.
- `source.retention {}`: deletes raw and text objects older than the organisation's retention period.
- `source.orphan-cleanup {}`: deletes objects under the organisation's prefix that no row references (`textRef`, `rawContentRef`, `uploadObjectRef`) and that are older than 1 day.
- Every removal job deletes the object, then nulls the reference. An object already gone counts as deleted, so a repeated run is harmless. They retry per C3 and are dead-lettered after 3 attempts.

### W11 Settings switch to discard (U2 route, U8 job) (BR6.3)

1. When an Admin saves `sensitiveContentPolicy: discard-raw-keep-excerpt` through U2's settings route, the request must carry `existingRawContent: delete | keep`. Settings (U19) asks the Admin which, naming what will be deleted.
2. If the choice is `delete`, U2's route calls U8's `Ingestion.purgeRawContent(trx)` in `api`, which queues `source.purge-raw` in the same transaction. The admin activity entry records the choice.

### W12 Extraction hand-off (for U9)

U9 runs in the worker, so it reads through internal routes:

- `GET /internal/ingestion/source-documents/{id}/versions/{contentHash}` returns the text key, `excerptIndex`, title, url, author and changedAt, or `gone` when the text was already removed. The worker reads the text from the object store by that key.
- `POST /internal/ingestion/source-documents/{id}/versions/{contentHash}/release` lets U9 say it is done. Under the discard policy, that removes the text.

U9 builds against these routes.

## State machines

### Connection: Admin state

```mermaid
stateDiagram-v2
    [*] --> active: created after a successful test
    active --> disabled: Admin disables
    disabled --> active: Admin enables
    active --> removed: Admin removes
    disabled --> removed: Admin removes
    removed --> [*]
```
<!-- Text fallback: A connection is created active after a successful test. An Admin can disable it and enable it again. From active or disabled an Admin can remove it, which is final. The upload connection is always active. -->

### Connection: health (only while active)

```mermaid
stateDiagram-v2
    [*] --> waitingFirstSync
    waitingFirstSync --> ok: sync succeeds
    waitingFirstSync --> retrying: passing failure
    waitingFirstSync --> failed: access failure
    ok --> retrying: passing failure (1st in a row)
    retrying --> retrying: passing failure (2nd in a row)
    retrying --> failed: 3rd passing failure in a row
    ok --> failed: access failure or connector unavailable
    retrying --> failed: access failure or connector unavailable
    retrying --> ok: sync succeeds
    failed --> ok: sync succeeds (notify recovery)
```
<!-- Text fallback: A new connection waits for its first sync. A successful sync makes it ok. A passing failure (provider down, rate limit, timeout, every fetched document skipped) makes it retrying; the third passing failure in a row makes it failed. An access failure (credentials refused or expired) or the connector being unavailable makes it failed at once. Any successful sync returns it to ok; leaving failed notifies Admins of the recovery, and entering failed notifies them of the failure. -->

### Upload source document

```mermaid
stateDiagram-v2
    [*] --> processing: accepted by api
    processing --> active: text extracted, version 1 stored
    processing --> unreadable: no readable text (reason set)
    active --> [*]
    unreadable --> [*]
```
<!-- Text fallback: An accepted upload is processing until the worker extracts its text. It then becomes active with its first version, or unreadable with a reason (empty, no text, password protected, damaged, too much text). Synced documents start active and may become deleted at source and active again. -->

## Contract changes (additive)

Applied to `inception/contract-design/contract-summary.md` during U8's Code Generation, the same way U4, U5 and U7 recorded theirs:

- **C4 connector contract.**
  - Each registry entry carries a manifest: `kindId`, `displayName`, `contractVersion`, `scopeKinds`, `credentialFields` and `pushMode` (`none | webhook | listen`).
  - `testConnection` also returns `externalAccountId`.
  - Optional operations: `subscribe(credentials, scopes, callbackUrl) -> {subscriptionId, expiresAt, secret}`, `renew`, `unsubscribe` and `verifyPush(headers, body, secret) -> {valid, challengeResponse?}` for webhook kinds; `listen(credentials, scopes, onChange, signal)` for listen kinds.
  - `listChanges` changes also report deletions. Every call takes a timeout signal.
  - The registry is a shared package used by `worker` and `api`; `api` uses only `testConnection`, `describeScopes` and `verifyPush` (supersedes "every connector is a library inside `worker`").
- **C1 `connections` tag.**
  - `GET /connector-kinds`, `GET /connections` (with health, `failingOverAnHour` and the banner list), `POST /connections`, `PATCH /connections/{id}` (scopes, credentials, enable, disable, name), `DELETE /connections/{id}` (remove, BR2.7), `GET /connections/{id}/scope-options` and `POST /connections/{id}/sync`.
  - `GET /uploads/{sourceDocumentId}`, and `POST /uploads`, which now answers 202.
  - `GET /source-documents/{id}` and `GET /source-documents/{id}/raw`.
  - `POST /connector-push/{pushToken}`: public, no session, signature checked by the connector.
  - The internal `/internal/ingestion/*` routes listed under "Where each part runs".
- **C3 job types.**
  - Handled in `worker`: `upload.process {sourceDocumentId}` and `connection.push-setup {connectionId, remove?}`.
  - Handled in `api`: `source.remove-content {connectionId}`, `source.purge-raw {}`, `source.retention {}` and `source.orphan-cleanup {}`.
  - `connection.sync` gains `trigger` and a singleton key per connection, and is queued by `api`'s timer, not by a worker scheduler.
- **U7 Notify changes** (made by U8 in U7's module, following U7's rules):
  - Notification kinds `connection-failed` and `connection-recovered` (subject type `connection`), and `upload-unreadable` (subject type `source-document`), added to the kind and subject enums and their validation.
  - Recipients: connection kinds go to active Admins; `upload-unreadable` goes to the uploader.
  - Email is on by default for the three kinds, and each can be switched off per person like any kind.
  - The inbox and email show the connection's display name or the document's title, read when shown. Neither is stored in the notification.
- **U2 settings.** Changing the policy to discard requires `existingRawContent: delete | keep` (BR6.3).

## Entity-relationship view (derived from `entities.md`)

```mermaid
erDiagram
    ConnectorKind ||--o{ Connection : "kind of"
    Connection ||--o| PushSubscription : "pushes through"
    Connection ||--o{ SourceDocument : "brings in"
    Connection ||--o{ SyncRun : "records"
    SourceDocument ||--o{ SourceDocumentVersion : "has"
```
<!-- Text fallback: A connector kind has many connections. A connection has at most one push subscription, many source documents and many sync runs. A source document has many versions. Connection holds ScopeSelection values. Every entity except ConnectorKind belongs to one organisation. -->

## Rules summary (derived from `rules.md`)

| Group | Rules | What they settle |
|---|---|---|
| Connector registry and contract | BR1.1 to BR1.4 | Shared registry only, start-up check with reasons, generated docs, connectors isolated from storage |
| Connection lifecycle | BR2.1 to BR2.8 | Admin-only, test before save, one tenant per organisation, scopes, disable, remove, activity log |
| Syncing | BR3.1 to BR3.9 | Event-first with safety check and Sync now, verified push, one sync at a time, saved position, hash-based versions, deletions, bad documents skipped, timeouts |
| Health | BR4.1 to BR4.5 | Failed after access refusal or 3 passing failures (all-skipped counts), isolation, notify once on failure and recovery, banner flag, retry |
| Upload | BR5.1 to BR5.5 | Contributors and above, six types up to 25 MB, unreadable reasons, events, status visibility |
| Sensitive content | BR6.1 to BR6.4 | Policy covers everything, uploads held only until extracted under discard, Admin-only raw, restricted metadata, choice on switching to discard, retention |
| Organisations and logs | BR7.1 to BR7.4 | Suspension, isolation, no content in logs, metrics, worker uses the database only for the job queue |
