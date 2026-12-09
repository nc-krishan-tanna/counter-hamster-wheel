## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-09
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | api/src/ingestion/repo.ts:723-755 (`savePushChanges`, `received_at: now`), api/src/ingestion/push-intake.ts:~146 (`savePushChanges(trx, ..., c.now())`), api/src/ingestion/sync-service.ts:~86-95 and ~283 (`start` / `finish`: `readPushChanges(..., now)`, `clearPushChanges(..., upTo)`) | A pushed change can be deleted without ever being applied. A row's `received_at` is the app clock read by the intake before it waits for the connection row lock. The run's cut-off `now` is read in `start` before its transaction. If the run's claim transaction takes the lock first and the intake's reading is the same millisecond or earlier (two api replicas with a few ms of skew is enough, or a delay between reading the time and asking for the lock), the sequence is: the run reads its rows; the intake then inserts a row stamped at or before the cut-off, which the run did not read; the intake's own queued sync is consumed by that run. When the run finishes without failure, `clearPushChanges` deletes every row stamped at or before the cut-off, including the unread one. The event is lost, and no later check reports it because the listing only reports threads changed since the last pass. The tests only use rows clearly before or after the cut-off, so they do not show this. | Clear only the rows that were actually sent. For example have `start` return the sent `(externalId, receivedAt)` pairs and delete exactly those, or stamp `received_at` with the database clock (`clock_timestamp()`) after the connection row lock is held. Add a test where a row stamped at or before the cut-off is inserted after the read and must survive the finish. | New |
| R-02 | Minor | connectors/src/slack/thread.ts:~50-70 (`readThread`) | The loop over reply pages has no cap on pages or total size. A very long thread, or a cursor that never ends, reads pages until the run's overall timeout. Text is cut afterwards, but every page is still fetched and held in memory. | Stop paging once the kept text is already over `MAX_TEXT_CHARS`, or cap the number of reply pages. | New |
| R-03 | Minor | api/src/alerts.ts:~79-85 (`pushLost`), api/src/ingestion/push-intake.ts (`limited`) | The `ingestion_push_changes_lost` alert counts rate-limited pushes for every known kind. For Google and Microsoft the push carries no payload and the sync polls anyway, so a 429 loses nothing and the alert can fire for no reason. Only Slack-type kinds lose an event. | Count rate-limited pushes only for kinds whose `pushSetup` is `manual` (or that return `changes`), or document the over-count in the runbook. | New |
| R-04 | Minor | api/src/ingestion/repo.ts:~735-748 (cap delete order) | Rows from one push share the same `received_at`, so when the cap is hit inside one push, "oldest" falls back to the lexical order of `external_id`. The wrong rows can be dropped. | Add an arrival-order column or sequence, or accept and state this in the code comment. | New |
| R-05 | Minor | worker/src/ingestion/sync-handler.ts:~190-195 (skip on fetch error) with sync-service.ts finish clear | A pushed change whose fetch fails with a transient error is counted as skipped but the row is still cleared, because the run did not fail. The next check does not report that thread again unless it changes. This matches how polled changes are treated today, but pushed rows are the only record of the change. | Keep rows for documents skipped with a transient code (`unavailable`, `timeout`, `rate-limited`), or note this as accepted. | New |
| R-06 | Minor | connectors/src/slack/history.ts:~120-135 (`reported`, `oldest` window) | Slack's `conversations.history` filters on the parent's ts, so a reply to a thread whose first message is older than the 7-day window is not found by a check. This follows BR3.2 as designed (the design's "Not checked" list), and only the push path covers it. | Record this as a known limit in the runbook; verify against live Slack before release. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false connectors/test/slack connectors/test/contract.u12.test.ts worker/test/ingestion/sync-push.u12.test.ts api/test/alerts.u12.test.ts` | 15 files, 133 tests passed | Run by me. Tests read as genuine: wrong secret, one-byte body change, timestamps at 300 and 301 seconds, missing or non-numeric timestamp, 13-digit timestamp and the challenge are all asserted. |
| `npx vitest run --coverage.enabled=false u12.test` | 20 files, 156 tests passed (db, api, worker, connectors) | Run by me with Docker available. Migration, isolation, cap, rate-limit, start/finish and alert cases pass. None covers the cut-off race above. |
| Code reading, signature | `signed()` checks the secret is non-empty, the timestamp is 1 to 12 digits and within 300 seconds, the signature shape is `v0=` plus 64 hex characters, then `timingSafeEqual` over `v0:<ts>:<body>` | Meets the signature requirements. `url_verification` is only reached after `signed()` passes, and `challenge` is limited to 1 to 200 printable characters. The route lower-cases header names (`routes.ts:17-21`). |
| Code reading, ids and outbound | `CHANNEL_ID` is `^[CG]...`, so `D` is refused; `TS` is strict; all values are form-encoded; `METHODS` lists exactly seven names and is re-checked in `slackCall`; ESLint blocks `fetch`, `XMLHttpRequest`, `WebSocket`, `node:http(s)`, `net`, `tls`, `undici` and `@slack/*` in `connectors/src/slack` | Meets the outbound rules. The token is only placed in the Authorization header; error messages carry Slack's error codes and a sanitised scope name only. No logging calls in `connectors/src/slack`. |
| Code reading, U8 changes | Migration 0020 has the organisation policy, `ce_api` grants, cascade foreign key and a primary key on (connection, external id). The cap uses a row lock and an oldest-dropped delete. The worker applies the push page first and leaves the cursor alone (`nextCursor: null`). The clear happens only when `!failure`. Rate limit 600 applies only for `pushSetup === 'manual'` | Matches the design apart from the race in the Major finding. |
| Secrets scan (`xoxb-`, 32-hex) over `connectors/src/slack`, docs and test helpers | No real tokens or secrets found | No secrets or organisation content committed. |
| Plan check | 41 of 41 plan steps are ticked and each maps to a path in `source-manifest.json` | All steps are delivered. |

**Judgement on the reported deviations**

- History read limit lowered to fit the 500-entry page check: acceptable; `read(room())` re-reads smaller and pagination is kept.
- Titles use the channel id: acceptable, since the seven allowed methods cannot read a channel name cheaply.
- Invalid `changes` dropped whole while the push is still accepted: acceptable, and logged as a code and a count only; the listing catches up.
- Push-loss alert counts all known kinds: slightly over-broad (Minor above).
- Soft-removed connections keep their pending rows until hard delete: acceptable. The rows hold ids only, the intake refuses writes for inactive connections, and the 1,000 cap bounds them.

### Summary

The Slack connector, the signature checks, the outbound limits and the U8 store are built to the design, and every test I ran passes. One Major issue (a change arriving between the run's read and its clear can be deleted unread) should be fixed or explicitly accepted. There are no Critical issues, so the verdict is READY with 1 Major and 5 Minor findings.

READY
