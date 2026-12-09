# Functional Specification — U12 Slack connector

U12 brings messages from the Slack channels an Admin chose into the engine. It implements story US1.3 (`inception/user-stories/stories.md`) with U19, which builds the Settings screens, and requirements FR5.4 and FR12.4 (`inception/requirements-analysis/requirements.md`). It is a library inside `worker` (`inception/units-generation/unit-of-work.md`, U12, kind library; `inception/units-generation/unit-of-work-story-map.md`, US1.3) that fills the Slack slot of the Ingestion component (`inception/domain-design/components.md`). It follows the C4 connector contract (`inception/contract-design/contract-summary.md`, `connectors/docs/connector-contract.md`) as U8 built it and U10 and U11 extended it.

This file is the source of truth for U12's workflows. `entities.md` holds the shapes and `rules.md` holds the decisions (`BRx.y`). The answers behind them are in `functional-design-questions.md`: the organisation's own Slack app and its bot token (Q1 A); public, private and shared channels, never direct messages (Q2 A); one document per message and its thread (Q3 A); checks every 2 minutes re-reading 7 days (Q4 A); and instant events where the install has a public address (Q5 B).

Answering questions inside Slack is U16's (C6), through its own events; U12 only reads channels.

## Where U12 sits

```mermaid
flowchart LR
  Admin["Admin in Settings - U19"] -->|"bot token, signing secret, channels"| API["api - U8 connections"]
  API -->|"testConnection, describeScopes"| W[worker]
  Sched["U8 scheduler, every 2 minutes"] -->|connection.sync| W
  W -->|"C4 calls"| S["U12 slack connector"]
  S -->|"ctx.fetch only"| SL[("Slack Web API")]
  SL -->|"signed events to /v1/connector-push/token"| API
```

<!-- Text fallback: the Admin pastes the bot token, the signing secret and the chosen channels into Settings (U19). api (U8) asks the worker to test them and list channels through U12. U8's scheduler queues a check every 2 minutes; the worker calls U12's listChanges and fetchDocument, and U12 talks to Slack only through the call context's fetch. Where the install has a public address, Slack sends signed events to the push address, and U8 asks U12 to check them. -->

## Workflows

### W1 Connect (AC1.3.1, AC1.3.3)

1. The Admin creates a Slack app in their workspace from the app manifest U12 publishes (BR1.4), installs it, and copies its bot token and signing secret. U19's setup help lists these steps.
2. The Admin creates a Slack connection in Settings, pasting both (`SlackCredentials`, BR1.1).
3. U8 calls `testConnection` (30 seconds).
4. U12 checks the two values' shape, calls `auth.test`, and checks the app is installed in one workspace with every BR1.4 permission (BR1.2). A refusal says what to fix (BR1.3).
5. U12 returns the workspace id. U8 checks no other organisation holds this workspace, stores the credentials sealed and shows the connection as waiting for its first sync.

When the token is later revoked or the app removed, the next call gets `invalid_auth` or `token_revoked`; U12 throws `auth-expired`, and U8 fails the connection at once and shows Slack as failed in Settings (BR1.3, AC1.3.3).

### W2 Choose channels (AC1.3.2, FR12.4)

1. Settings asks U8 for scope options, and U8 calls `describeScopes` (30 seconds).
2. U12 lists public channels and the private channels the app was invited to, shared ones marked, at most 2,000 (BR2.1).
3. The Admin picks up to 50 (BR2.2). U19 warns as in BR2.3.
4. U8 saves the scopes and resets the cursor when one is added (U8 BR2.5).

### W3 Full listing (first sync, or channels changed)

