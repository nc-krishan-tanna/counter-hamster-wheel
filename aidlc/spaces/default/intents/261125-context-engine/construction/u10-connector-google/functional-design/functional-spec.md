# Functional Specification — U10 Google Workspace connector

U10 brings Google Drive documents and Meet transcripts into the engine, for the folders, shared drives and meeting organisers an Admin chose. It implements story US1.1 (`inception/user-stories/stories.md`) with U19, which builds the Settings screens, and requirements FR5.2 and FR12.4 (`inception/requirements-analysis/requirements.md`). It is a library inside `worker` (`inception/units-generation/unit-of-work.md`, U10, kind library) that fills the Google Workspace slot of the Ingestion component (`inception/domain-design/components.md`). It follows the C4 connector contract (`inception/contract-design/contract-summary.md`, `connectors/docs/connector-contract.md`) exactly as U8 built it: U8 calls it, stores what it returns, and owns scheduling, health, de-duplication, deletions and the sensitive-content policy.

This file is the source of truth for U10's workflows. `entities.md` holds the shapes and `rules.md` holds the decisions (`BRx.y`). The answers behind them are in `functional-design-questions.md`: service account (Q1 A), folder and everything under it with whole shared drives (Q2 A), Google files plus text and Markdown (Q3 A), meetings by organiser (Q4 A), no per-file sharing filter (Q5 A), and Drive push with Meet on the regular check (Q6 A).

## Where U10 sits

```mermaid
flowchart LR
  Admin[Admin in Settings - U19] -->|key + admin email, scopes| API[api - U8 connections]
  API -->|testConnection, describeScopes| W[worker]
  Sched[U8 scheduler and push] -->|connection.sync| W
  W -->|C4 calls| G[U10 google-workspace connector]
  G -->|ctx.fetch only| Google[(Google: OAuth, Directory, Drive, Sheets, Meet)]
  Google -->|push to /v1/connector-push/token| API
```

Text view: the Admin enters the key and admin email in Settings (U19). `api` (U8) asks the worker to test them and list scope options through U10. U8's scheduler, or a Drive push, queues a sync; the worker calls U10's `listChanges` and `fetchDocument`. U10 talks to Google only through the call context's `fetch`.

## Workflows

### W1 Connect (AC1.1.1, AC1.1.3)

1. The Admin creates a Google Workspace connection in Settings, pasting the service-account key file and typing the Admin email (`GoogleCredentials`, BR1.1).
2. U8 calls `testConnection` (30 seconds).
3. U10 checks the key's shape and the email (BR1.2). On a bad shape it refuses with `auth-expired` and the reason.
4. U10 mints a token acting as the Admin email for every read-only scope (BR1.4). When Google refuses, U10 throws `auth-expired` with a reason that says what to fix: delegation not allowed for the listed scopes, unknown admin email, or key refused (BR1.3).
5. U10 reads the Workspace customer as the Admin. A 403 means the email is not a super admin (BR1.3).
6. U10 returns `externalAccountId` = the customer id. U8 checks that no other organisation holds this tenant, stores the credentials sealed, and shows the connection as waiting for its first sync. After the first sync, Settings shows it as Connected with the last-sync time (U8, U19).

On any refusal U8 saves nothing, and Settings shows the reason (AC1.1.3).

### W2 Choose scopes (AC1.1.2, FR12.4)

1. Settings asks U8 for scope options, and U8 calls `describeScopes` (30 seconds).
2. U10 lists the shared drives as `drive:<id>`, then the folders the Admin email owns or can see as `folder:<id>` labelled with their path (BR2.1). It then lists groups as `group:<email>` and active people as `person:<email>` (BR2.2). Each list holds at most 2,000 options.
3. The Admin picks folders, shared drives, people and groups. U19 warns that everything in a chosen folder is read, whatever its sharing (BR2.5, Q5).
4. U8 saves the scopes and resets the cursor when a scope is added (U8 BR2.5).

### W3 Full listing (first sync, or scopes changed)

1. U8 calls `listChanges` with a null cursor, or with a cursor whose `scopesDigest` no longer matches the scopes (BR3.1).
2. U10 works out the feeds (BR2.6): one per owner of a chosen My Drive folder, read as that owner, and one per chosen shared drive, read as a member. More than 40 feeds → `not-supported`, naming the limit (BR3.4).
3. U10 records a fresh change-feed position for each feed, so edits made during the listing are not lost.
4. Feed by feed, U10 lists every file that feed's person can see, one Google page at a time. It reports as `upsert` the files under a chosen scope at any depth, and skips folders and shortcuts (BR2.3, BR2.4). The cursor holds only the feed it is on and one page token, so it stays small however deep the folders go.
5. It stops at `pageSize` changes or after 45 seconds and returns `hasMore: true` with its place in the cursor (BR3.4). U8 calls again until `hasMore` is false.
6. After the Drive listing it lists transcripts from the last 30 days (W5), then sets the cursor's phase to `incremental`.

