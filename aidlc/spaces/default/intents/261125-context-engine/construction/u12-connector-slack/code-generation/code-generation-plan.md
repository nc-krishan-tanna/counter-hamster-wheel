# Code Generation Plan — U12 Slack connector

## Summary

- Builds: the `slack` connector in `@ce/connectors` (credentials, Web API client over `ctx.fetch` with the method allow-list and `x-oauth-scopes` check, channel listing, history passes with auto-join, thread fetch with the markup converter, signed events), its ESLint guard and app manifest, and the BR5.7 U8 changes: `pushSetup` and `changes` in C4, the `push_pending_changes` store (migration `0020`), the 600-a-minute push limit for hand-set-up kinds, and the sync run applying pending changes
- Touches: `connectors/src/slack/` (new), `connectors/docs/slack-app-manifest.json` (new), `connectors/src/registry.ts`, `connectors/src/contract.ts`, `connectors/src/test-fixture/index.ts`, `connectors/docs/connector-contract.md`, `eslint.config.js`, `db/src/migrations/0020_push_changes.ts`, `db/src/migrate.ts`, `db/src/schema.ts`, `scripts/check-isolation.ts`, `api/src/access/rate-limits.ts`, `api/src/ingestion/` (`repo.ts`, `push-intake.ts`, `sync-service.ts`, `internal-routes.ts`, `wire.ts`), `api/src/metrics.ts`, `api/src/alerts.ts`, `worker/src/ingestion/` (`api-client.ts`, `sync-handler.ts`), contract C4 text
- Tests: about 110 TypeScript tests in `*.u12.test.ts` files (encoding and credentials, client, errors and permissions, scopes, history, markup and thread fetch, events, registry and guards, leak tests, migration and isolation, repository, push intake, sync run with pending changes, alerts), all against a fake Slack behind `ctx.fetch`; no test calls Slack
- Adds: 2 elements no requirement asks for by name: `pushChanges` and `pushChangesUpTo` on the sync-run start answer, and `pushChangesUpTo` on the finish body; see Assumptions

Stories: US1.3 "Connect Slack" (AC1.3.1 to AC1.3.3), U12's share of FR5.4, FR5.7, FR5.8 and FR12.4. Settings screens and setup help are U19. Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). There is no frontend layer: U12 is a library, and its U8 changes have a database, a repository and an API layer.

## Checked against current documentation (tech-stack Risks)

Checked on 2026-12-09 against Slack's developer docs (docs.slack.dev, api.slack.com):

- **History allowance and page size: confirmed for internal apps, with one condition.** Since 29 May 2025 (existing installs since 3 March 2026), `conversations.history` and `conversations.replies` for apps distributed outside the Slack Marketplace dropped to Tier 1 (about 1 call a minute, 15 messages a call). Internal, customer-built apps keep Tier 3 (50+ calls a minute, up to 1,000 messages; the method reference says 999). Each organisation creates its own app from U12's manifest and installs it in its own workspace, which makes it internal. So: history pages ask `limit=999`; the published manifest does not turn on public distribution; and U19's help says never to distribute the app, since that would drop it to Tier 1 and break BR2.2's budget. Recorded in `code-summary.md` for U19.
- **Granted permissions: confirmed.** Slack returns the token's granted scopes in the `x-oauth-scopes` response header of Web API calls; `auth.test` needs no scope, so it is the call that reads it (NFR design R-02).
- **Events: confirmed.** Delivery is limited to 30,000 events per workspace per app per 60 minutes (then an `app_rate_limited` event each minute); Slack expects a 2xx within 3 seconds; a failed delivery is retried up to 3 times (`x-slack-retry-num` 1 to 3); deliveries are disabled automatically when the success rate falls below 5%. The 600-a-minute push limit is above Slack's 500-a-minute average. U8's intake answers within 3 seconds (one rate-limit row, one HMAC, one short transaction); Step 36 measures it.
- **Left for the build, each with a fixture for both shapes:** whether `url_verification` carries a signature (the design refuses an unsigned one; if Slack does not sign it, the build stops and asks the person); whether a reply also sent to the channel carries `thread_ts`; whether deleting a first message with replies sends `message_deleted` or a `message_changed` to a `tombstone` subtype (BR5.4 handles both); `conversations.join` on a channel shared with another company.

## Review follow-ups carried into this plan