1. U8 calls `listChanges` with a null or stale cursor (BR3.1); a cursor whose last pass is more than 30 days old is stale too.
2. Channel by channel, in id order, U12 reads the last 30 days of history, joining a public channel first when needed (BR3.6).
3. Each message (system messages left out, BR3.3) → `upsert` of its thread's id, `thread:<channelId>:<ts of the thread's first message>` (BR3.7).
4. U12 stops at `pageSize` changes or 45 seconds, returning `hasMore: true` and its place (BR3.4). U8 calls again until `hasMore` is false.
5. When every channel is done, the cursor becomes `incremental` with `since` = when the pass started.

### W4 Regular check (every 2 minutes)

1. U8 calls `listChanges` with the stored cursor.
2. For each chosen channel U12 reads the last 7 days of history, or back to the last pass when that was longer ago (after an outage), and reports each thread that is new, edited or has new replies since the last pass, with 10 minutes of overlap (BR3.2, BR3.7).
3. A vanished, archived or unreadable channel fails the check, naming it (BR3.5).
4. Paging is as in W3 step 4. When the pass completes, `since` moves on.

### W5 Fetch a document

1. U8 calls `fetchDocument(thread:<channelId>:<ts>)` (60 seconds) for each `upsert`.
2. U12 reads the thread's replies and builds the text, oldest first, in plain text with names and links kept and files named (BR4.1, BR4.2).
3. U12 fills in title, permalink, author and time (BR4.3). A thread that is gone → `not-supported` (BR4.4), which U8 skips and counts.
4. U8 de-duplicates by content hash, so a thread re-read with no change stores nothing new.

### W6 Instant events (Q5 B)

1. When the install has a public address, U8 calls `subscribe`. U12 creates nothing at Slack and returns `slack:<teamId>`, no expiry, and the signing secret (BR5.1).
2. U19 shows the Admin the push address, `<public address>/v1/connector-push/<pushToken>`, to paste into the app's Event Subscriptions page (BR5.7).
3. Slack checks the address with a signed `url_verification`. U8 calls `verifyPush`, and U12 answers with the challenge (BR5.3).
4. Slack then sends a signed event for each message posted, edited or deleted in any channel the app is in. U8 calls `verifyPush`; U12 checks the signature and age (BR5.2) and returns the thread the event changed, as an upsert or delete (BR5.4).
5. U8 keeps only changes in chosen channels (AC1.3.2), saves them as pending push changes for the connection, and requests a sync as today. The next sync run takes them when it starts and applies them in arrival order before `listChanges`: upserts are fetched (W5), deletes are marked deleted. Changes that arrive while a run is going wait for the next run (BR5.7).
6. Checks stay every 2 minutes whatever the events do (BR5.6). `renew` and `unsubscribe` change nothing at Slack (BR5.5).

Without a public address, W6 does not run, and the limits in BR6.3 apply: deleted messages without replies stay stored, late replies to threads older than 7 days are missed, and edits or deletions of replies wait until the thread is read again.

### Errors in every workflow

Slack's errors map to C4 codes (BR6.1): a refused token → `auth-expired`; 429 → `rate-limited` with Slack's wait; server errors → `unavailable`; the time limit → `timeout`; a vanished or unreadable channel → `not-supported` naming it. Messages carry codes, permissions and ids, never content. U12 calls only `slack.com` through `ctx.fetch`, writes nowhere and logs nothing (BR6.2).

## Cursor lifecycle

```mermaid
stateDiagram-v2
  [*] --> Full: null or stale cursor
  Full --> Full: page returned, hasMore true
  Full --> Incremental: every chosen channel read
  Incremental --> Incremental: each 2-minute check
  Incremental --> Full: channels changed, digest differs
  Incremental --> [*]: connection removed by U8
```

<!-- Text fallback: a cursor starts in Full, stays in Full while the first listing pages through the chosen channels, and becomes Incremental when every channel is read. It stays Incremental across checks, and goes back to Full whenever the chosen channels change. -->

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
  SlackManifest ||--|| SlackCredentials : declares
  SlackCredentials ||--o{ ScopeOption : offers
  ScopeOption }o--|| SlackCursor : "tracked by"
  SlackCursor ||--o| ChannelPosition : "stopped at"
  ThreadView }o--|| ScopeOption : "read from"
  SlackSubscription ||--o{ SlackEvent : "checks"
```

