# Entities — U11 Microsoft 365 connector

Source of truth for the shapes U11 handles. U11 is a library inside `worker` that follows the C4 connector contract U8 built and U10 extended (`connectors/docs/connector-contract.md`, `inception/contract-design/contract-summary.md` C4). It stores nothing itself: U8 keeps the connection, its scopes, the cursor, the push subscription and the documents. The shapes below are what U11 reads from and writes into those U8 fields, so they are value objects, not tables.

Inputs: `inception/units-generation/unit-of-work.md` (U11), `inception/units-generation/unit-of-work-story-map.md` (US1.2, shared with U19), `inception/user-stories/stories.md` (US1.2), `inception/requirements-analysis/requirements.md` (FR5.3, FR5.7, FR5.8, FR12.2, FR12.4, NFR5, NFR6), `inception/domain-design/components.md` (Ingestion: Connection, SourceDocument) and `inception/contract-design/contract-summary.md` (C4). Answers are in `functional-design-questions.md`.

```yaml
entities:
  - name: MicrosoftManifest
    description: The registry entry U8 checks at start-up (U8 BR1.1, BR1.2).
    attributes:
      - { name: kindId, type: string, required: true, allowed: [microsoft-365] }
      - { name: displayName, type: string, required: true, allowed: ["Microsoft 365"] }
      - { name: contractVersion, type: integer, required: true, allowed: [1] }
      - { name: scopeKinds, type: "list of enum", required: true, allowed: [[folder, channel, meeting]] }
      - { name: credentialFields, type: "list of {name, label, secret}", required: true, constraints: "exactly the three MicrosoftCredentials fields, in that order" }
      - { name: pushMode, type: enum, required: true, allowed: [webhook] }
    constraints:
      - "listed once in connectors/src/registry.ts; nothing else in the core changes for the kind itself (FR5.1); the two additive C4 changes are BR4.1 and BR5.6"
    relationships:
      - { to: MicrosoftCredentials, cardinality: "1 to 1", direction: "manifest declares the credential fields" }

  - name: MicrosoftCredentials
    description: What the Admin types into Settings (Q1 A). U8 stores it sealed and passes it into every call; U11 never keeps it.
    attributes:
      - { name: tenantId, type: string, required: true, constraints: "secret: false; the Microsoft Entra tenant id, a GUID" }
      - { name: clientId, type: string, required: true, constraints: "secret: false; the app registration's application (client) id, a GUID" }
      - { name: clientSecret, type: string, required: true, constraints: "secret: true; a client secret of that app registration; 1 to 500 characters" }
    constraints:
      - "a Global Administrator has granted admin consent to every MicrosoftPermission (BR1.4)"
    relationships:
      - { to: GraphAccessToken, cardinality: "1 to many", direction: "credentials mint an app-only token, again when it nears expiry" }

  - name: GraphAccessToken
    description: A short-lived app-only Microsoft Graph token minted with the client credentials. Held only in the worker's memory.
    attributes:
      - { name: tenantId, type: string, required: true }
      - { name: clientId, type: string, required: true }
      - { name: secretHash, type: string, required: true, constraints: "a hash of the client secret, so a replaced secret mints a new token" }
      - { name: expiresAt, type: timestamp, required: true }
    constraints:
      - "kept in memory for reuse until 5 minutes before expiry (BR6.3); never stored, logged or returned"
    relationships: []

  - name: ScopeOption
    description: One thing the Admin may choose (C4 ScopeOption). U11 offers three kinds.
    attributes:
      - { name: scopeId, type: string, required: true, max: 400, constraints: "kind folder: 'site:<siteId>', 'library:<driveId>', 'onedrive:<driveId>' or 'folder:<driveId>:<itemId>'; kind channel: 'channel:<teamId>:<channelId>' or 'chat:<chatId>'; kind meeting: 'person:<userId>', 'group:<groupId>' or 'channelmeetings:<teamId>:<channelId>'" }
      - { name: kind, type: enum, required: true, allowed: [folder, channel, meeting] }
      - { name: label, type: string, required: true, max: 200, constraints: "site: 'Site: <name>'; library: '<site> / <library>'; onedrive: 'OneDrive: <person name> <email>'; folder: its path, for example 'Policies site / Documents / HR'; channel: '<team> / <channel>'; chat: 'Group chat: <topic>', or its first three members' names when it has no topic; person: '<name> <email>'; group: 'Group: <name>'; channelmeetings: 'Meetings in <team> / <channel>'; cut at 200 characters" }
    constraints:
      - "describeScopes returns at most 2,000 options of each kind (BR2.1 to BR2.3)"
      - "choosing a channel's messages (channel kind) and its meetings (meeting kind) are separate choices"
    relationships:
      - { to: MicrosoftCursor, cardinality: "many to 1", direction: "the chosen scopes decide which feeds and conversations the cursor tracks" }

  - name: DriveFeed
    description: One document library or OneDrive U11 reads changes from (BR2.7). Derived from the chosen folder scopes at every check, never chosen directly.
    attributes:
      - { name: driveId, type: string, required: true, constraints: "a site scope gives one feed per document library in the site; library, onedrive and folder scopes give their own drive" }
    constraints:
      - "at most 20 feeds per connection (BR3.4)"
    relationships:
      - { to: ScopeOption, cardinality: "1 to many", direction: "a feed serves one or more chosen folder-kind scopes on the same drive" }

  - name: MicrosoftCursor
    description: The opaque position U11 hands back from listChanges and U8 stores (C4 nextCursor).
    attributes:
      - { name: version, type: integer, required: true, allowed: [1] }
      - { name: phase, type: enum, required: true, allowed: [full, incremental], constraints: "full while the first listing of the chosen scopes is still paging" }
      - { name: scopesDigest, type: string, required: true, constraints: "a short hash of the chosen scope ids; a cursor whose digest no longer matches is treated as null (BR3.1)" }
      - { name: driveTokens, type: "map of drive id hash (8 characters) to Graph delta token", required: true, constraints: "one entry per DriveFeed" }
      - { name: fullListing, type: "{ feedIndex, skipToken }", required: false, constraints: "during phase full: the feed being listed and Graph's place inside it" }
      - { name: chatSince, type: timestamp, required: false, constraints: "messages changed at or after this time minus 10 minutes are read (BR3.6)" }
      - { name: chatPosition, type: integer, required: false, constraints: "the conversation to resume at when the last page stopped part way" }
      - { name: meetSince, type: timestamp, required: false, constraints: "transcripts created at or after this time minus 24 hours are looked for (BR3.7)" }
      - { name: meetPosition, type: integer, required: false, constraints: "the organiser to resume at" }
      - { name: meetSeen, type: "list of string", required: false, constraints: "8-character hashes of transcripts already reported inside the lookback window" }
    constraints:
      - "serialised as compact JSON, at most 4,000 characters (C4). Budget: header about 150, 20 drive tokens at up to about 140 each = 2,800, fullListing up to about 400, chat and meet fields about 150; meetSeen takes what is left and is cut oldest first, a cut hash only costing one repeat fetch that U8 de-duplicates (BR3.4)"
    relationships: []

  - name: MicrosoftSubscription
    description: What subscribe returns as subscriptionId (C4) and U8 stores in providerSubscriptionId (at most 400 characters). It names every Graph subscription so renew and unsubscribe can reach them.
    attributes:
      - { name: graphSubscriptionIds, type: "list of GUID", required: true, constraints: "one per DriveFeed, in feed order" }
      - { name: expiresAt, type: timestamp, required: true, constraints: "the earliest expiry Graph granted (BR5.1)" }
    constraints:
      - "encoded form at most 400 characters, so at most 10 drive feeds; more and subscribe refuses with not-supported (BR5.5)"
    relationships:
      - { to: DriveFeed, cardinality: "1 to many", direction: "one Graph subscription per feed" }

  - name: DriveItemView
    description: What U11 reads about one SharePoint or OneDrive item to list it and to build its FetchedDocument (C4).
    attributes:
      - { name: driveId, type: string, required: true }
      - { name: itemId, type: string, required: true, constraints: "externalId is 'file:<driveId>:<itemId>'" }
      - { name: name, type: string, required: true, constraints: "becomes title, cut at 500 characters" }
      - { name: facet, type: enum, required: true, allowed: [file, folder, package, deleted], constraints: "only file items are listed (BR2.5)" }
      - { name: mimeType, type: string, required: false, constraints: "decides how the file is read (BR4.1 to BR4.3)" }
      - { name: parentId, type: string, required: false, constraints: "walked to decide whether the item lies under a chosen folder (BR2.4)" }
      - { name: webUrl, type: url, required: false, constraints: "becomes url" }
      - { name: lastModifiedBy, type: string, required: false, constraints: "display name; becomes author, cut at 200 characters" }
      - { name: lastModifiedDateTime, type: timestamp, required: true, constraints: "becomes sourceTimestamp" }
      - { name: size, type: integer, required: false, constraints: "bytes" }
    constraints: []
    relationships: []

  - name: ChannelThreadView
    description: One channel conversation: a root message and its replies, read as one document (BR4.4).
    attributes:
      - { name: teamId, type: string, required: true }
      - { name: channelId, type: string, required: true }
      - { name: rootMessageId, type: string, required: true, constraints: "externalId is 'thread:<teamId>:<channelId>:<rootMessageId>'" }
      - { name: subject, type: string, required: false, constraints: "the root message's subject; becomes title, else '<team> / <channel>: ' and the first 80 characters of the root text" }
      - { name: messages, type: "list of {author, createdDateTime, lastModifiedDateTime, body, deleted}", required: true, constraints: "the root first, then replies oldest first" }
      - { name: webUrl, type: url, required: false }
    constraints: []
    relationships: []

  - name: ChatDayView
    description: One day of one chosen group chat, read as one document (BR4.5). Group chats have no threads, so a day is the unit.
    attributes:
      - { name: chatId, type: string, required: true }
      - { name: day, type: date, required: true, constraints: "UTC; externalId is 'chatday:<chatId>:<yyyy-mm-dd>'" }
      - { name: topic, type: string, required: false }
      - { name: messages, type: "list of {author, createdDateTime, lastModifiedDateTime, body, deleted}", required: true, constraints: "messages created that UTC day, oldest first" }
    constraints: []
    relationships: []

  - name: TranscriptView
    description: What U11 reads about one Teams meeting transcript.
    attributes:
      - { name: organiserId, type: string, required: true, constraints: "the user id of the meeting's organiser; the transcript is read through them" }
      - { name: meetingId, type: string, required: true }
      - { name: transcriptId, type: string, required: true, constraints: "externalId is 'meet:<organiserId>:<meetingId>:<transcriptId>', at most 400 characters" }
      - { name: createdDateTime, type: timestamp, required: true, constraints: "when the transcript was saved; used to find it (BR3.7) and becomes sourceTimestamp" }
      - { name: subject, type: string, required: false, constraints: "the meeting's subject; becomes title" }
      - { name: foundUnder, type: string, required: true, constraints: "the chosen scope it was found under: a person, a group or a channelmeetings scope" }
    constraints: []
    relationships: []
```

## Summary

U11 holds no data of its own. It declares a `MicrosoftManifest` with three credential fields (`MicrosoftCredentials`: tenant id, client id and client secret of an app registration with tenant-wide admin consent, Q1). It offers three kinds of `ScopeOption`: SharePoint sites, document libraries, OneDrives and folders inside them (kind `folder`, Q2); team channels and named group chats (kind `channel`, Q3); and people, groups and channels whose meetings' transcripts are read (kind `meeting`, Q5). The folder scopes resolve at every check to `DriveFeed`s, one per document library or OneDrive. U11 keeps its place between checks in a `MicrosoftCursor` that U8 stores. Push is a `MicrosoftSubscription`: one Graph subscription per drive feed, all carrying the random secret U8 stores. `DriveItemView`, `ChannelThreadView`, `ChatDayView` and `TranscriptView` are the slices of Microsoft's answers that become C4 `FetchedDocument`s; Office and PDF files go to U8's extractor as raw bytes (Q4).