- NFR design review (Major): the worker has no database handle, so the sync run reaches the pending store through api's internal routes. `POST /internal/ingestion/connections/:id/sync-runs` answers `run` with `pushChanges` (the connection's pending rows received at or before the claim, oldest first, at most 1,000) and `pushChangesUpTo` (the claim time); the worker applies them as a first page through the existing `pageCheck`/`pageCommit` path; `finish` carries `pushChangesUpTo` back, and api deletes rows with `received_at` at or before it only when `failure` is null (Steps 30 to 35).
- NFR design review (Minor): the per-address push limit (600) equals the new per-token limit. Kept as designed: Slack sends from many addresses; a test checks a Slack connection's 600th event in a minute passes both limits (Step 33).
- NFR design review (Minor): the 1,000 cap gets a concurrency test: two intakes inserting at once leave at most 1,000 rows (Step 27).
- Infrastructure design review (Major): `push_pending_changes` is added to `ISOLATED_TABLES` in `scripts/check-isolation.ts` with an `isolation: table push_pending_changes` test (Steps 24, 25).
- Infrastructure design review (Major): `0020_push_changes` is registered in `db/src/migrate.ts` (Step 25).
- Infrastructure design review (Minor): `npm run format:check` runs in Step 41; the rollback claim is covered by CI's existing rollback rehearsal; `ingestion_push_changes_dropped_total` is new in `INGESTION_ALERT_METRICS` and the alert snapshot (Steps 36 to 38).

## Steps

### Setup

- [x] **Step 1. Structure.**
  - Create `connectors/src/slack/` with `index.ts`, `manifest.ts`, `credentials.ts`, `cursor.ts`, `client.ts`, `schemas.ts`, `errors.ts`, `scopes.ts`, `history.ts`, `thread.ts`, `markup.ts`, `events.ts` (security design, Module and boundary). Empty exports only.
  - In `eslint.config.js`, add the block for `connectors/src/slack/**` after U8's connector block: `no-restricted-globals` for `fetch`, `XMLHttpRequest`, `WebSocket`; `no-restricted-imports` with U8's `connectorForbidden` patterns plus `node:http`, `node:https`, `node:net`, `node:tls`, `node:dgram`, `http`, `https`, `net`, `tls`, `dgram`, `undici`, `@slack/*` (NFR5.29).
  - No new dependency (NFR12.18 to NFR12.20).
- [x] **Step 2. Test runner readiness.**
  - Add `connectors/test/slack/fake-slack.ts`: an in-memory fake answering through a `ctx.fetch` function at `https://slack.com/api/<method>` for `auth.test`, `conversations.list`, `conversations.history`, `conversations.replies`, `conversations.join`, `users.info`, `chat.getPermalink`. It checks the bearer header and form encoding, sets `x-oauth-scopes` from a scripted list, pages through `response_metadata.next_cursor`, records every request, scripts the errors in `unit-test-instructions.md`, and delays by a fake clock. Seeded with made-up workspaces, channels (public, private, shared, archived), people, bots, threads and files (NFR11.5).
  - Add `connectors/test/slack/helpers.ts` (a call context with the fake fetch, an `AbortSignal`, a fake clock, a signing secret from `randomBytes(16).toString('hex')`, and `signEvent(body, secret, ts)`).
  - Run `npx vitest run --coverage.enabled=false u12.test` and record that it runs (no U12 tests yet).

### Connector data shapes: cursor, credentials, answer schemas

- [x] **Step 3. Red.** `connectors/test/slack/encoding.u12.test.ts`, `credentials.u12.test.ts`:
  - SlackCursor round-trips through base64url JSON with `v: 1` (`scopesDigest`, `phase`, `since`, `passStartedAt`, `position {index, pageCursor}`); one that does not decode, has another version or is over 4,000 characters reads as null (NFR5.32, BR3.1); a Slack paging cursor over 500 characters gives `unavailable` (NFR12.21).
  - `scopesDigest` is the same for the same scopes in any order.
  - Credentials: `botToken` starting `xoxb-`, 1 to 300 characters; `signingSecret` 32 hexadecimal characters; each failure gives `auth-expired` with BR1.2's message, without the value.
  - Ids: a channel id matches `^[CG][A-Z0-9]{2,30}$` (`D` refused), a ts matches `^\d{10}\.\d{6}$`; `thread:<channel>:<ts>` parses, anything else does not (NFR5.31, R-03).
  - Answer schemas: `auth.test`, a `conversations.list` page, a history page, a replies page, a user and a permalink answer with extra fields parse to only what U12 reads; a missing required field fails.
  - Record the failing output.
