# Functional Specification — U11 Microsoft 365 connector

U11 brings SharePoint and OneDrive documents, Teams channel and group-chat messages, and Teams meeting transcripts into the engine, for the scopes an Admin chose. It implements story US1.2 (`inception/user-stories/stories.md`) with U19, which builds the Settings screens, and requirements FR5.3 and FR12.4 (`inception/requirements-analysis/requirements.md`). It is a library inside `worker` (`inception/units-generation/unit-of-work.md`, U11, kind library; `inception/units-generation/unit-of-work-story-map.md`, US1.2) that fills the Microsoft 365 slot of the Ingestion component (`inception/domain-design/components.md`). It follows the C4 connector contract (`inception/contract-design/contract-summary.md`, `connectors/docs/connector-contract.md`) as U8 built it and U10 extended it: U8 calls it, stores what it returns, and owns scheduling, health, de-duplication, deletions and the sensitive-content policy.

This file is the source of truth for U11's workflows. `entities.md` holds the shapes and `rules.md` holds the decisions (`BRx.y`). The answers behind them are in `functional-design-questions.md`: an app registration with a client secret and tenant-wide admin consent (Q1 A); sites, libraries, OneDrives and folders, each with everything under it (Q2 A); team channels plus chosen group chats, never one-to-one chats (Q3 B); Office and PDF files through U8's extractor (Q4 A); and meetings by organiser and by channel (Q5 C). Two choices are carried forward from Google (U10 Q5 and Q6): no per-item sharing filter, and instant updates where Microsoft can push simply.

## Where U11 sits

```mermaid
flowchart LR
  Admin["Admin in Settings - U19"] -->|"tenant id, client id, secret, scopes"| API["api - U8 connections"]
  API -->|"testConnection, describeScopes"| W[worker]
  Sched["U8 scheduler and push"] -->|connection.sync| W
  W -->|"C4 calls"| M["U11 microsoft-365 connector"]
  M -->|"ctx.fetch only"| MS[("Microsoft: Entra token, Graph")]
  MS -->|"push to /v1/connector-push/token"| API
  W -->|"raw Office and PDF bytes"| X["U8 sandboxed extractor"]
```

<!-- Text fallback: the Admin enters the tenant id, client id, client secret and scopes in Settings (U19). api (U8) asks the worker to test them and list scope options through U11. U8's scheduler, or a push from Microsoft Graph, queues a sync; the worker calls U11's listChanges and fetchDocument. U11 talks to Microsoft only through the call context's fetch. Office and PDF files come back as raw bytes, and U8 pulls their text out with its sandboxed extractor. -->

## Workflows

### W1 Connect (AC1.2.1, AC1.2.3)

1. A Global Administrator registers an app in Microsoft Entra, adds the BR1.4 application permissions, grants admin consent for the tenant, and creates a client secret. U19's setup help lists these steps, plus the Teams application access policy for meetings.
2. The Admin creates a Microsoft 365 connection in Settings, typing the tenant id, client id and client secret (`MicrosoftCredentials`, BR1.1).
3. U8 calls `testConnection` (30 seconds).
4. U11 checks the two ids are GUIDs, then mints an app-only token (BR1.2). When Microsoft refuses, U11 throws `auth-expired` with a reason that says what to fix: unknown tenant, unknown app, or secret refused or expired (BR1.3).
5. U11 compares the permissions the token carries with BR1.4. Any missing one → `auth-expired` naming them.
6. U11 reads one page of users to prove Graph answers, and returns `externalAccountId` = the tenant id. U8 checks that no other organisation holds this tenant, stores the credentials sealed, and shows the connection as waiting for its first sync. After the first sync, Settings shows it as Connected with the last-sync time (U8, U19; AC1.2.1).

On any refusal U8 saves nothing, and Settings shows the reason. When consent is withdrawn later, the next check gets a token without the permissions, or a 403 saying the app lacks them; U11 throws `auth-expired` naming them, and U8 fails the connection at once and shows the reason (BR6.1, AC1.2.3).

### W2 Choose scopes (AC1.2.2, FR12.4)

1. Settings asks U8 for scope options, and U8 calls `describeScopes` (30 seconds).
2. U11 lists, at most 2,000 of each kind:
   - Folder kind (BR2.1): sites, their document libraries, folders up to three levels below each library root, then each active person's OneDrive and its top-level folders.
   - Channel kind (BR2.2): every channel of every team, then group chats with a topic or at least three members. One-to-one and meeting chats are never offered.
   - Meeting kind (BR2.3): groups, people, then team channels whose meetings are read.
