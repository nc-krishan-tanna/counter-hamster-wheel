# Business Rules — U8 ingestion framework

Source of truth for U8's decision logic. Answers are in `functional-design-questions.md` (summary confirmed). Entities are in `entities.md`. Inputs: `inception/units-generation/unit-of-work.md`, `inception/units-generation/unit-of-work-story-map.md`, `inception/user-stories/stories.md`, `inception/requirements-analysis/requirements.md`, `inception/domain-design/components.md` and `inception/contract-design/contract-summary.md` (C1, C3, C4, C8).

```yaml
rules:
  # BR1 Connector registry and contract (US1.8, FR5.1, C4)
  - id: BR1.1
    statement: A connection kind is added by listing its connector module in the shared connector registry (used by worker and api); nothing else in U8 or the rest of the product changes to add one.
    category: policy
    applies_to: ConnectorKind
    trigger: api and worker start-up
    logic: "both containers run the BR1.2 checks on every registry entry and never use a refused kind; api also writes the result: IF the checks pass THEN upsert ConnectorKind with status available ELSE upsert it with status refused and the reason; kinds in the table but no longer in the registry become refused with 'no longer installed'"
    violation: none; a refused kind never stops the worker or other kinds
    source: FR5.1, Q7
  - id: BR1.2
    statement: A connector that breaks the contract is refused with a clear reason, and every connection of that kind shows the reason.
    category: validation
    applies_to: ConnectorKind, Connection
    trigger: api and worker start-up; and each FetchedDocument a connector returns
    logic: "At start-up refuse when: kindId is missing, malformed or already taken; contractVersion is not supported; describeScopes, testConnection, listChanges or fetchDocument is missing; the manifest's scopeKinds or credentialFields are invalid; pushMode is webhook without subscribe, renew, unsubscribe and verifyPush, or listen without listen. Active connections of a refused kind get health failed, failureKind connector-unavailable and the kind's reason. At run time a FetchedDocument that fails the schema (missing externalId, text not a string, sourceTimestamp not a date, kind not allowed, text over 5,000,000 characters) is skipped and counted (BR3.8), never stored."
    violation: "start-up: kind refused with reason; run time: document skipped, error code contract-violation on the SyncRun"
    source: FR5.1, AC1.8.2
  - id: BR1.3
    statement: The contract documentation lists what a connection must supply and is generated from the same contract definition the start-up check uses, so the two cannot disagree.
    category: constraint
    applies_to: connector contract documentation
    trigger: build and CI
    logic: "the docs page is generated from the contract definition; CI fails when the committed page differs from a fresh generation"
    violation: CI failure
    source: FR5.1, AC1.8.3
  - id: BR1.4
    statement: A connector never writes to the database, never calls the API, never reads the secret store and never logs credentials or content; U8 passes credentials in and does all storage.
    category: constraint
    applies_to: connector modules
    trigger: always
    logic: "connectors receive credentials, scopes, cursor and a timeout signal only; a lint rule forbids connector packages from importing the database, HTTP API client, secret store or logger modules"
    violation: CI failure
    source: C4, NFR5, NFR6

  # BR2 Connection lifecycle (FR5.1 to FR5.5, FR12.4)
  - id: BR2.1
    statement: Only Admins create, test, change, sync, disable or remove connections; the upload connection is created with the organisation and cannot be disabled or removed.
    category: authorization
    applies_to: Connection
    trigger: any connections request
    logic: "IF caller role is not Admin THEN refuse; IF target is the upload connection AND action is disable or remove THEN refuse"
    violation: "403 forbidden (C1 problem details); 409 for the upload connection"
    source: FR12.4, NFR5
  - id: BR2.2
    statement: A connection is saved only after its credentials pass testConnection; a failed test saves nothing and shows the provider's reason.
    category: validation
    applies_to: Connection
    trigger: create connection, or change its credentials
    logic: "call testConnection(credentials) with a 30-second timeout; IF error THEN answer the code and plain message, store nothing, keep nothing in the secret store; ELSE store credentials in the secret store, then the Connection with health waiting-first-sync and empty scopes"
    violation: "422 with the connector's error code and message"
    source: FR5.7, AC1.1.3
  - id: BR2.3
    statement: A provider tenant or workspace can be connected to one organisation only.
    category: constraint
    applies_to: Connection
    trigger: create connection, after a successful test
    logic: "IF a connection of the same kind with the same externalAccountId exists in any organisation and its state is not removed THEN refuse, naming neither the other organisation nor its data"
    violation: "409 'this account is already connected to another organisation'"
    source: components (Ingestion), NFR14
  - id: BR2.4
    statement: A connection reads only the scopes the Admin chose; with no scope chosen it reads nothing.
    category: constraint
    applies_to: Connection, ScopeSelection
    trigger: setting scopes; every sync
    logic: "scopes must be a subset of describeScopes(credentials) at the time they are set; listChanges receives exactly the chosen scopes; a change whose scopeId is not chosen is ignored; IF scopes is empty THEN the sync stores nothing and succeeds"
    violation: "422 naming the unknown scope ids"
    source: FR12.4
  - id: BR2.5
    statement: Narrowing the scopes stops syncing the removed ones and keeps what was already stored from them.
    category: policy
    applies_to: Connection, SourceDocument
    trigger: scopes changed
    logic: "save the new scopes; leave existing SourceDocuments unchanged; IF a scope is added THEN reset the cursor so the next sync lists the new scope in full (unchanged documents publish nothing, BR3.6)"
    violation: none
    source: Q6
  - id: BR2.6
    statement: Disabling a connection stops all syncing and push and keeps its credentials and stored content; enabling it resumes from its saved position.
    category: policy
    applies_to: Connection, PushSubscription
    trigger: Admin disables or enables
    logic: "disable: state disabled, unsubscribe push, no new sync jobs; enable: state active, health waiting-first-sync if it never synced else unchanged, subscribe push if possible, queue a sync"
    violation: none
    source: Q6
  - id: BR2.7
    statement: Removing a connection deletes its credentials, push subscription, raw content and stored text, and keeps each source document's title, link and paragraph index so items that cite it still show their excerpt and link.
    category: policy
    applies_to: Connection, SourceDocument, SourceDocumentVersion
    trigger: Admin removes a connection (confirming what is deleted)
    logic: "in one transaction set state removed, removedAt, credentialRef null and queue a source.remove-content job; the job unsubscribes push, deletes the secret, deletes every textRef and rawContentRef object of the connection in batches and nulls the references; it is idempotent and resumes after a crash"
    violation: none; a failed delete retries per C3 and is dead-lettered after 3 attempts
    source: Q6, FR12.2
  - id: BR2.8
    statement: Every Admin action on a connection is recorded in the organisation's admin activity log.
    category: policy
    applies_to: Connection
    trigger: create, change scopes, change credentials, disable, enable, remove, sync now, raw-content purge
    logic: "write U2's admin activity entry (actor, action, connection id, changed field names) in the same transaction"
    violation: the action fails if the entry cannot be written
    source: FR12.2, NFR5

  # BR3 Syncing (FR5.1 to FR5.6, NFR1, NFR10, Q9)
  - id: BR3.1
    statement: Syncing is event-first. A push from the provider starts a sync of that connection at once; a scheduled safety check runs every 15 minutes while push is working, or every 2 minutes when it is not; an Admin can press "Sync now" at any time.
    category: policy
    applies_to: Connection, PushSubscription
    trigger: push received; scheduler tick; Sync now
    logic: "nextCheckAt = max(lastAttemptAt + (pushActive ? 15 min : 2 min), the provider's retry-after time when the last sync was rate-limited); a scheduler timer in api runs every minute, lists active organisations through Tenancy, and queues connection.sync for each active connection whose nextCheckAt has passed and whose health is not failed with failureKind access or connector-unavailable"
    violation: none
    source: Q1, Q9, NFR1
  - id: BR3.2
    statement: Push is used only when the kind supports it and the install can be reached; a webhook needs the install's public address, a listener needs none.
    category: policy
    applies_to: PushSubscription
    trigger: connection becomes active, or the safety check finds the subscription missing or within 24 hours of expiry
    logic: "IF pushMode is webhook AND the public address is configured THEN subscribe (or renew) with the address /v1/connector-push/{pushToken}; IF pushMode is listen THEN start the listener in worker; on success pushActive = true; on failure pushActive = false and the connection keeps working on 2-minute checks"
    violation: none; push failure never fails the connection
    source: Q9
  - id: BR3.3
    statement: A push notification is trusted only after the connector verifies it, and it carries nothing into the system except "this connection has changes".
    category: validation
    applies_to: push address
    trigger: provider calls /v1/connector-push/{pushToken}
    logic: "look up the token; IF unknown, disabled, removed or the organisation suspended THEN answer 202 and do nothing; ELSE call the kind's verifyPush(headers, body, secret); IF valid THEN queue connection.sync with trigger push; answer within the provider's limit (2 seconds); the request body is never stored or logged; answer the provider's handshake challenge when verifyPush asks for it"
    violation: "invalid signature: 401, counted in a metric, nothing queued"
    source: Q9, NFR5, NFR6
  - id: BR3.4
    statement: A connection never syncs twice at the same time, and running a sync twice gives the same result as once.
    category: constraint
    applies_to: connection.sync job
    trigger: any sync request
    logic: "connection.sync jobs use a singleton key per connection: while one is queued another request is merged into it; a running sync holds the connection's lease; documents are written by hash (BR3.6) so a repeated page writes nothing new"
    violation: none
    source: C3 (handlers idempotent)
  - id: BR3.5
    statement: A sync reads changes page by page from the connector's saved position and saves the position after each page together with what it stored, so a crash resumes without loss or duplicates.
    category: constraint
    applies_to: Connection.cursor
    trigger: connection.sync
    logic: "loop in worker: listChanges(scopes, cursor); fetch and hash each change (BR3.6 to BR3.9); ask api which entries are new (page check); write those entries' text, and raw where api asked for it, to the object-store keys api assigned; then api's page commit stores the page's documents, versions, content.changed jobs and the nextCursor in one transaction; stop when no next page, after 500 documents, or after 8 minutes, then queue a continuation sync at once. A crash between writing objects and the commit leaves only unreferenced objects, removed by the orphan cleanup"
    violation: none
    source: NFR10
  - id: BR3.6
    statement: A new version is stored and a content.changed job published only when the normalised text's hash differs from the document's current hash.
    category: calculation
    applies_to: SourceDocumentVersion, content.changed
    trigger: a fetched document
    logic: "normalise text (Unicode NFC, line endings to LF, trailing spaces removed per line, runs of 3 or more blank lines to 2); contentHash = sha256(normalised text); IF normalised text is empty THEN treat as BR3.8 (skipped, code empty) ELSE IF contentHash equals currentContentHash THEN update title, url, author and lastSeenAt only ELSE write the version (text, raw per BR6.1, excerptIndex) and enqueue content.changed {sourceDocumentId, connectionId, contentHash, changedAt = sourceTimestamp} in the same transaction with idempotency key sourceDocumentId:contentHash"
    violation: none
    source: C4 rules, FR6.3
  - id: BR3.7
    statement: A document deleted at the source is marked and kept; it publishes nothing.
    category: policy
    applies_to: SourceDocument
    trigger: listChanges reports a deletion
    logic: "set status deleted-at-source and deletedAtSourceAt; keep versions as they are; IF it reappears later THEN status active again and BR3.6 applies"
    violation: none
    source: Q6
  - id: BR3.8
    statement: One bad document never fails the sync; it is skipped and counted, and every other document is still processed.
    category: policy
    applies_to: SyncRun
    trigger: fetchDocument error for one document, contract violation (BR1.2), empty text, or a raw file over 25 MB
    logic: "skip the document, add to documentsSkipped with its error code, carry on; the SyncRun outcome is partial; a skipped document is tried again on the next full listing"
    violation: none
    source: FR5.8, corner checklist
  - id: BR3.9
    statement: Every connector call has a time limit, and connector errors are classified so health can react.
    category: constraint
    applies_to: connector calls
    trigger: every call
    logic: "timeouts: testConnection and describeScopes 30 s, listChanges and fetchDocument 60 s per call; error auth-expired -> access failure; rate-limited -> passing failure, next check not before the provider's retry-after; unavailable or timeout -> passing failure; not-supported -> passing failure with the connector's message; any other thrown error -> passing failure with code connector-error"
    violation: see BR4.1
    source: C4 errors, corner checklist

  # BR4 Health and failure isolation (US1.9, FR5.7, FR5.8, NFR10, NFR13)
  - id: BR4.1
    statement: A connection fails at once when access is refused or expired, or after 3 syncs in a row fail for passing reasons; one successful sync makes it healthy again.
    category: calculation
    applies_to: Connection.health
    trigger: end of every sync
    logic: "IF documents were fetched in this sync AND every one was skipped THEN the outcome is failed with passing failure code all-documents-skipped (a connector whose output is always refused must not look healthy); IF the sync succeeded (ok or partial) THEN consecutiveFailures = 0, health ok, lastSyncAt = finish time, failureKind and lastError cleared; ELSE consecutiveFailures += 1, lastError = code and message; IF access failure OR consecutiveFailures >= 3 THEN health failed (failedSince = now if not set) ELSE health retrying. Rate-limited syncs are passing failures and count toward the 3 (Q2)"
    violation: none
    source: Q2, AC1.9.1, AC1.9.2
  - id: BR4.2
    statement: A failing connection never stops, slows or blocks any other connection, nor approvals, browsing or answers.
    category: constraint
    applies_to: connection.sync job
    trigger: always
    logic: "each connection syncs in its own job with its own timeouts; a sync's failure is recorded on that connection only and the job completes (it is not retried by the queue, the next check is the retry); connections are not part of readiness (C8); the push address answers without waiting on any sync"
    violation: none
    source: FR5.8, NFR10, AC1.9.1
  - id: BR4.3
    statement: Admins get one notification when a connection fails and one when it recovers, never one per failed sync.
    category: policy
    applies_to: Notification (U7)
    trigger: health changes to failed, or from failed to ok
    logic: "in api, in the transaction that changes health (the sync finish route): on the change to failed, Notify each active Admin with kind connection-failed, subject connection:<id>; on recovery, kind connection-recovered; U7's same-day rule stops repeats"
    violation: none
    source: Q2, C4 errors (auth-expired)
  - id: BR4.4
    statement: Settings and the map can tell which connections have been failing for over an hour.
    category: calculation
    applies_to: connections list
    trigger: list connections
    logic: "each connection in the list carries health, lastSyncAt, lastError and failingOverAnHour = (health is failed AND now - failedSince > 60 minutes); the list answer also carries the names of those connections for the map's banner"
    violation: none
    source: AC1.9.3, FR5.7
  - id: BR4.5
    statement: An Admin can re-try a failed connection; "Sync now" on a connection failed for access runs one sync with its current credentials, and updating its credentials (BR2.2) runs one at once.
    category: policy
    applies_to: Connection
    trigger: Sync now or credentials changed
    logic: "queue connection.sync with trigger sync-now regardless of nextCheckAt or health; Sync now on a disabled or removed connection is refused"
    violation: "409 for disabled or removed"
    source: Q9, FR5.7

  # BR5 Upload (US1.5, FR5.6)
  - id: BR5.1
    statement: Contributors, Approvers and Admins can upload; Readers cannot.
    category: authorization
    applies_to: POST /uploads
    trigger: upload request
    logic: "IF caller role is Reader (or a service account without propose rights) THEN refuse before reading the file body"
    violation: "403 forbidden"
    source: AC1.5.3, FR5.6
  - id: BR5.2
    statement: An upload is accepted only if it is a PDF, Word, PowerPoint, Excel, plain text or Markdown file of 1 byte to 25 MB, judged by its content, not its name.
    category: validation
    applies_to: POST /uploads
    trigger: upload request
    logic: "IF size is 0 THEN refuse 'the file is empty'; IF size > 25 MB THEN refuse 'larger than 25 MB'; detect the type from the bytes (PDF signature, OOXML package with the word, presentation or spreadsheet main part, or valid UTF-8 text for .txt and .md); IF none THEN refuse naming the allowed types"
    violation: "422 with the reason in plain words"
    source: Q3, AC1.5.2
  - id: BR5.3
    statement: A file that passes the first checks but has no readable text is marked unreadable with the reason, and the uploader is told.
    category: validation
    applies_to: SourceDocument (upload)
    trigger: upload.process job
    logic: "worker reads the file at uploadObjectRef and extracts text with an established library per type, with limits (60 s, 200 MB uncompressed, 10,000 package entries); IF password-protected THEN unreadable password-protected; IF the file cannot be parsed or exceeds a limit THEN damaged; IF no text THEN no-text (for example a scanned PDF; no OCR in this release); IF text over 5,000,000 characters THEN too-much-text; worker reports the outcome to api; on unreadable api sets status unreadable and the reason, deletes the file and nulls uploadObjectRef, and Notifies the uploader with kind upload-unreadable"
    violation: none; the reason is shown on the upload's status
    source: AC1.5.2, corner checklist (hostile input)
  - id: BR5.4
    statement: A readable upload becomes an active source document of the upload connection and publishes content.changed like any synced document.
    category: policy
    applies_to: SourceDocument, SourceDocumentVersion
    trigger: upload.process job succeeds
    logic: "apply BR3.6 with sourceTimestamp = upload time and title = file name; uploading identical text again under the same Idempotency-Key returns the first upload; a different key creates a new source document"
    violation: none
    source: AC1.5.1, C1 (Idempotency-Key)
  - id: BR5.5
    statement: The uploader can see the status of their own uploads; Admins can see every upload.
    category: authorization
    applies_to: upload status
    trigger: status request
    logic: "IF caller is the uploader OR Admin THEN return status, reason, title, size and time ELSE 404"
    violation: 404
    source: AC1.5.2

  # BR6 Sensitive content and retention (US6.5, FR12.2, NFR6)
  - id: BR6.1
    statement: The sensitive-content policy applies to everything brought in. Under "keep raw content" the text and raw file are stored; under "discard raw content" no raw file is kept and the text is kept only until extraction has used it, at most 7 days. An uploaded file is the one raw file held briefly under discard, only until its text is extracted.
    category: policy
    applies_to: SourceDocumentVersion, SourceDocument (upload)
    trigger: a version is stored; an upload finishes processing
    logic: "api reads the policy when it answers the page check and again in the commit transaction; keep: text and raw (when given) are stored; discard: api assigns no raw key, the text gets textExpiresAt = storedAt + 7 days and is removed when Extraction releases it (W12) or at expiry; if the policy changed to discard between the check and the commit, the commit nulls the raw reference and deletes the object; an upload's file under discard is deleted and uploadObjectRef nulled when processing ends; excerptIndex is always kept"
    violation: none
    source: Q4, FR12.2, AC6.5.2
  - id: BR6.2
    statement: Full text and raw files are given only to Admins. A source document's title, kind, author, link and connection are shown only to Admins, to the uploader of their own upload, and to people who can see an item citing it; the excerpts behind items follow the item's visibility (U3).
    category: authorization
    applies_to: GET /source-documents/{id}, raw download
    trigger: read request
    logic: "IF caller is Admin THEN return metadata, plus text and a short-lived raw download link while they exist; ELSE IF caller uploaded it OR can see at least one item whose current or past version cites it (U3 visibility) THEN return metadata only; ELSE 404; a non-Admin asking for raw content gets 403 (U2 BR5.3); a document not in the caller's organisation is 404"
    violation: 403 or 404
    source: AC6.5.1, FR12.2, NFR6
  - id: BR6.3
    statement: When an Admin switches the policy to "discard raw content", they choose at that moment whether raw content already stored is deleted too.
    category: policy
    applies_to: OrganisationSettings change (U2 route), source.purge-raw job
    trigger: sensitiveContentPolicy changed to discard-raw-keep-excerpt
    logic: "the settings change requires existingRawContent = delete | keep; IF delete THEN queue source.purge-raw in the same transaction; the job deletes every rawContentRef and every textRef that extraction has released or that is older than 7 days, in batches, nulls the references, and is idempotent; switching back to keep never restores anything"
    violation: "422 when existingRawContent is missing on that change"
    source: Q5, AC6.5.2
  - id: BR6.4
    statement: When the organisation sets a raw-content retention period, raw files and text older than it are removed daily.
    category: policy
    applies_to: SourceDocumentVersion
    trigger: daily source.retention job per active organisation
    logic: "IF raw_content_retention_days is set THEN delete rawContentRef and textRef objects of versions whose storedAt is older than that many days, null the references"
    violation: none
    source: FR12.2 (U2 BR5.3)

  # BR7 Organisations and logs (NFR6, NFR13, NFR14)
  - id: BR7.1
    statement: Nothing syncs, pushes or uploads for a suspended organisation, and no data crosses organisations.
    category: constraint
    applies_to: all U8 jobs and routes
    trigger: always
    logic: "jobs run with the job's organisation set and skip while it is suspended (C3); object-store keys start with the organisation id; every table has row-level security; the push address resolves the organisation only from its token"
    violation: skipped job; the isolation tests (U2) fail the build on a leak
    source: NFR14, C3
  - id: BR7.2
    statement: Logs, metrics, job payloads, error messages and dead letters hold ids, codes and counts only, never content, titles, scope labels or credentials.
    category: constraint
    applies_to: all U8 output
    trigger: always
    logic: "log fields are an allow-list (ids, kind, codes, counts, durations); connector error messages are stored only after passing the allow-list check (no content snippets) and replaced by the code when they fail it"
    violation: CI test that scans log output in the test suite for planted content fails the build
    source: AC6.5.3, NFR6
  - id: BR7.3
    statement: Sync status per connection, sync duration, documents changed and skipped, pushes received and rejected, and content.changed jobs published are measurable.
    category: policy
    applies_to: metrics (C8)
    trigger: always
    logic: "expose counters and gauges by kind and health, never by organisation name"
    violation: none
    source: NFR13
  - id: BR7.4
    statement: The worker touches the database only for the job queue; every U8 row is read and written by api, which the worker calls on its internal address with its system credential and the job's organisation.
    category: constraint
    applies_to: worker
    trigger: always
    logic: "worker U8 code calls connectors, the object store, the secret store (to read connection credentials) and api's /internal/ingestion routes; a lint rule forbids worker U8 modules from importing the database module"
    violation: CI failure
    source: C1 (worker access), C3
```