- [x] **Step 4. Green.** `cursor.ts` (SlackCursor, ChannelPosition), `credentials.ts` (SlackCredentials), `schemas.ts` (answer shapes, id patterns).
- [x] **Step 5. Refactor** while green.

### Calls to Slack: client, errors, permissions

- [x] **Step 6. Red.** `client.u12.test.ts`, `errors.u12.test.ts`:
  - The client sends `POST https://slack.com/api/<method>` with `Authorization: Bearer <token>` and form-encoded values only; a method outside the seven-name allow-list is refused at run time; `next_cursor` goes back only as the `cursor` value (NFR5.29, BR6.2).
  - It returns the parsed body and the response headers; a read stops past its byte limit (4 MB history and replies, 1 MB otherwise).
  - Errors per BR6.1 and BR1.3: `invalid_auth`, `not_authed`, `token_revoked`, `token_expired`, `account_inactive` give `auth-expired` with the AC1.3.3 message; `missing_scope` names the `needed` permission; HTTP 429 or `ratelimited` gives `rate-limited` with `Retry-After`, else 60; 5xx and `fatal_error`, `internal_error`, `service_unavailable`, `request_timeout` give `unavailable`; an aborted signal gives `timeout`; a schema mismatch gives `unavailable` naming the method; any other code gives `unavailable` naming it. Messages hold no Slack body text (NFR6.9).
  - Record the failing output.
- [x] **Step 7. Green.** `client.ts`, `errors.ts`.
- [x] **Step 8. Refactor** while green.

### Business logic: connect and channel options

- [x] **Step 9. Red.** `connect.u12.test.ts`, `scopes.u12.test.ts`:
  - `testConnection` (AC1.3.1, AC1.3.3, BR1.2): with all six permissions in `x-oauth-scopes` it returns the team id as `externalAccountId` in at most 2 requests; each missing permission is named; no header names all six; an Enterprise Grid install (`is_enterprise_install` true) is refused with BR1.2's message (NFR14.6); a revoked token gives AC1.3.3's message.
  - `describeScopes` (AC1.3.2, BR2.1): requests `conversations.list` with `types=public_channel,private_channel` and `exclude_archived=true` only; labels `#name`, ` (private)`, ` (shared with other companies)`, cut at 200; sorted by label; at most 2,000; stops at 25 seconds on the fake clock and returns what it has (NFR4.14); a fixture workspace's direct messages never appear and are never requested (NFR6.10).
  - Record the failing output.
- [x] **Step 10. Green.** `scopes.ts`, `testConnection` and `describeScopes` in `index.ts`; `manifest.ts` (SlackManifest: kind `slack`, display name, contract 1, channel scope kind, `botToken` and `signingSecret` secret fields, `pushMode: 'webhook'`, `pushSetup: 'manual'`, frozen `REQUIRED_PERMISSIONS`; BR1.1, BR1.4).
- [x] **Step 11. Refactor** while green.

### Business logic: history passes

- [x] **Step 12. Red.** `history.u12.test.ts`:
  - Null or stale cursor (BR3.1): every chosen channel's last 30 days is read with `limit=999`; each message upserts its thread id once, with `scopeId channel:<id>`; then `phase` incremental and `since` = pass start.
  - Incremental (BR3.2): the window starts at the earlier of 7 days back and `since` minus 10 minutes (at most 30 days back); a message counts when its time, edit time or latest reply time is after the cutoff; a deleted first message with replies counts by its latest reply; unchosen channels are never read (AC1.3.2).
  - System subtypes are ignored; ordinary, `bot_message`, `thread_broadcast`, `file_share`, `me_message` count (BR3.3); a reply maps to its thread's id (BR3.7).
  - More than 50 chosen channels gives `not-supported` (BR2.2); a call stops at `pageSize` and 45 seconds with `hasMore` true and `position` set, and the next call resumes there (BR3.4, NFR4.14).
  - `not_in_channel` on a public channel joins once and reads again; a failed join gives `not-supported` naming the channel; a private channel the app is not in, `channel_not_found` and `is_archived` give BR3.5's messages (BR3.5, BR3.6).
  - With U8's intervals faked, a new message, a new reply and an edit are each reported on the next check (NFR1.4).
  - Record the failing output.
