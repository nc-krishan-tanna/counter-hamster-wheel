# Security Design — U12 Slack connector

How U12 meets `../nfr-requirements/security-requirements.md` and `../nfr-requirements/tech-stack-decisions.md` (NFR IDs below). Behaviour is in `../functional-design/functional-spec.md` and `../functional-design/rules.md` (BR IDs). The connector contract is C4 in `inception/contract-design/contract-summary.md`, as built in `connectors/src/contract.ts`. No questions were needed: the functional design answers (Q1 to Q5), U8's security design and U11's pattern settle every point below.

This design also settles the six findings of the NFR Requirements review (`../nfr-requirements/reviews/review-01.md`). Where it is stricter or more exact than the earlier wording, Code Generation follows this design:

| Finding | Settled in |
|---|---|
| R-01 (Major): dropped or rate-limited events are not recovered by a check | Event loss, below. The NFR5.31 threat answer is restated |
| R-02: where the granted permissions come from | Permissions, below: the `x-oauth-scopes` header of `auth.test` |
| R-03: `D` channel ids in NFR5.31 against NFR6.10 | Channel ids, below: `D` is removed from the pattern |
| R-04: the source substring test does not test the methods called | Permissions, below: a recorder test of the methods requested |
| R-05: isolation and content of the pending store | The U8 push changes, below |
| R-06: "about 1 minute" is not a target | Event loss, below: a stated target and a push-to-run test |

## Layers a call passes through

```
U8 worker (listChanges, fetchDocument, subscribe, renew, unsubscribe)   U8 api (testConnection, describeScopes, verifyPush)
        |  opens sealed credentials and the push secret for this call only (U8 NFR5.3, NFR5.4)
        v
+-----------------------------------------------------------------------------+
| connectors/src/slack  (C4 operations)                                       |
|  1. credentials.ts  zod: botToken xoxb- 1-300, signingSecret 32 hex (NFR5.32)|
|  2. cursor.ts       decode cursor; bad, old version, > 4,000 -> null         |
|  3. client.ts       https://slack.com/api/<fixed method>, bearer header,     |
|                     method allow-list, zod answers, C4 codes (NFR5.29)       |
|  4. scopes / history / thread / markup / events modules                     |
+-----------------------------------------------------------------------------+
        |  HTTPS via ctx.fetch (no redirects, no private addresses; C4)
        v
slack.com
```

<!-- Text fallback: U8 opens the sealed bot token, signing secret and push secret for one call and calls a C4 operation. Inside the Slack connector the credentials and any cursor are checked first; a bad cursor counts as none. Every call to Slack goes through one client that only builds https://slack.com/api/ URLs for a fixed list of methods, sends the token in the Authorization header, checks every answer against a schema, and turns every failure into a C4 error code with a fixed message. Events are checked by signature in the events module before anything in them is read. -->

## Module and boundary (NFR12.17)

- U12 is the folder `connectors/src/slack/` in `@ce/connectors`. `index.ts` exports only the connector object; `connectors/src/registry.ts` lists it once (BR1.1). Files: `index.ts`, `manifest.ts`, `credentials.ts`, `cursor.ts`, `client.ts`, `schemas.ts`, `errors.ts`, `scopes.ts`, `history.ts`, `thread.ts`, `markup.ts`, `events.ts`. The Slack app manifest Admins create their app from is `connectors/docs/slack-app-manifest.json`.
- U12 keeps no state between calls (NFR14.6). It has no routes, tables, jobs or logs; U8 owns storage, sealing, the push route, logging and organisation isolation, and U12 relies on them unchanged (U8 NFR5.3, NFR5.4, NFR5.6, NFR5.9, NFR6.1, NFR14.1), apart from the additive changes in "The U8 push changes".

## Credentials (NFR5.28, NFR5.32)

| Item | Design |
|---|---|
| Shape check | `credentials.ts` parses with zod: `botToken` starts `xoxb-` and is 1 to 300 characters, `signingSecret` is `^[0-9a-f]{32}$` (case-insensitive). A failure throws `ConnectorError('auth-expired', ...)` with BR1.2's fixed message, never the value |
| In memory | Both are passed as arguments from the operation into `client.ts` (token) or `events.ts` (secret) for one call. Neither is assigned to a module variable, a returned object (other than `subscribe`'s `secret`, BR5.1) or an error |
| On the wire | The token is sent only as `Authorization: Bearer <token>` on requests built by `client.ts`; it is never a form or query value |
| Messages | `errors.ts` holds every message as a fixed string, or a template that takes only Slack error codes, permission names and channel ids. Slack error answers are read only for `error` and `needed`, then dropped |
| Test | A token and secret carrying a planted marker, run through every operation's success and failure paths: the marker appears in no thrown error, return value (except `subscribe`'s `secret`) or `ctx.fetch` request except the `Authorization` header |