## Rules summary

| ID | Rule | Source |
|---|---|---|
| BR1.1 | New kinds are added through the connector registry only | FR5.1, Q7 |
| BR1.2 | A contract-breaking connector is refused with its reason; bad documents are skipped | AC1.8.2 |
| BR1.3 | Contract docs are generated from the contract definition | AC1.8.3 |
| BR1.4 | Connectors never touch the database, API, secrets or logs | C4, NFR5 |
| BR2.1 | Only Admins manage connections; upload connection is fixed | FR12.4 |
| BR2.2 | Saved only after a successful test | AC1.1.3 |
| BR2.3 | One tenant or workspace per organisation | components |
| BR2.4 | Reads only chosen scopes; none chosen means nothing read | FR12.4 |
| BR2.5 | Narrowing scopes keeps what is stored | Q6 |
| BR2.6 | Disable stops syncing, keeps everything | Q6 |
| BR2.7 | Remove deletes credentials and content, keeps titles, links and index | Q6 |
| BR2.8 | Admin actions go to the admin activity log | FR12.2 |
| BR3.1 | Event-first: push now, safety check 15 or 2 minutes, Sync now | Q9 |
| BR3.2 | Push only where supported and reachable | Q9 |
| BR3.3 | Push verified, body never stored | Q9, NFR6 |
| BR3.4 | One sync per connection at a time; idempotent | C3 |
| BR3.5 | Page by page with saved position | NFR10 |
| BR3.6 | New version and event only when the hash changes | FR6.3 |
| BR3.7 | Deleted at source: marked and kept | Q6 |
| BR3.8 | One bad document never fails the sync | FR5.8 |
| BR3.9 | Time limits and error classes for connector calls | C4 |
| BR4.1 | Failed at once for access, after 3 passing failures | Q2 |
| BR4.2 | Failures stay with their connection | FR5.8, NFR10 |
| BR4.3 | One notification on failure, one on recovery | Q2 |
| BR4.4 | Failing over an hour is flagged for the banner | AC1.9.3 |
| BR4.5 | Sync now and new credentials retry a failed connection | Q9 |
| BR5.1 | Readers cannot upload | AC1.5.3 |
| BR5.2 | Allowed types and size, judged by content | Q3 |
| BR5.3 | Unreadable files marked with a reason, uploader told | AC1.5.2 |
| BR5.4 | Readable uploads publish content.changed | AC1.5.1 |
| BR5.5 | Uploader and Admins see upload status | AC1.5.2 |
| BR6.1 | Policy applies to everything; discard keeps text only until extraction | Q4, AC6.5.2 |
| BR6.2 | Full text and raw files for Admins only; metadata only to those who can see a citing item, or the uploader | AC6.5.1 |
| BR6.3 | Admin chooses whether existing raw content is deleted on switching | Q5 |
| BR6.4 | Retention period removes old raw content daily | FR12.2 |
| BR7.1 | No syncing for suspended organisations; no cross-organisation data | NFR14 |
| BR7.2 | No content in logs, metrics, payloads or errors | AC6.5.3 |
| BR7.3 | Sync health and volumes are measurable | NFR13 |
| BR7.4 | Worker uses the database only for the job queue; api owns U8's rows | C1, C3 |