- [x] **Step 13. Green.** `history.ts`, `listChanges` in `index.ts`.
- [x] **Step 14. Refactor** while green.

### Business logic: reading one thread

- [x] **Step 15. Red.** `markup.u12.test.ts`, `thread.u12.test.ts`:
  - Markup (BR4.2): `<@U..>` to `@name`, `<#C..|name>` to `#name`, special mentions, `<url|label>` to `label (url)`, `<url>`, the three escapes decoded, emphasis kept, `[file: <name>]` per file; names looked up once per person per call (NFR12.20).
  - Thread (BR4.1, BR4.3): all reply pages, oldest first, `<author> (<time>):` blocks with ISO UTC times, system messages and the deleted placeholder left out; author from display name, real name or app name; title `#<channel>: ` plus 80 characters; permalink; latest message or edit time; kind `message`; over 5,000,000 characters cut at a message boundary.
  - `thread_not_found`, `channel_not_found` or nothing left gives `not-supported` 'the conversation no longer exists' (BR4.4); a `thread:D...` or malformed id is `not-supported` with no request; `not_in_channel` joins once (BR3.6).
  - No request downloads a file (NFR6.10).
  - Record the failing output.
- [x] **Step 16. Green.** `markup.ts`, `thread.ts`, `fetchDocument` in `index.ts` (NFR10.11: one thread refused alone).
- [x] **Step 17. Refactor** while green.

### Business logic: events and subscription

- [x] **Step 18. Red.** `events.u12.test.ts`:
  - `verifyPush` (NFR5.30, BR5.2): a correct signature is accepted; wrong signature, wrong secret, empty secret, a body changed by one byte, a timestamp 301 seconds old or ahead (fake timers), a missing or non-numeric timestamp, a 13-digit timestamp, a signature of the wrong shape or upper-case hex, a missing header are each `valid: false`; the body is not parsed before the signature passes.
  - `url_verification` (BR5.3): a signed 1 to 200 printable-character challenge echoes as 200 `text/plain` with no changes; empty, longer, non-printable or unsigned is invalid.
  - Message events (BR5.4): a new message, a reply and a `thread_broadcast` each give one upsert of the right thread; `message_changed` (including a tombstone) upserts; `message_deleted` of a reply upserts its thread, of a first message with replies upserts, otherwise deletes; a system subtype gives none; a `D` channel or malformed ts gives none; every change has `scopeId channel:<id>`; other event types answer valid with no changes; never more than 100 changes (NFR5.31).
  - `subscribe` checks the scopes, calls `auth.test` once and returns `slack:<teamId>`, null expiry and the signing secret; `renew` returns null expiry and `unsubscribe` returns, both with no request (BR5.1, BR5.5).
  - Record the failing output.
- [x] **Step 19. Green.** `events.ts`, the four push operations in `index.ts`.
- [x] **Step 20. Refactor** while green.

### Connector entry, registry and guards

- [x] **Step 21. Red.** `registry.u12.test.ts`, `guards.u12.test.ts`:
  - The registry lists `slack` once and U8's start-up contract check accepts it (`connectors/test/check.u8.test.ts` stays green) (BR1.1, NFR12.17).
  - `REQUIRED_PERMISSIONS` equals BR1.4 and equals the bot scopes in `connectors/docs/slack-app-manifest.json`, whose bot events are exactly `message.channels` and `message.groups` (NFR5.27).
  - Method recorder: across every operation's run, the set of Slack methods requested equals the allow-list, `conversations.join` is the only method that changes anything, and every origin is `https://slack.com` (NFR5.27, R-04; NFR5.29).
  - Every C4 operation passes with `globalThis.fetch` replaced by a stub that throws.
  - ESLint (Node API `lintText` with a path under `connectors/src/slack/`) rejects a planted global `fetch` and a `@slack/web-api` import.
  - Leak tests: a token and secret with a planted marker, and fixtures with a marker in channel names, message text, file names and user names; every error path throws messages without the marker; the token marker appears only in `Authorization` headers, the secret only in `subscribe`'s return (NFR5.28, NFR6.9).
  - Two connections with different tokens share nothing (NFR14.6).
  - Record the failing output.