## Permissions (NFR5.27, settling R-02 and R-04)

- `REQUIRED_PERMISSIONS` in `manifest.ts` is the frozen BR1.4 list (`channels:read`, `groups:read`, `channels:history`, `groups:history`, `users:read`, `channels:join`) and the only place a permission is named. `connectors/docs/slack-app-manifest.json` lists exactly these bot scopes and the bot events `message.channels` and `message.groups`. A test checks the constant equals BR1.4 and equals the manifest file's lists.
- **Where the granted permissions come from (R-02).** Slack reports a token's granted scopes in the `x-oauth-scopes` response header (comma-separated) of Web API calls, including `auth.test`. `client.ts` returns the response headers alongside the parsed body, and `testConnection` splits `x-oauth-scopes` and compares it with `REQUIRED_PERMISSIONS`. A missing header counts as no permissions granted, so the test fails naming all six rather than passing. Code Generation's plan confirms the header against Slack's current documentation; if it cannot be confirmed, the plan goes back to the person before building. Tests: a fixture with one scope missing fails naming it; a fixture without the header fails naming all six.
- **Methods called (R-04).** `client.ts` takes a method name typed as the union `'auth.test' | 'conversations.list' | 'conversations.history' | 'conversations.replies' | 'conversations.join' | 'users.info' | 'chat.getPermalink'` (NFR12.18), and refuses any other at run time. A recorder on the fake `ctx.fetch` collects every requested URL across all operations' suites; a final test asserts the set of method names requested equals that allow-list, and that `conversations.join` is the only one that changes anything at Slack. This replaces the source substring test in NFR5.27.

## Outbound calls (NFR5.29)

- `client.ts` is the only file that calls `ctx.fetch`. It builds `new URL('https://slack.com/api/' + method)` from the fixed method, sends `POST` with `application/x-www-form-urlencoded` built by `URLSearchParams`, so channel ids, cursors and `ts` values are only ever encoded form values. Slack's `next_cursor` goes back only as the `cursor` form value (BR6.2).
- Each answer is read with a byte limit (4 MB for `conversations.history` and `conversations.replies`, 1 MB otherwise) and checked against its zod schema in `schemas.ts`; a mismatch becomes `unavailable` with the method name only.
- ESLint: a block for `connectors/src/slack/**`, added after U8's connector block so it repeats U8's `connectorForbidden` patterns, as U10 and U11 do:

```js
// connectors/src/slack/**: ctx.fetch only (NFR5.29)
'no-restricted-globals': ['error', 'fetch', 'XMLHttpRequest', 'WebSocket'],
'no-restricted-imports': ['error', {
  patterns: [...connectorForbidden.patterns,
    { group: ['node:http', 'node:https', 'node:net', 'node:tls', 'node:dgram',
              'http', 'https', 'net', 'tls', 'dgram', 'undici', '@slack/*'],
      message: 'Slack calls go through ctx.fetch only (C4, NFR5.29).' }],
}],
```

- Tests: the lint rule rejects a planted global `fetch` (lint fixture test); every operation's suite runs with `globalThis.fetch` replaced by a stub that throws; the recorder checks every request's origin is `https://slack.com`.

## Events (NFR5.30, NFR5.31)

`verifyPush({ headers, body, secret })` in `events.ts`, in this order, stopping at the first failure with `{ valid: false }`:

1. `secret` is empty.
2. `x-slack-request-timestamp` is missing, not `^\d{1,12}$`, or more than 300 seconds from `Date.now()` (C4's `verifyPush` gets no call context; tests use Vitest's fake timers).
3. `x-slack-signature` is missing or not `^v0=[0-9a-f]{64}$`.
4. `expected = 'v0=' + createHmac('sha256', secret).update('v0:' + ts + ':').update(body).digest('hex')`; the two byte buffers differ in length, or `timingSafeEqual` is false. The raw body bytes are hashed exactly as U8 passes them, before any decoding.
5. Only now is the body decoded as UTF-8 and parsed as JSON with zod.

Then:
- `type: 'url_verification'`: a `challenge` of 1 to 200 characters, all printable (0x20 to 0x7E), answers `{ valid: true, challengeResponse: { status: 200, contentType: 'text/plain', body: challenge }, changes: [] }`; anything else is `{ valid: false }`.
- `type: 'event_callback'` with a `message` event: BR5.4 gives at most one change. Other event types answer `{ valid: true, changes: [] }`.
- At most 100 changes are ever returned (one per event; the bound guards a future batch form).