3. The Admin picks. U19 warns that everything in a chosen scope is read whatever its sharing, and that group chats are private conversations (BR2.6).
4. U8 saves the scopes and resets the cursor when a scope is added (U8 BR2.5).

### W3 Full listing (first sync, or scopes changed)

1. U8 calls `listChanges` with a null cursor, or with a cursor whose `scopesDigest` no longer matches the scopes (BR3.1).
2. U11 works out the drive feeds (BR2.7): one per document library of a chosen site, and one per drive of a chosen library, OneDrive or folder. More than 20 feeds, or more than 200 chosen channels and chats → `not-supported`, naming the limit (BR3.4).
3. Feed by feed, U11 pages through the drive's delta from the start. It reports as `upsert` the files under a chosen scope at any depth, and skips folders and packages (BR2.4, BR2.5). At the end of each feed it keeps the delta token Graph gives, so edits made during the listing are not lost.
4. It stops at `pageSize` changes or after 45 seconds and returns `hasMore: true` with its place (feed and Graph's skip token) in the cursor (BR3.4). U8 calls again until `hasMore` is false.
5. After the drive feeds, it sets `chatSince` and `meetSince` to 30 days ago and runs the chat pass (W5) and the transcript pass (W6). Then the cursor's phase becomes `incremental`.

### W4 Incremental check (every U8 check, or after a push)

1. U8 calls `listChanges` with the stored cursor.
2. For each drive feed, U11 reads the delta from its token (BR3.2):
   - A file that is new or changed and lies under a chosen scope → `upsert` with that scope's id.
   - A deleted file → `delete` (BR3.3).
   - A file moved out of every chosen scope → not reported; it is no longer read and stays stored until it is deleted, as for Google (BR3.3).
   - A folder or package → ignored.
   - A feed that is new since the last check (a library added to a chosen site) → listed in full first.
3. U11 then runs the chat pass (W5) and the transcript pass (W6).
4. When a chosen scope has vanished, or the app can no longer read it, U11 throws `not-supported` naming its id (BR3.5).
5. U11 pages as in W3 step 4, and returns the new delta tokens in `nextCursor`.

### W5 Chat pass (Q3)

1. For each chosen channel, U11 lists the messages and replies changed at or after `chatSince` minus 10 minutes (BR3.6).
2. Each conversation touched → one `upsert`, `thread:<teamId>:<channelId>:<rootMessageId>`. A conversation whose root was deleted → `delete`.
3. For each chosen group chat, U11 lists the messages changed in the same window. Each UTC day touched → one `upsert`, `chatday:<chatId>:<day>`.
4. Channels and chats that were not chosen are never read (AC1.2.2).
5. When every conversation is done, `chatSince` becomes the time the pass started. If the page fills first, `chatPosition` keeps its place. The 10-minute overlap catches edits made while the last pass ran; U8 de-duplicates what did not change.

### W6 Transcript pass (Q5)

1. Organisers = the chosen people plus the current members of the chosen groups, nested groups included, deduplicated and sorted (BR3.9).
2. For each organiser, U11 lists the transcripts of meetings they organised, created at or after `meetSince` minus 24 hours (BR3.7). The day of overlap covers transcripts saved well after the meeting ends; `meetSeen` stops them being reported twice.
3. For each chosen channel-meetings scope, U11 reads only the channel's messages that record a saved transcript, in the same window. Each names the meeting and its organiser (BR3.8). Ordinary messages are not read here.
4. Each transcript not yet in `meetSeen` → `upsert`, `meet:<organiserId>:<meetingId>:<transcriptId>`. U11 records its hash in `meetSeen`.
5. U11 skips an organiser it cannot read (no Teams licence, or gone). When every organiser is refused, it throws `not-supported` naming the Teams application access policy (BR1.3).
6. When it reaches the end, `meetSince` becomes the time the pass started. If the page fills first, `meetPosition` keeps its place.

### W7 Fetch a document

1. U8 calls `fetchDocument(externalId)` (60 seconds) for each `upsert`.
2. A `file:` id: U11 reads the item (`DriveItemView`). A deleted or missing item → `not-supported` (BR4.8). Otherwise U11 reads it by type:
   - Word, PowerPoint, Excel (current formats) or PDF → raw bytes and media type, no text, refused over 25 MB. U8 pulls the text out with its sandboxed upload extractor (BR4.1).
   - Plain text or Markdown → the stored bytes as text, plus the raw bytes and media type, refused over 25 MB (BR4.2).
   - Anything else (older Office formats, images, video, OneNote, Loop) → `not-supported` "this file type is not read yet", which U8 skips and counts (BR4.3).
3. A `thread:` id: the root and every reply, oldest first, each as `<author> (<time>):` and its plain text, kind `message` (BR4.4, BR4.7).
4. A `chatday:` id: that UTC day's messages in the same layout, kind `message` (BR4.5).
5. A `meet:` id: the transcript read through its organiser as WebVTT and turned into `<speaker>: <words>` lines, kind `transcript` (BR4.6).
6. U11 fills in the title, link, author and time from Microsoft, cut to C4's limits (BR4.8). U8 then de-duplicates by content hash.

### W8 Instant updates (carried forward from U10 Q6)

1. When the install has a public address, U8 calls `subscribe` with `callbackUrl` = `<public address>/v1/connector-push/<pushToken>`.
2. U11 works out the drive feeds (W3 step 2). More than 10 → `not-supported`, before anything is created (BR5.5). Only channel or meeting scopes → `not-supported` "nothing to watch".
3. U11 makes a random secret and creates one Graph subscription per feed on the drive's root, with `clientState` = the secret and the longest expiry Graph allows (BR5.1).
4. While each subscription is being created, Graph calls the push address with a `validationToken` in the query. U8 does not hold the secret yet, so it calls `verifyPush` with an empty secret, and U11 answers `200 text/plain` echoing the token; no sync is queued (BR5.4, BR5.6).
5. U11 returns the encoded `subscriptionId`, the earliest `expiresAt` and the `secret`. U8 stores the secret sealed. If any create fails, U11 deletes those already made and throws; U8 keeps 2-minute checks.
6. Graph calls the push address when files change. U8 calls `verifyPush`, which accepts the call only when every notification's `clientState` equals the secret, compared in constant time (BR5.4). U8 then queues a check (W4).
7. Within 24 hours of expiry U8 calls `renew`. U11 extends every subscription and returns the earliest new expiry. If Graph no longer knows one, U11 answers `not-supported`, and U8 unsubscribes and subscribes afresh (BR5.2, U10 BR5.7).
8. On removal or disable, and before a fresh subscribe, U8 calls `unsubscribe`. U11 deletes every named subscription; one Graph no longer knows counts as deleted (BR5.3).
9. Changing scopes does not change the subscriptions: a new library or OneDrive gets push at the next fresh subscribe. Until then U8's 15-minute check picks it up.
10. Teams messages and transcripts have no push. They arrive on U8's regular check: within 15 minutes when push is active, within 2 minutes when it is not (BR5.7).

### Errors in every workflow

Microsoft refusals map to C4 codes (BR6.1):
- Refused token, 401, a 403 for a missing permission, or a new token without a BR1.4 permission → `auth-expired`: the connection fails at once (AC1.2.3).
- 429, or 503 with `Retry-After` → `rate-limited`, waiting for `Retry-After` or 60 seconds.
- Other 5xx or a network error → `unavailable`.
- The call context's signal firing → `timeout`.
- Any other 404 or 403 on a chosen scope → `not-supported` naming it (BR3.5).

Messages carry codes, permissions and ids, never content. U11 makes no other call, follows next-page links only to Graph, writes nowhere and logs nothing (BR6.2). Tokens are reused in memory until 5 minutes before expiry (BR6.3).

## Cursor lifecycle

```mermaid
stateDiagram-v2
  [*] --> Full: null or stale cursor
  Full --> Full: page returned, hasMore true
  Full --> Incremental: drive listing, chat pass and transcript pass done
  Incremental --> Incremental: each check or push
  Incremental --> Full: scopes changed, digest differs
  Incremental --> [*]: connection removed by U8
```

<!-- Text fallback: a cursor starts in Full, stays in Full while the first listing pages, and becomes Incremental when the drive listing and the first chat and transcript passes are done. It stays Incremental across checks, and goes back to Full whenever the chosen scopes change. -->

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
  MicrosoftManifest ||--|| MicrosoftCredentials : declares
  MicrosoftCredentials ||--o{ GraphAccessToken : mints
  ScopeOption }o--|| MicrosoftCursor : "tracked by"
  DriveFeed ||--|{ ScopeOption : serves
  MicrosoftSubscription ||--|{ DriveFeed : "one subscription per"
  DriveItemView }o--o{ ScopeOption : "lies under"
  ChannelThreadView }o--|| ScopeOption : "read from"
  ChatDayView }o--|| ScopeOption : "read from"
  TranscriptView }o--|| ScopeOption : "found under"