- [x] **Step 22. Green.** Register the connector in `connectors/src/registry.ts`; write `connectors/docs/slack-app-manifest.json` (bot user, the six bot scopes, the two bot events, event subscriptions with a placeholder request URL, no public distribution); fix whatever the guards find.
- [x] **Step 23. Refactor** while green.

### Data model: migration 0020 (U8 change, BR5.7, NFR12.22)

- [x] **Step 24. Red.** `db/test/push-changes.u12.test.ts`, and an `isolation: table push_pending_changes` test:
  - After `0020`, `push_pending_changes` has `organisation_id uuid not null`, `connection_id uuid not null` referencing `connections` `ON DELETE CASCADE`, `external_id text not null` (at most 400, `entities.md`), `change_type text not null` checked `upsert` or `delete`, `scope_id text` (at most 400, nullable as in `entities.md`), `received_at timestamptz not null`; unique (`connection_id`, `external_id`); an index on (`connection_id`, `received_at`).
  - Row-level security with U8's organisation policy: a session for organisation A neither reads nor writes B's rows (NFR14.1, R-05); `ce_api` has the same grants as on `push_subscriptions`.
  - Removing a connection removes its rows.
  - Record the failing output.
- [x] **Step 25. Green.** `db/src/migrations/0020_push_changes.ts`; register `0020_push_changes` in `db/src/migrate.ts`; `PushPendingChangesTable` in `db/src/schema.ts`; add `push_pending_changes` to `ISOLATED_TABLES` in `scripts/check-isolation.ts`.
- [x] **Step 26. Refactor** while green; `db/test/ingestion-schema.u8.test.ts` stays green.

### Repository: pending push changes (U8 change)

- [x] **Step 27. Red.** `api/test/ingestion/push-changes-repo.u12.test.ts`:
  - `savePushChanges(trx, connectionId, changes, now)` upserts by external id (a later change replaces type, scope and `received_at`), then deletes the oldest past 1,000 and returns how many it dropped; two concurrent saves leave at most 1,000 rows.
  - `readPushChanges(trx, connectionId, upTo)` returns rows with `received_at` at or before `upTo`, oldest first.
  - `clearPushChanges(trx, connectionId, upTo)` deletes exactly those rows; a row replaced after `upTo` survives.
  - Record the failing output.
- [x] **Step 28. Green.** The three functions in `api/src/ingestion/repo.ts`, inside U8's organisation-scoped transactions.
- [x] **Step 29. Refactor** while green; `repo.u8.test.ts` stays green.

### API and worker: C4 changes, intake, sync run (U8 change, BR5.7)