<!-- Text fallback: the manifest declares the credentials, which decide which channels are offered. Chosen channels are tracked by the cursor, which may hold where the current pass stopped. Each thread document is read from one chosen channel. The subscription holds the signing secret that checks Slack's events. -->

## Rules summary (derived from `rules.md`)

- **Connecting:** the organisation's own app; bot token and signing secret; six read permissions; plain refusal reasons (BR1.1 to BR1.4).
- **Choosing:** public, invited private and shared channels, marked; never direct messages; at most 50 (BR2.1 to BR2.3).
- **Listing:** 30 days first, then 7 days (or back to the last pass) on each check; system messages ignored; resumable pages; vanished channels fail the check; public channels joined automatically; one id per thread (BR3.1 to BR3.7).
- **Reading:** a message and its thread as one plain-text document; files named only (BR4.1 to BR4.4).
- **Events:** set up by hand; signed; each names its thread; checks stay every 2 minutes; two additive C4 changes (BR5.1 to BR5.7).
- **Calls:** C4 codes; `ctx.fetch` to Slack only, changing nothing there but joining chosen public channels; the limits without events (BR6.1 to BR6.3).

## Hand-offs and follow-ups

- **U19 (Settings):**
  - Setup help: creating the app from U12's manifest, installing it, copying the bot token and signing secret, inviting the app to private channels, and pasting the push address when instant events are on.
  - The BR2.3 warnings, the 2,000-option and 50-channel limits, and the BR6.3 limits when there is no public address.
  - Showing the push address for kinds with `pushSetup: manual` (BR5.7).
- **U16 (Slack questions):** U16 receives its own Slack events (C6). Whether one Slack app can serve both is U16's design choice; U12 does not depend on it.

## Contract changes (additive, made in U12's Code Generation)

- **Hand-set-up push (BR5.7 part 1):** the manifest gains optional `pushSetup` (`api` or `manual`; absent means `api`). For `manual`, U8 makes the push address visible to the Admin and keeps the 2-minute check (BR5.6).
- **Changes carried by a push (BR5.7 part 2):** `PushVerification` gains optional `changes` (at most 100). U8 keeps those in chosen scopes and saves them in a new per-connection store of pending push changes (`PendingPushChange` in `entities.md`: one per document, the latest winning, at most 1,000 per connection) in the transaction that requests the sync. The sync run that claims the connection takes them and applies them before `listChanges`. This needs a U8 migration. Google and Microsoft return none and behave as today.
- The contract documentation (`connectors/docs/connector-contract.md`, generated from `connectors/src/contract.ts`) and C4 in `inception/contract-design/contract-summary.md` gain both.

## Assumptions to confirm in Code Generation

These were checked against Slack's documentation on 2026-12-09 only as far as the questions file says; the rest must be confirmed before building:
- An app built for the company's own workspace keeps the higher history limits (about 50 calls a minute, up to 1,000 messages each). Checked.
- A bot reads a channel's history only once it is in it, and can join public channels with `channels:join`. Checked against a secondary source only.
- Slack reports the granted permissions with each answer in the `x-oauth-scopes` header, and `auth.test` needs no permission of its own. Checked (Slack's scopes reference); the header may list every permission the app was ever given, which only makes BR1.2 lenient, never wrong.
- `message_deleted` carries `deleted_ts` and `previous_message`, and `message_changed` carries `message` and `previous_message`. Checked (Slack's event reference and SDK types).
- A deleted first message with replies leaves the replies and a placeholder. Checked (Slack's modifying-messages guide). Which event Slack sends for it is not documented; BR5.4 upserts the thread in both cases, so either works.
- A first message in history carries its latest reply time, and editing a reply does not change its first message (BR6.3 assumes so). Not checked.
- A reply also sent to the channel appears in history with its thread's `thread_ts`. Not checked; BR3.7 maps it to the thread either way.
- `url_verification` is signed like other events. Not checked.
- Slack's allowances are per method per workspace, so thread reads, user lookups and joins do not use up the history allowance (BR2.2).
- Shared (Slack Connect) channels can be read and joined like other channels.

If any of these does not hold, Code Generation raises it before building, not after.