```

<!-- Text fallback: the manifest declares the credentials, which mint access tokens. Chosen scope options are tracked by the cursor. Each drive feed serves one or more folder-kind scopes, and push has one Graph subscription per drive feed. Drive items lie under folder scopes; channel threads and chat days are read from channel-kind scopes; transcripts are found under meeting-kind scopes. -->

## Rules summary (derived from `rules.md`)

- **Connecting:** one kind, an app registration's tenant id, client id and secret, with tenant-wide consent to read-only permissions. The test checks every permission is granted; refusals say what to fix (BR1.1 to BR1.4).
- **Choosing:**
  - Sites, libraries, OneDrives and folders, each with everything under it (BR2.1, BR2.4, BR2.5).
  - Team channels and group chats; never one-to-one chats (BR2.2).
  - People, groups and channels for meetings (BR2.3).
  - No per-item sharing filter; one change feed per library or OneDrive (BR2.6, BR2.7).
- **Listing:**
  - A full listing first, then each drive's delta, up to 20 feeds and 200 conversations.
  - Deleted files are reported as deleted; a moved-out file is no longer read. A vanished scope fails the check.
  - Channels and group chats read for changes since the last check, 30 days back at first.
  - Transcripts by organiser and by channel, once saved (BR3.1 to BR3.9).
- **Reading:**
  - Office and PDF files go to U8's extractor as raw bytes; text and Markdown are read as stored; other types are skipped and counted.
  - A channel conversation is one document; a group chat is one document per day.
  - Transcripts are read speaker by speaker (BR4.1 to BR4.8).
- **Push:** one Graph subscription per drive feed with a random secret, extended on renew, deleted on unsubscribe, and up to 10 feeds. The handshake is echoed; Teams messages and transcripts have no push (BR5.1 to BR5.7).
- **Calls:** C4 error codes, `ctx.fetch` only, no logs, and tokens reused (BR6.1 to BR6.3).

## Hand-offs and follow-ups

- **U19 (Settings):**
  - The warnings in W2 step 3 (BR2.6).
  - Setup help: registering the app, the BR1.4 permissions, admin consent, the Teams application access policy for meetings, and the reminder that client secrets expire and must be replaced in Settings.
  - When a scope list is cut at 2,000, a line saying so, suggesting a site, library or group instead (BR2.1 to BR2.3).
- **U10 follow-up:** once BR4.1 lands, Google can hand PDFs and Office files to the same extractor instead of skipping them (U10 BR4.4).

## Contract changes (additive, made in U11's Code Generation)

- **Raw-only documents (BR4.1, Q4):**
  - Today a fetched document must carry text; empty text is skipped.
  - The change: `text` may be absent when `raw` is present and `mediaType` is PDF, Word, PowerPoint or Excel. U8 runs the same sandboxed extraction it runs for uploads, stores the extracted text, and skips and counts a document whose extraction fails or is empty.
  - Additive: existing kinds always send text.
- **Push handshake (BR5.6):**
  - Today `verifyPush` receives headers and body only, and U8 answers 202 without calling it when the push token has no stored secret.
  - The change: `verifyPush` also receives the query parameters. When the token's subscription is still being set up (no secret stored), U8 calls `verifyPush` with an empty secret and returns only its challenge answer, never queuing a sync.
  - Additive: Google ignores the query, and an empty secret never matches a push.
- The contract documentation (`connectors/docs/connector-contract.md`, generated from `connectors/src/contract.ts`) and C4 in `inception/contract-design/contract-summary.md` gain both.

## Assumptions to confirm in Code Generation

These were not checked against Microsoft's live documentation in this stage:
- App-only access to Teams channel and chat messages (`ChannelMessage.Read.All`, `Chat.Read.All`) may need Microsoft's approval for protected Teams APIs, and some message APIs are metered. The listing must use the non-metered calls.
- App-only reading of transcripts needs a Teams application access policy, and Graph can list a person's transcripts across their meetings since a given time.
- A channel's messages record a saved meeting transcript with the meeting and its organiser, so BR3.8 works.
- Channel and chat messages can be listed by last change time, replies included.
- Drive delta tokens fit the cursor budget (about 140 characters each), and a Graph subscription on a drive root lasts close to 30 days and can be extended.
- An app-only token lists the application permissions it was granted, so BR1.2 can name missing ones.

If any of these does not hold, Code Generation raises it before building, not after.