### W4 Incremental check (every U8 check, or after a push)

1. U8 calls `listChanges` with the stored cursor.
2. For each feed, U10 reads changes from its page token as the feed's person (BR3.2):
   - A file that is new or changed and lies under a chosen scope → `upsert` with that scope's id.
   - A file that was removed or trashed → `delete` (BR3.3).
   - A file moved out of every chosen scope → not reported. It is no longer read, and it stays stored until it is deleted or trashed, because Google's feed does not say where a file was before (BR3.3).
   - A folder or shortcut → ignored.
3. U10 then runs the transcript pass (W5).
4. When a chosen scope has vanished, or no one can read it as (BR2.6), U10 throws `not-supported` naming its id (BR3.5).
5. U10 pages exactly as in W3 step 4, and returns the new feed tokens in `nextCursor`.

### W5 Transcript pass (Q4, Q6)

1. Organisers = the chosen people plus the current active members of the chosen groups, nested groups included, sorted and deduplicated (BR3.7).
2. For each organiser, acting as that person, U10 lists the conference records that ended at or after `meetSince` minus 24 hours, and their transcripts (BR3.6). The day of overlap covers transcripts Google saves well after the meeting ends; `meetSeen` stops them being reported twice.
3. Each transcript in state `FILE_GENERATED` not yet in `meetSeen` → `upsert` with `externalId` `meet:<organiser>:<documentId>`. U10 records its hash in `meetSeen`. Transcripts still being written are found on a later check.
4. U10 skips an organiser it cannot read as (suspended, or no Meet licence).
5. When it reaches the last organiser, `meetSince` becomes the time the pass started. If the page fills first, `meetPosition` keeps its place.

### W6 Fetch a document

1. U8 calls `fetchDocument(externalId)` (60 seconds) for each `upsert`.
2. A Drive file: U10 reads its details (`DriveFileView`). A trashed or missing file → `not-supported` (BR4.6). Otherwise U10 reads it by type:
   - Google Doc or Slides → plain-text export (BR4.1).
   - Google Sheet → every tab, each headed by its name (BR4.2).
   - Plain text or Markdown → the stored bytes as text, plus the raw bytes and media type, refused over 25 MB (BR4.3).
   - Anything else (PDF, Word, PowerPoint, Excel, images) → `not-supported` "this file type is not read yet", which U8 skips and counts (BR4.4).
3. A `meet:` id: acting as the organiser, U10 exports the transcript's Google Doc as plain text, with kind `transcript` (BR4.5).
4. U10 fills in the title, link, author and time from Google, cut to C4's limits (BR4.6). U8 then de-duplicates by content hash. A transcript that also sits in a chosen folder is stored once.

### W7 Instant updates (Q6)

1. When the install has a public address, U8 calls `subscribe` with `callbackUrl` = `<public address>/v1/connector-push/<pushToken>`.
2. U10 works out the feeds as in W3 (BR2.6). It opens one Drive change channel per feed, as that feed's person, starting from a fresh start-page token. Every channel carries one random secret and lasts as long as Google allows, up to a week (BR5.1).
3. U10 returns the encoded `subscriptionId` (base id, channels with their resource ids, and the people they were opened as), the earliest `expiresAt`, and the `secret`. U8 stores the secret sealed. U10 refuses with `not-supported` in these cases:
   - Only meeting scopes are chosen.
   - The channels do not fit in 400 characters, roughly more than 6 feeds; this is checked before any channel opens (BR5.6).
   - A watch fails; U10 stops the channels it had already opened first.

   On any refusal, U8 keeps 2-minute checks.
4. Google calls the push address. U8 calls `verifyPush`, which accepts the call only when `X-Goog-Channel-Token` equals the secret, compared in constant time; the handshake is accepted the same way (BR5.4). U8 then queues a check (W4).
5. Within 24 hours of expiry U8 calls `renew`. Drive channels cannot be extended, so U10 answers `not-supported`. U8 then unsubscribes the old subscription and subscribes afresh with a new push token and secret (BR5.2, BR5.7). With one-week channels this happens about every six days.
6. On removal or disable, and before each fresh subscribe, U8 calls `unsubscribe`. U10 stops every named channel; a channel Google no longer knows counts as stopped (BR5.3).
7. Replacing the service-account key does not break push, because the secret is random, not derived from the key.
8. Changing scopes does not change the channels: newly added owners or shared drives get push at the next fresh subscribe, at most a week later. Until then they are picked up by U8's 15-minute check.
9. Transcripts have no push. They arrive on U8's regular check: within 15 minutes when push is active, within 2 minutes when it is not (BR5.5).

