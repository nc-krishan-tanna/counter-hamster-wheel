# Entities — U10 Google Workspace connector

Source of truth for the shapes U10 handles. U10 is a library inside `worker` that follows the C4 connector contract U8 built (`connectors/docs/connector-contract.md`, `inception/contract-design/contract-summary.md` C4). It stores nothing itself: U8 keeps the connection, its scopes, the cursor, the push subscription and the documents (U8 `entities.md`). The shapes below are what U10 reads from and writes into those U8 fields, so they are value objects, not tables.

Inputs: `inception/units-generation/unit-of-work.md` (U10), `inception/units-generation/unit-of-work-story-map.md` (US1.1, shared with U19), `inception/user-stories/stories.md` (US1.1), `inception/requirements-analysis/requirements.md` (FR5.2, FR5.7, FR12.2, FR12.4, NFR5, NFR6), `inception/domain-design/components.md` (Ingestion: Connection, SourceDocument) and `inception/contract-design/contract-summary.md` (C4). Answers are in `functional-design-questions.md`.

```yaml
entities:
  - name: GoogleManifest
    description: The registry entry U8 checks at start-up (U8 BR1.1, BR1.2).
    attributes:
      - { name: kindId, type: string, required: true, allowed: [google-workspace] }
      - { name: displayName, type: string, required: true, allowed: ["Google Workspace"] }
      - { name: contractVersion, type: integer, required: true, allowed: [1] }
      - { name: scopeKinds, type: "list of enum", required: true, allowed: [[folder, meeting]] }
      - { name: credentialFields, type: "list of {name, label, secret}", required: true, constraints: "exactly the two GoogleCredentials fields, in that order" }
      - { name: pushMode, type: enum, required: true, allowed: [webhook] }
    constraints:
      - "listed once in connectors/src/registry.ts; nothing else in the core changes (FR5.1)"
    relationships:
      - { to: GoogleCredentials, cardinality: "1 to 1", direction: "manifest declares the credential fields" }

  - name: GoogleCredentials
    description: What the Admin types into Settings (Q1 A). U8 stores it sealed and passes it into every call; U10 never keeps it.
    attributes:
      - { name: serviceAccountKey, type: string, required: true, constraints: "secret: true; the JSON key file of a Google service account, holding type service_account, client_email, private_key and private_key_id; at most 10,000 characters" }
      - { name: adminEmail, type: email, required: true, constraints: "secret: false; a Google Workspace super admin the service account acts as; at most 254 characters" }
    constraints:
      - "the service account must have domain-wide delegation for the GoogleAccess scopes (BR1.4)"
    relationships:
      - { to: GoogleAccessToken, cardinality: "1 to many", direction: "credentials mint one token per person the service account acts as" }

  - name: GoogleAccessToken
    description: A short-lived Google token the service account mints while acting as one person (the Admin email, a folder's owner, a shared drive's member, or a meeting organiser). Held only in the worker's memory.
    attributes:
      - { name: subject, type: email, required: true, constraints: "the person acted as" }
      - { name: keyId, type: string, required: true, constraints: "private_key_id of the key that minted it" }
      - { name: expiresAt, type: timestamp, required: true }
    constraints:
      - "kept in memory for reuse until 5 minutes before expiry (BR6.3); never stored, logged or returned"
    relationships: []

  - name: ScopeOption
    description: One thing the Admin may choose (C4 ScopeOption). U10 offers three sorts.
    attributes:
      - { name: scopeId, type: string, required: true, max: 400, constraints: "'folder:<driveFileId>', 'drive:<sharedDriveId>', 'person:<email>' or 'group:<email>'" }
      - { name: kind, type: enum, required: true, allowed: [folder, meeting], constraints: "folder and drive scopes are kind folder; person and group scopes are kind meeting" }
      - { name: label, type: string, required: true, max: 200, constraints: "folder: its path as the Admin email sees it, for example 'My Drive / Policies'; shared drive: 'Shared drive: <name>'; person: '<name> <email>'; group: 'Group: <name> <email>'; cut at 200 characters" }
    constraints:
      - "describeScopes returns at most 2,000 folder options and 2,000 meeting options (BR2.1, BR2.2)"
    relationships:
      - { to: GoogleCursor, cardinality: "many to 1", direction: "the chosen scopes decide which feeds the cursor tracks" }

  - name: Feed
    description: One Google change feed U10 reads, and the person it is read as (BR2.6). Derived from the chosen scopes at every check, never chosen directly.
    attributes:
      - { name: key, type: string, required: true, constraints: "'user:<email>' for a My Drive owner (one feed covers every chosen folder that person owns), or 'drive:<sharedDriveId>'" }
      - { name: actAs, type: email, required: true, constraints: "user feed: the owner; drive feed: a member of the shared drive, organisers first (BR2.6)" }
    constraints:
      - "at most 40 feeds per connection (BR3.4)"
    relationships:
      - { to: ScopeOption, cardinality: "1 to many", direction: "a feed serves one or more chosen folder scopes, or one shared drive" }

  - name: GoogleCursor
    description: The opaque position U10 hands back from listChanges and U8 stores (C4 nextCursor).
    attributes:
      - { name: version, type: integer, required: true, allowed: [1] }
      - { name: phase, type: enum, required: true, allowed: [full, incremental], constraints: "full while the first listing of the chosen scopes is still paging" }
      - { name: scopesDigest, type: string, required: true, constraints: "a short hash of the chosen scope ids; a cursor whose digest no longer matches is treated as null (BR3.1)" }
      - { name: feedTokens, type: "map of feed key hash (8 characters) to Drive changes page token", required: true, constraints: "one entry per Feed" }
      - { name: fullListing, type: "{ feedIndex, pageToken }", required: false, constraints: "during phase full: the feed being listed and one Google page token inside it; never a list of folders" }
      - { name: meetSince, type: timestamp, required: false, constraints: "the end time from which transcripts are looked for (BR3.6)" }
      - { name: meetPosition, type: integer, required: false, constraints: "the organiser to resume at when the last page stopped part way" }
      - { name: meetSeen, type: "list of string", required: false, constraints: "8-character hashes of transcripts already reported inside the lookback window" }
    constraints:
      - "serialised as compact JSON, at most 4,000 characters (C4). Budget: header about 120, 40 feeds at about 30 each = 1,200, fullListing about 200, meet fields about 100; meetSeen takes what is left and is cut oldest first, a cut hash only costing one repeat fetch that U8 de-duplicates (BR3.4)"
    relationships: []

  - name: GoogleSubscription
    description: What subscribe returns as subscriptionId (C4) and U8 stores in providerSubscriptionId (at most 400 characters). It names every channel so unsubscribe can stop them.
    attributes:
      - { name: baseId, type: string, required: true, constraints: "random, 10 characters; channel n's id is '<baseId>-<n>'" }
      - { name: channels, type: "list of {feedKeyHash, actAs index, resourceId}", required: true, constraints: "one per Feed; resourceId as Google returned it" }
      - { name: actAs, type: "list of email", required: true, constraints: "the distinct people the channels were opened as, needed to stop them" }
      - { name: expiresAt, type: timestamp, required: true, constraints: "the expiry Google granted, up to one week (BR5.1)" }
    constraints:
      - "encoded form at most 400 characters; if the channels would not fit, subscribe refuses with not-supported (BR5.6)"
    relationships:
      - { to: Feed, cardinality: "1 to many", direction: "one channel per feed" }

  - name: DriveFileView
    description: What U10 reads about one Drive file to list it and to build its FetchedDocument (C4).
    attributes:
      - { name: fileId, type: string, required: true, constraints: "becomes externalId unchanged" }
      - { name: name, type: string, required: true, constraints: "becomes title, cut at 500 characters" }
      - { name: mimeType, type: string, required: true, constraints: "decides how text is read (BR4.1 to BR4.4)" }
      - { name: parents, type: "list of string", required: false }
      - { name: driveId, type: string, required: false, constraints: "set when the file is in a shared drive" }
      - { name: webViewLink, type: url, required: false, constraints: "becomes url" }
      - { name: lastModifyingUser, type: string, required: false, constraints: "display name; becomes author, cut at 200 characters" }
      - { name: modifiedTime, type: timestamp, required: true, constraints: "becomes sourceTimestamp" }
      - { name: trashed, type: boolean, required: true, default: false }
      - { name: size, type: integer, required: false, constraints: "bytes; for stored files only" }
    constraints: []
    relationships: []

  - name: MeetTranscriptView
    description: What U10 reads about one Meet transcript.
    attributes:
      - { name: conferenceRecordId, type: string, required: true }
      - { name: transcriptId, type: string, required: true }
      - { name: organiser, type: email, required: true, constraints: "the chosen person (or group member) it was found under" }
      - { name: state, type: enum, required: true, allowed: [STARTED, ENDED, FILE_GENERATED], constraints: "only FILE_GENERATED is reported" }
      - { name: documentId, type: string, required: true, constraints: "the Google Doc the transcript was saved to; read as the organiser" }
      - { name: endTime, type: timestamp, required: true, constraints: "the meeting's end; used only to find transcripts (BR3.6); sourceTimestamp is the transcript document's modified time (BR4.5)" }
      - { name: meetingTitle, type: string, required: false, constraints: "the transcript document's name; becomes title" }
    constraints:
      - "externalId is 'meet:<organiser>:<documentId>' (at most 400 characters), so a transcript found under two organisers is fetched as that organiser each time"
    relationships: []
```

## Summary

U10 holds no data of its own. It declares a `GoogleManifest` with two credential fields (`GoogleCredentials`: the service-account key and the Admin email, Q1). It offers three sorts of `ScopeOption`: folders and whole shared drives (kind `folder`, Q2), and people or groups whose meetings are read (kind `meeting`, Q4). The chosen scopes resolve at every check to `Feed`s: one per My Drive owner (read as that owner) and one per shared drive (read as a member), so every file in a chosen folder is read whoever owns it (Q1, Q5). U10 keeps its place between checks in a `GoogleCursor` that U8 stores. Push is a `GoogleSubscription`: one Drive channel per feed, all carrying the random secret U8 stores (Q6). `DriveFileView` and `MeetTranscriptView` are the slices of Google's answers that become C4 `FetchedDocument`s.