**Channel ids (R-03).** A channel id is valid only when it matches `^[CG][A-Z0-9]{2,30}$`; `D` (direct message) ids are invalid everywhere: in an event change, in a `thread:` id for `fetchDocument`, and in a scope id. A `ts` matches `^\d{10}\.\d{6}$`. An event whose channel or `ts` fails gives no change. `externalId` is `thread:<channel>:<ts>` and `scopeId` is `channel:<channel>`. Tests: a `D` channel in an event gives no change; a `thread:D...` id is `not-supported` with no call.

Slack's `subscribe` (BR5.1) returns the secret at once, so U8 stores the subscription as active (U8's `record('subscribed')`) before the Admin pastes the address; Slack's later `url_verification` arrives on an active token and is checked with the real secret. U11's pending-token branch is never used by Slack.

Tests: as NFR5.30 lists, plus a signature in upper-case hex, a 13-digit timestamp, and a non-printable challenge.

## Event loss (settling R-01 and R-06)

The NFR5.31 threat answer "the next 2-minute check reads again" is withdrawn. A check does not see a deleted message without replies, a reply to a thread older than 7 days, or an edit or deletion of a reply (BR6.3). An event that is lost loses exactly those. Two places can lose one, and each is designed for:

**1. U8's per-token push limit.** As built, every push is limited to 60 a minute per push token (`connectorPushToken`, `api/src/access/rate-limits.ts`). Slack sends one event per message, so a busy workspace exceeds it. Design:
- A new rule `connectorPushTokenManual: { windowSeconds: 60, max: 600 }` applies instead to connections whose kind's manifest has `pushSetup: 'manual'`. The intake already knows the kind before it applies the per-token limit, so this is a choice of rule, not a new step. Google and Microsoft keep 60.
- 600 a minute is above Slack's own Events API delivery limit for one app in one workspace (30,000 an hour, 500 a minute on average; Code Generation's plan confirms it). The per-address limit (600 a minute) is unchanged; Slack sends from many addresses, and a self-hosted install serves few workspaces.
- A rate-limited event is answered `429` with `Retry-After`, as today. Slack retries a failed event three times, over about 5 minutes, so a short burst is recovered. Slack disables an app's event subscriptions when most deliveries fail over an hour, and tells the app's owner by email; U8's 2-minute checks go on (BR5.6), and U19's help says to re-enable them in the app's Event Subscriptions page.
- Lost after Slack's last retry: counted by the existing `pushRejected{kind, reason: 'rate-limited'}` counter.

**2. The pending store cap.** U8 keeps at most 1,000 pending changes per connection between syncs. Each accepted event queues a sync at once, so the store holds only what arrives while one run is going; at 600 events a minute that is above the cap only when a run takes longer than about 100 seconds. Beyond the cap the oldest row is dropped and counted by a new counter `ingestion_push_changes_dropped_total{kind}`.