### Errors in every workflow

Google refusals map to C4 codes (BR6.1):
- Refused token or 401 → `auth-expired`: the connection fails at once.
- 429 or a rate-limit 403 → `rate-limited`, waiting for Google's `Retry-After` or 60 seconds.
- 5xx or a network error → `unavailable`.
- The call context's signal firing → `timeout`.

Messages carry codes, scopes and ids, never content. U10 makes no other call, writes nowhere and logs nothing (BR6.2). Tokens are reused in memory until 5 minutes before expiry (BR6.3).

## Cursor lifecycle

```mermaid
stateDiagram-v2
  [*] --> Full: null or stale cursor (BR3.1)
  Full --> Full: page returned, hasMore true
  Full --> Incremental: Drive listing and transcript pass done
  Incremental --> Incremental: each check or push (BR3.2, BR3.6)
  Incremental --> Full: scopes changed (digest differs)
  Incremental --> [*]: connection removed (U8)
```

Text view: a cursor starts in Full, stays in Full while the first listing pages, and becomes Incremental when that listing and the first transcript pass are done. It stays Incremental across checks, and goes back to Full whenever the chosen scopes change.

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
  GoogleManifest ||--|| GoogleCredentials : declares
  GoogleCredentials ||--o{ GoogleAccessToken : mints
  ScopeOption }o--|| GoogleCursor : "tracked by"
  Feed ||--|{ ScopeOption : serves
  GoogleSubscription ||--|{ Feed : "one channel per"
  DriveFileView }o--o{ ScopeOption : "lies under"
  MeetTranscriptView }o--|| ScopeOption : "found under"
```

## Rules summary (derived from `rules.md`)

- **Connecting:** one kind, a service-account key plus an admin email, read-only scopes. Refusals say what to fix (BR1.1 to BR1.4).
- **Choosing:** shared drives (whole) and visible folders, plus groups and people as meeting organisers. A folder includes everything under it, and nothing outside chosen scopes is read. Folders are read as their owner and shared drives as a member, with no per-file sharing filter (BR2.1 to BR2.6).
- **Listing:**
  - A full listing first, then change feeds, up to 40 feeds.
  - Deleted or trashed files are reported as deleted; a moved-out file is no longer read. A vanished scope fails the check.
  - Transcripts are found by organiser once saved, with groups expanded every check (BR3.1 to BR3.7).
- **Reading:**
  - Docs, Slides and Sheets are read as text, and text and Markdown files as stored.
  - Other types are skipped and counted for now.
  - Transcripts are read as their organiser (BR4.1 to BR4.6).
- **Push:** one Drive channel per feed with a random secret, up to a week. Renew answers not-supported so U8 subscribes afresh, and unsubscribe stops every channel. Transcripts have no push (BR5.1 to BR5.7).
- **Calls:** C4 error codes, `ctx.fetch` only, no logs, and tokens reused (BR6.1 to BR6.3).

## Hand-offs and follow-ups

- **U19 (Settings):**
  - The folder warning in W2 step 3 (Q5).
  - Setup help listing the BR1.4 scopes and how a super admin grants domain-wide delegation.
  - A note that a folder must be visible to the admin email to be offered.
  - When a scope list is cut at 2,000, a line saying so, suggesting a group for meetings (BR2.1, BR2.2).
- **U8 follow-up (Q3):** let connectors hand over raw PDF and Office files for U8's sandboxed extractor. Until then, BR4.4 skips and counts them.

## Contract changes (additive)

- **C4 and U8 push setup (BR5.7), made in U10's Code Generation:**
  - Today, a failed `renew` turns push off and U8 tries `renew` again with no fallback, and `renew` receives no `callbackUrl`. A provider whose subscriptions cannot be extended (Google Drive) could therefore keep push only until its first expiry.
  - The change: when `renew` throws `not-supported`, U8 calls `unsubscribe` on the old subscription, deletes it and its secret, and subscribes afresh with a new push token.
  - Other renew failures keep today's behaviour. The contract documentation gains this meaning of `not-supported` from `renew`.
  - The change is additive: existing kinds never throw it from `renew`.

## Assumptions to confirm in Code Generation

These were not checked against Google's live documentation in this stage:
- The Meet REST API accepts domain-wide delegation for listing a person's conference records and transcripts.
- Drive change channels last up to one week, and Google repeats the channel token in `X-Goog-Channel-Token`.
- Stopping a channel needs its id and resource id.
- A shared drive's members can be listed with domain-admin access.
- Drive's export limit for Docs and Slides is about 10 MB, so larger files fall to the BR4.1 refusal.

If any of these does not hold, Code Generation raises it before building, not after.