- [x] **Step 30. Red.** `connectors/test/contract.u12.test.ts`, `api/test/ingestion/push-changes.u12.test.ts`, `worker/test/ingestion/sync-push.u12.test.ts`, using U8's fixtures and the `test-fixture` connector with scripted `changes`:
  - Contract: the manifest accepts optional `pushSetup` `api` or `manual`; `PushVerification.changes` accepts at most 100 C4 changes; U8's contract check validates both.
  - Intake: a valid push with changes stores those whose scope is chosen, in the transaction that requests the sync; a change for an unchosen channel is not stored; changes are stored even when a sync is already queued or running; the 1,001st drops the oldest and increments `ingestion_push_changes_dropped_total{kind}`; a push with no `changes` (Google, Microsoft) reads and writes no row (NFR5.31).
  - Limits: a `pushSetup: 'manual'` kind's token gets 600 a minute and a Google one 60; the 601st Slack event is 429 with `Retry-After` and counted as `rate-limited` (NFR5.6, R-01).
  - Start and finish: the start answer carries the pending rows received at or before the claim and that time; the worker applies them before `listChanges` (a delete marks the document deleted, an upsert is fetched and stored through U8's page path); `finish` with no failure clears exactly those rows; a failed run leaves them; a row replaced after the claim survives for the next run; a push during a running sync is applied by the next run.
  - Record the failing output.
- [x] **Step 31. Green.**
  - `connectors/src/contract.ts`: `pushSetup` on the manifest schema; `changes` on `PushVerification`; the contract check validates both.
  - `api/src/access/rate-limits.ts`: `connectorPushTokenManual` (60 seconds, 600).
  - `api/src/ingestion/push-intake.ts`: the per-token rule chosen by the kind's `pushSetup`; after a valid verdict, `savePushChanges` for chosen scopes in the existing transaction, and the dropped counter.
  - `api/src/ingestion/wire.ts`, `sync-service.ts`, `internal-routes.ts`: the start answer gains `pushChanges` and `pushChangesUpTo`; `finishBody` gains optional `pushChangesUpTo`, cleared on a finish without failure.
  - `api/src/metrics.ts`: `ingestion_push_changes_dropped_total` with label `kind`, added to `INGESTION_ALERT_METRICS`.
  - `worker/src/ingestion/api-client.ts` and `sync-handler.ts`: apply `pushChanges` as a first page before `listChanges`, leaving the cursor unchanged, and send `pushChangesUpTo` with `finish`.
  - `test-fixture` connector: scripted `changes` and `pushSetup`.
- [x] **Step 32. Refactor** while green; U8's, U10's and U11's push, sync and route tests stay green.

### Event loss and latency targets (R-01, R-06)

- [x] **Step 33. Red.** `api/test/ingestion/push-latency.u12.test.ts`:
  - A signed Slack-shaped event through `pushIntake` queues a sync; with the worker loop on a fake clock, the run that applies its change starts within 60 seconds of the event and applies the delete (NFR1.4).
  - Intake time for one event with 100 changes stays under 3 seconds against the test database (Slack's delivery window).
  - The 600th Slack event in a minute passes both the per-address and per-token limits.
  - Record the failing output.
- [x] **Step 34. Green.** Fix whatever the timings show, without changing a limit.
- [x] **Step 35. Refactor** while green.

### Alerts (NFR13.12)

- [x] **Step 36. Red.** `api/test/alerts.u12.test.ts`: the ingestion alert fires when `ingestion_push_changes_dropped_total` rises, as it already does for `ingestion_push_rejected_total`; the alert snapshot includes the new counter. Record the failing output.
- [x] **Step 37. Green.** `api/src/alerts.ts`: sum the new counter into the snapshot and the push-loss rule.
- [x] **Step 38. Refactor** while green; `alerts.u8.test.ts` stays green.

### Finish

- [x] **Step 39. Configuration and documentation.** No new environment variable, container or dependency. Regenerate `connectors/docs/connector-contract.md` with `npm run docs -w @ce/connectors`; add the two C4 changes (`pushSetup`; `PushVerification.changes`) to C4 in `inception/contract-design/contract-summary.md`. Setup facts for U19's help go in `code-summary.md`: create the app from `slack-app-manifest.json`, install it in one workspace, never distribute it (Tier 1 limits), copy the bot token and signing secret, invite the app to private channels, paste the push address into Event Subscriptions, re-enable delivery if Slack disables it, clear the address when removing the connection, and BR2.3's and BR6.3's warnings.
- [x] **Step 40. Confirm the build-time Slack facts** (above) against the fixtures built from Slack's docs; any that cannot be settled goes back to the person before Step 41.
- [x] **Step 41. Checks.** Run the unit-scoped commands in `unit-test-instructions.md`, `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run check:connector-docs` and `npm run check:isolation`; write `code-summary.md`, `source-manifest.json` and `traceability.json` (every BR, AC and NFR id of this Unit).

## Story and rule traceability

| Story / AC | Rules | Steps |
|---|---|---|
| AC1.3.1 connect with the organisation's own app; messages and threads appear | BR1.1, BR1.2, BR1.4, BR3.1 to BR3.7, BR4.1 to BR4.4 | 3 to 17, 21, 22 |
| AC1.3.2 only chosen channels are read | BR2.1 to BR2.3, BR3.2, BR5.4 | 9, 10, 12, 13, 18, 30, 31 |
| AC1.3.3 a revoked token is caught and named | BR1.2, BR1.3, BR6.1 | 6, 7, 9, 10 |
| FR5.4, FR5.8 instant events | BR5.1 to BR5.7 | 18, 19, 24 to 38 |
| NFR5, NFR6 safety | BR6.2, BR6.3 | 6, 7, 21, 22 |

## Assumptions

- **`pushChanges` and `pushChangesUpTo` on the sync-run start answer, and `pushChangesUpTo` on the finish body** (Step 31, `api/src/ingestion/wire.ts`). BR5.7 and the NFR design say the run reads the rows received before its claim and removes exactly those on success, but name no wire fields; the NFR design review found the worker can reach the store only through api's internal routes. Optional, so an older worker's finish still parses; without it no rows are cleared and they are applied again by the next run, which is harmless.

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