**Shown to whom.** Both counters are operator metrics, with an alert when either rises for a `pushSetup: 'manual'` kind (Observability is U8's, NFR13.12). Losses are accepted for the Admin: Settings already states BR6.3's three limits for Slack without events, and U19's help adds that they also apply to an event Slack could not deliver. No per-connection loss field is added.

**Target (R-06, restating NFR1.4).** An accepted event requests a sync in the same transaction (as today), with the job runnable at once; U8's existing `pushToJob` histogram measures intake to queued job. Target: with the worker idle, the sync run that applies an accepted event's change starts within 60 seconds of the event, and the change is applied in that run. Test (U8 suites, fake clock): a signed Slack event goes through `pushIntake`; the queued job is claimed by the worker loop within its poll interval and applies the delete; the run starts within 60 fake seconds.

## The U8 push changes (BR5.7, NFR12.22, settling R-05)

Additive changes to C4 and U8, made and tested in U12's Code Generation:

1. **C4.** The manifest gains optional `pushSetup: 'api' | 'manual'` (absent is `api`). `PushVerification` gains optional `changes: Change[]` (at most 100, each a C4 `Change`). U8's contract check validates both; U10 and U11 are unchanged.
2. **Migration `db/src/migrations/0020_push_changes.ts`.** A table `push_pending_changes`:

   | Column | Type | Notes |
   |---|---|---|
   | `organisation_id` | uuid not null | the organisation column and row-level policy every U8 table has (`policy.ts`), so `withOrganisation` scopes it |
   | `connection_id` | uuid not null | references the connection, `ON DELETE CASCADE`, so removing a connection removes its pending rows |
   | `external_id` | text not null | at most 300 characters |
   | `change_type` | text not null | `upsert` or `delete` |
   | `scope_id` | text not null | at most 300 characters |
   | `received_at` | timestamptz not null | arrival time, for order and the claim cut-off |

   Unique key on (`connection_id`, `external_id`): a later change for the same document replaces the earlier one and its `received_at`. A row holds ids only, never content. Grants as for U8's other ingestion tables.
3. **Intake** (`api/src/ingestion/push-intake.ts`): after a valid verdict, in the same transaction that sets `last_push_at` and calls `queueSyncIn`, the changes whose `scopeId` is one of the connection's chosen scopes are upserted. Then, if the connection holds more than 1,000 rows, the oldest by `received_at` are deleted and counted. A verdict without `changes` skips this, so Google and Microsoft take today's path with no read of the store.
4. **Sync run** (`worker/src/ingestion/sync-handler.ts`): reads the connection's rows with `received_at` at or before the run's claim time, applies them in `received_at` order before calling `listChanges` (a delete marks the document deleted; an upsert is fetched through U8's existing per-document path), and deletes exactly those rows (by key and `received_at`) only when the run finishes without a failure. A row replaced after the claim has a later `received_at` and is kept for the next run.

Tests (U8 suites): a change for an unchosen channel is not stored; the 1,001st change drops the oldest and counts it; a push during a running sync is stored and applied by the next run; a failed run leaves its rows; a row replaced after the claim survives the run; removing a connection removes its rows; a session for organisation A neither reads nor writes organisation B's rows; Google's and Microsoft's pushes store nothing; a Slack connection uses the 600 limit and a Google one the 60 limit.

## Content stays inside results (NFR6.9, NFR6.10)

- Channel names, message text, file names and people's names travel only in `FetchedDocument` and `ScopeOption.label`. Error messages carry Slack error codes, permission names and channel ids only; U8's allow-list check then applies.
- `markup.ts` turns Slack's markup into plain text by BR4.2's fixed patterns only; the output is untrusted text for U9. Files add `[file: <name>]` lines; no file URL is ever requested (the recorder test checks no request leaves `slack.com/api/`).
- `scopes.ts` calls `conversations.list` with `types=public_channel,private_channel` and `exclude_archived=true` only; `im` and `mpim` are never requested.
- Test: every error path, on fixtures with a planted marker in channel names, message text, file names and user names, throws messages without the marker.

## Limits (NFR4.14)

- Enforced in `history.ts` (`pageSize`, 45 seconds, 1,000 a history page, 50 channels), `scopes.ts` (25 seconds, 2,000 channels), `thread.ts` (5,000,000 characters, cut at a message boundary) and `cursor.ts` (Slack paging cursor at most 500 characters, the encoded cursor at most 4,000), each with a fake-clock or large-fixture test.
- Failures map to C4 codes in `errors.ts` (BR6.1, NFR10.11): BR1.3 codes give `auth-expired`; HTTP 429 or `ratelimited` gives `rate-limited` with `Retry-After` seconds (else 60); HTTP 5xx and Slack's server-side codes give `unavailable`; the call signal gives `timeout`; BR3.5 codes give `not-supported` naming the channel; any other code gives `unavailable` naming it.

## Sources

- `../nfr-requirements/security-requirements.md` NFR5.27 to NFR5.32, NFR6.9, NFR6.10, NFR14.6; `../nfr-requirements/tech-stack-decisions.md` NFR1.4, NFR4.14, NFR10.11, NFR11.5, NFR12.17 to NFR12.22, NFR13.12; `../nfr-requirements/reviews/review-01.md` R-01 to R-06.
- `../functional-design/rules.md` BR1 to BR6; `../functional-design/functional-spec.md`.
- `../../u11-connector-microsoft/nfr-design/security-design.md` (pattern); `../../u8-ingestion-framework/nfr-design/security-design.md`.
- Code as built: `connectors/src/contract.ts`, `api/src/access/rate-limits.ts`, `api/src/ingestion/push-intake.ts`, `worker/src/ingestion/sync-handler.ts`, `db/src/migrations/0019_push_pending.ts`, `eslint.config.js`.
- Slack facts from the team's own knowledge, to be confirmed in Code Generation's plan with the tech-stack risks: the `x-oauth-scopes` header, the Events API delivery limit and retry schedule, and the disabling of failing event subscriptions.
