# Entities — U8 ingestion framework

Source of truth for U8's data shape. Answers are in `functional-design-questions.md` (summary confirmed). Organisations and their status stay in U2 (Tenancy), the sensitive-content policy and raw-content retention in U2 (OrgSettings), notifications in U7, and the excerpts behind items in U3 (`ItemVersion.sourceRefs`). U8 refers to them by id only.

Inputs: `inception/units-generation/unit-of-work.md` (U8), `inception/units-generation/unit-of-work-story-map.md` (US1.5, US1.8, US1.9, US6.5), `inception/user-stories/stories.md`, `inception/requirements-analysis/requirements.md` (FR5, FR12.2, FR12.4, NFR6, NFR10, NFR13), `inception/domain-design/components.md` (Ingestion: Connection, SourceDocument) and `inception/contract-design/contract-summary.md` (C1 `connections` tag, C3 `connection.sync` and `content.changed`, C4 connector contract, C8 metrics).

```yaml
entities:
  - name: ConnectorKind
    description: One kind of connection the install offers (google-workspace, microsoft-365, slack, chatgpt-projects, upload, or a new one). Written by `api` at start-up from the shared connector registry after checking each entry against the contract (Q7); the worker runs the same check and never uses a refused kind. Install-wide, not per organisation.
    attributes:
      - { name: kindId, type: string, required: true, unique: true, constraints: "lowercase kebab-case, 3 to 40 characters" }
      - { name: displayName, type: string, required: true, max: 80 }
      - { name: contractVersion, type: integer, required: true, min: 1, constraints: "the C4 version the connector was written for" }
      - { name: status, type: enum, required: true, allowed: [available, refused] }
      - { name: refusedReason, type: string, required: false, default: null, max: 500, constraints: "set when status is refused: which contract check failed, in plain words; never a stack trace" }
      - { name: scopeKinds, type: "list of enum", required: true, allowed: [folder, channel, meeting, project, none], constraints: "what the Admin chooses for this kind; none for upload" }
      - { name: credentialFields, type: "list of {name, label, secret}", required: true, constraints: "what Settings asks for; may be empty (upload, or sign-in through the provider)" }
      - { name: pushMode, type: enum, required: true, allowed: [none, webhook, listen], constraints: "webhook: the provider calls our public address; listen: the worker keeps an outgoing connection open (for example Slack Socket Mode)" }
      - { name: registeredAt, type: timestamp, required: true }
    constraints:
      - "no row-level security (install-wide); holds no organisation data"
      - "a kind removed from the registry stays as a row with status refused and reason 'no longer installed', so its connections can show why"
    relationships: []

  - name: Connection
    description: One organisation's link to one source, with its chosen scopes, health and sync position. Every organisation also has one built-in upload connection, created with the organisation, that has no credentials and never fails.
    attributes:
      - { name: connectionId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: kindId, type: string, required: true, references: ConnectorKind }
      - { name: displayName, type: string, required: true, max: 80, constraints: "defaults to the kind's name; the Admin may rename it" }
      - { name: externalAccountId, type: string, required: false, default: null, max: 200, constraints: "the provider's tenant or workspace id, returned by testConnection; opaque string, case kept" }
      - { name: credentialRef, type: string, required: false, default: null, constraints: "key of the credentials in the secret store; null for upload and after removal; the credentials themselves never touch the database" }
      - { name: scopes, type: "list of ScopeSelection", required: true, default: [], constraints: "what the connection reads (FR12.4); empty means nothing is read, never everything" }
      - { name: state, type: enum, required: true, allowed: [active, disabled, removed], default: active, constraints: "the Admin's choice; see the Connection state machine in functional-spec.md" }
      - { name: health, type: enum, required: true, allowed: [waiting-first-sync, ok, retrying, failed], default: waiting-first-sync, constraints: "only meaningful while state is active" }
      - { name: failureKind, type: enum, required: false, allowed: [access, passing, connector-unavailable], default: null, constraints: "set while health is retrying or failed; access = refused or expired credentials, needs the Admin" }
      - { name: lastError, type: "{code, message}", required: false, default: null, constraints: "code from the C4 error list; message in plain words, never source content or credentials (NFR6)" }
      - { name: consecutiveFailures, type: integer, required: true, default: 0, min: 0 }
      - { name: failedSince, type: timestamp, required: false, default: null, constraints: "set when health becomes failed; cleared on recovery" }
      - { name: lastSyncAt, type: timestamp, required: false, default: null, constraints: "end of the last successful sync (the 'last good sync' in Settings)" }
      - { name: lastAttemptAt, type: timestamp, required: false, default: null }
      - { name: nextCheckAt, type: timestamp, required: false, default: null, constraints: "when the next scheduled check is due" }
      - { name: cursor, type: string, required: false, default: null, max: 4000, constraints: "the connector's opaque position from listChanges; null means a first full run" }
      - { name: pushActive, type: boolean, required: true, default: false, constraints: "true while a push subscription or listener is working for this connection" }
      - { name: createdBy, type: uuid, required: true, references: User (U2) }
      - { name: createdAt, type: timestamp, required: true }
      - { name: removedAt, type: timestamp, required: false, default: null }
    constraints:
      - "unique (kindId, externalAccountId) across the whole install among connections whose state is not removed: a tenant or workspace belongs to one organisation (components: Ingestion); checked with a lookup that bypasses row-level security and answers only yes or no"
      - "exactly one connection of kind upload per organisation; it cannot be disabled or removed"
    relationships:
      - { to: ConnectorKind, cardinality: "many-to-one", direction: "Connection -> ConnectorKind" }
      - { to: SourceDocument, cardinality: "one-to-many", direction: "Connection -> SourceDocument" }
      - { to: PushSubscription, cardinality: "one-to-zero-or-one", direction: "Connection -> PushSubscription" }

  - name: ScopeSelection
    description: Value object. One folder, channel, meeting series or project the Admin chose, as offered by describeScopes.
    attributes:
      - { name: scopeId, type: string, required: true, max: 400, constraints: "the provider's id, opaque" }
      - { name: kind, type: enum, required: true, allowed: [folder, channel, meeting, project] }
      - { name: label, type: string, required: true, max: 200, constraints: "shown in Settings; it is a name, not content, and may be logged only as its scopeId" }
    constraints:
      - "at most 500 scopes per connection"
    relationships: []

  - name: PushSubscription
    description: The provider-side subscription (webhook) or listener that tells U8 a connection has new content, so it syncs at once (Q9).
    attributes:
      - { name: connectionId, type: uuid, required: true, unique: true, references: Connection }
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: pushToken, type: string, required: true, unique: true, constraints: "random 32-byte value in the push address; identifies the connection without exposing its id" }
      - { name: providerSubscriptionId, type: string, required: false, default: null, max: 400 }
      - { name: secretRef, type: string, required: false, default: null, constraints: "secret-store key of the signing secret used to check the provider's notifications" }
      - { name: expiresAt, type: timestamp, required: false, default: null, constraints: "null for listen mode" }
      - { name: lastPushAt, type: timestamp, required: false, default: null }
    constraints:
      - "exists only while the connection is active, its kind's pushMode is not none, and (for webhook) the install has a public address"
    relationships:
      - { to: Connection, cardinality: "one-to-one", direction: "PushSubscription -> Connection" }

  - name: SourceDocument
    description: One thing brought in from a source (a document, message, transcript, export or upload). Its content is held in versions. Kept as long as items may cite it (Q6).
    attributes:
      - { name: sourceDocumentId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: connectionId, type: uuid, required: true, references: Connection }
      - { name: externalId, type: string, required: true, max: 400, constraints: "the provider's id, opaque; for uploads the new sourceDocumentId" }
      - { name: kind, type: enum, required: true, allowed: [document, message, transcript, export] }
      - { name: title, type: string, required: true, max: 500, constraints: "a blank title is stored as the file or message name, never empty" }
      - { name: url, type: string, required: false, default: null, max: 2000, constraints: "link to the original; for uploads, the U8 download address" }
      - { name: author, type: string, required: false, default: null, max: 200 }
      - { name: sourceTimestamp, type: timestamp, required: true, constraints: "time last saved in the source; for uploads, the upload time" }
      - { name: scopeId, type: string, required: false, default: null, constraints: "the chosen scope it came from" }
      - { name: status, type: enum, required: true, allowed: [processing, active, unreadable, deleted-at-source], default: active, constraints: "processing and unreadable are used by uploads only" }
      - { name: unreadableReason, type: enum, required: false, allowed: [empty, no-text, password-protected, damaged, too-much-text, unsupported-type], default: null }
      - { name: currentVersion, type: integer, required: false, default: null, min: 1, constraints: "null while an upload is processing or unreadable" }
      - { name: currentContentHash, type: string, required: false, default: null }
      - { name: mediaType, type: string, required: false, default: null, constraints: "detected from the bytes, not the file name" }
      - { name: byteSize, type: integer, required: false, default: null, min: 0 }
      - { name: uploadedBy, type: uuid, required: false, default: null, references: User (U2), constraints: "uploads only" }
      - { name: uploadObjectRef, type: string, required: false, default: null, constraints: "uploads only: object-store key of the file as received, set by api before upload.process is queued; under keep it becomes version 1's rawContentRef, under discard or when unreadable the object is deleted and this is nulled once processing ends" }
      - { name: firstSeenAt, type: timestamp, required: true }
      - { name: lastSeenAt, type: timestamp, required: true }
      - { name: deletedAtSourceAt, type: timestamp, required: false, default: null }
    constraints:
      - "unique (connectionId, externalId)"
      - "title, author and url can themselves be sensitive: shown only to Admins, to the uploader of their own upload, and to people who can see an item citing the document (BR6.2); never written to logs"
    relationships:
      - { to: Connection, cardinality: "many-to-one", direction: "SourceDocument -> Connection" }
      - { to: SourceDocumentVersion, cardinality: "one-to-many", direction: "SourceDocument -> SourceDocumentVersion" }

  - name: SourceDocumentVersion
    description: One version of a source document's content, written only when the content hash changes. Extraction (U9) reads it by the id and hash in the content.changed job.
    attributes:
      - { name: sourceDocumentId, type: uuid, required: true, references: SourceDocument }
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: versionNumber, type: integer, required: true, min: 1 }
      - { name: contentHash, type: string, required: true, constraints: "sha256 of the normalised text (BR3.6), hex" }
      - { name: textRef, type: string, required: false, default: null, constraints: "object-store key of the extracted text; null once removed" }
      - { name: textExpiresAt, type: timestamp, required: false, default: null, constraints: "set under discard-raw-keep-excerpt: the text is removed when extraction releases it or at this time, whichever is first" }
      - { name: rawContentRef, type: string, required: false, default: null, constraints: "object-store key of the original bytes; null under discard, after purge, after retention, after removal, or when the connector gave none" }
      - { name: excerptIndex, type: "list of {start, end, hash}", required: true, constraints: "one entry per paragraph of the normalised text (character offsets and sha256); kept whatever the policy, so U9 can tell which parts changed (AC1.7.2) without the old text" }
      - { name: textLength, type: integer, required: true, min: 1, max: 5000000, constraints: "characters of normalised text" }
      - { name: changedAt, type: timestamp, required: true, constraints: "the source's save time, published as changedAt (NFR1 is measured from it)" }
      - { name: storedAt, type: timestamp, required: true }
    constraints:
      - "unique (sourceDocumentId, versionNumber) and unique (sourceDocumentId, contentHash)"
      - "append-only except textRef, textExpiresAt and rawContentRef, which only ever change to null"
    relationships:
      - { to: SourceDocument, cardinality: "many-to-one", direction: "SourceDocumentVersion -> SourceDocument" }

  - name: SyncRun
    description: The outcome of one sync of one connection, for health, metrics and the Admin's view. Holds counts and codes only.
    attributes:
      - { name: syncRunId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation (U2), constraints: "row-level security on this column" }
      - { name: connectionId, type: uuid, required: true, references: Connection }
      - { name: trigger, type: enum, required: true, allowed: [scheduled, push, sync-now, first-run, continuation] }
      - { name: startedAt, type: timestamp, required: true }
      - { name: finishedAt, type: timestamp, required: false, default: null }
      - { name: outcome, type: enum, required: false, allowed: [ok, partial, failed], default: null, constraints: "partial: some but not all documents skipped (BR3.8), or the run continues in a follow-up job; every fetched document skipped is failed (BR4.1)" }
      - { name: documentsSeen, type: integer, required: true, default: 0, min: 0 }
      - { name: documentsChanged, type: integer, required: true, default: 0, min: 0 }
      - { name: documentsSkipped, type: integer, required: true, default: 0, min: 0 }
      - { name: errorCode, type: string, required: false, default: null }
    constraints:
      - "kept 30 days, then deleted"
    relationships:
      - { to: Connection, cardinality: "many-to-one", direction: "SyncRun -> Connection" }
```

## Summary

- **ConnectorKind** is the install's list of connection kinds, checked against the contract when the worker starts. A refused kind keeps its reason so Settings can show it (US1.8).
- **Connection** is an organisation's link to a source: what it reads (scopes), the Admin's choice (active, disabled, removed), and its health (waiting for its first sync, ok, retrying, failed). The upload connection is built in.
- **PushSubscription** is how a source tells U8 it changed, so syncing is event-first; the scheduled check is only the safety net (Q9).
- **SourceDocument** and **SourceDocumentVersion** hold what came in. A new version is written only when the content really changed. Text and raw files live in the object store (Q8); the database keeps references, hashes and a paragraph index that survives even when content is discarded.
- **SyncRun** records each sync's counts and outcome for health and metrics.
- All of these rows are written by `api`. The worker calls connectors and the object store, and reaches the database only for the job queue; everything else goes through `api`'s internal routes (C1 worker access rule).
