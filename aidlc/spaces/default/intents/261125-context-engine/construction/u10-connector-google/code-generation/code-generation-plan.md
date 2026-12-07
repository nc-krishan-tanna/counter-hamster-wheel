# Code Generation Plan — U10 Google Workspace connector

## Summary

- Builds: the `google-workspace` connector in `@ce/connectors` (credentials, token signing with `jose`, subject checks, scope listing, Drive feeds and full listing, Meet transcripts, document fetch, Drive push), its ESLint guard, and the small U8 change that subscribes afresh when `renew` answers `not-supported` (BR5.7)
- Touches: `connectors/src/google/` (new), `connectors/src/registry.ts`, `connectors/src/contract.ts` (doc text only), `connectors/docs/connector-contract.md`, `connectors/package.json`, `package-lock.json`, `eslint.config.js`, `vitest.config.ts`, `api/src/ingestion/push-service.ts`, the ingestion wire types, `worker/src/ingestion/push-setup-handler.ts`, contract C4 text
- Tests: about 95 TypeScript tests in `*.u10.test.ts` files (encoding, credentials, tokens, client and errors, subjects, scopes, listing, Meet, fetch, push, registry, lint guard, leak tests, BR5.7 in U8), all against a fake Google behind `ctx.fetch`; no test calls Google

Stories: US1.1 "Connect Google Workspace" (AC1.1.1 to AC1.1.3), U10's share of FR5.2, FR5.7, FR5.8 and FR12.4. Settings screens and setup help are U19. Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). There is no database or frontend layer: U10 is a library.

## Checked against current documentation (tech-stack Risks)

Checked on 2026-12-07 against Google's and `jose`'s own pages:

- **Drive channel lifetime: confirmed.** `changes` channels last at most 604,800 seconds (one week), default one hour; there is no renewal, only a new `watch` with a new channel id; `channels.stop` needs the channel `id` and `resourceId`. The first message has `X-Goog-Resource-State: sync` and can arrive before the `watch` answer. `X-Goog-Channel-Token` is sent when a token was set. BR5.1 to BR5.4 stand as designed; `subscribe` asks for one week and uses the expiry Google returns.
- **`jose`: confirmed.** Latest is 6.3.0 (GitHub releases, 5 December), no dependencies, ESM, Node supported; `importPKCS8` and `SignJWT` with `setProtectedHeader`, `setIssuedAt`, `setIssuer`, `setSubject`, `setAudience`, `setExpirationTime`, `sign` are the current API. Pinned as `"jose": "6.3.0"`.
- **Service-account token flow: confirmed.** JWT with `iss`, `sub`, `scope`, `aud` `https://oauth2.googleapis.com/token`, `iat`, `exp` at most one hour; `RS256`, optional `kid`; form POST with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`.
- **Meet REST API: partly confirmed.** `conferenceRecords.list` accepts `meetings.space.readonly` and filters on `end_time`; transcripts have `state` `FILE_GENERATED` and a `docsDestination`; Meet saves transcripts to the organiser's Drive and keeps transcript entries 30 days. **Not settled by Google's pages:** whether Meet accepts a domain-wide-delegated token, and whether `conferenceRecords.list` as a person returns only that person's meetings. The plan builds BR3.6 as designed. If the first real connection shows Meet refusing delegation, the fallback in the tech-stack Risks (find transcript Docs through Drive search in each organiser's Drive) is a follow-up change, and the person is told; the Drive part of U10 is unaffected.

## Review follow-ups carried into this plan

- NFR design review (Minor): `traceability.json` of NFR design lacks NFR4.12 and NFR10.9 rows; covered here by Steps 12 and 16 and the code-generation traceability.
- Infrastructure design review (Minor): `jose` under `dependencies`; an 80% line threshold for `connectors/src/**` in `vitest.config.ts` (Step 2); `check:connector-docs` regenerated because of the BR5.7 contract text (Step 25).

## Steps

### Setup

- [x] **Step 1. Structure.**
  - Create `connectors/src/google/` with `index.ts`, `manifest.ts`, `credentials.ts`, `cursor.ts`, `subjects.ts`, `token.ts`, `client.ts`, `schemas.ts`, `errors.ts`, `scopes.ts`, `listing.ts`, `meet.ts`, `fetch-document.ts`, `push.ts` (security design, Module and boundary). Empty exports only.
  - Add `"jose": "6.3.0"` to `dependencies` in `connectors/package.json` and run `npm install` to update `package-lock.json` (NFR12.9).
  - In `eslint.config.js`, add the block for `connectors/src/google/**` after U8's connector block: `no-restricted-globals` for `fetch`, `XMLHttpRequest`, `WebSocket`; `no-restricted-imports` with U8's `connectorForbidden` patterns, `node:http`, `node:https`, `node:net`, `node:tls`, `node:dgram`, `http`, `https`, `net`, `tls`, `dgram`, `undici`, `jose/*`, and `jose` limited to `SignJWT` and `importPKCS8` (NFR5.15).
- [x] **Step 2. Test runner readiness.**
  - Add `connectors/test/google/fake-google.ts`: an in-memory fake Google answering through a `ctx.fetch` function, with routes for the token endpoint, Drive (`files`, `files/{id}`, `files/{id}/export`, `files/{id}?alt=media`, `changes`, `changes/startPageToken`, `changes/watch`, `channels/stop`, `drives`, `permissions`), Sheets (`spreadsheets/{id}`, `values:batchGet`), Meet (`conferenceRecords`, `transcripts`), Directory (`customers/my_customer`, `users`, `users/{key}`, `groups`, `groups/{key}/members`). It records every request, can answer 401/403/404/429/500, delay by a fake clock, and is seeded with made-up domains (`example-one.test`), people, files and text. The test key is generated at test start with `generateKeyPairSync('rsa', { modulusLength: 2048 })`; nothing secret is committed (NFR11.2).
  - Add `connectors/test/google/helpers.ts` (a call context with the fake fetch, an `AbortSignal`, a fake clock).
  - In `vitest.config.ts`, add an 80% line threshold for `connectors/src/**` beside the existing `api`, `worker` and `web` thresholds (Testing Contract floor, infrastructure design).
  - Run `npx vitest run --coverage.enabled=false u10.test` and record that it runs (no U10 tests yet).

### Data shapes: cursor, subscription id, credentials, answer schemas

- [x] **Step 3. Red.** `connectors/test/google/encoding.u10.test.ts` and `credentials.u10.test.ts`:
  - GoogleCursor round-trips through base64url JSON with `version: 1` (`entities.md` GoogleCursor: `phase`, `scopesDigest`, `feedTokens`, `fullListing {feedIndex, pageToken}`, `meetSince`, `meetPosition`, `meetSeen`); a cursor that does not decode, has another version or is over 4,000 characters reads as null (NFR5.17, BR3.1); an encoded cursor near the limit is fitted by dropping `meetSeen` oldest first (BR3.4).
  - GoogleSubscription (`baseId`, `channels[{feed, resourceId, actAs}]`, `expiresAt`) round-trips; a bad one reads as null; `fitsSubscriptionId` is false past 400 characters (BR5.6).
  - `scopesDigest` is the same for the same scopes in any order and differs when one changes.
  - Credentials: a valid key and email parse; a key that is not JSON, lacks one of `type`, `client_email`, `private_key`, `private_key_id`, is over 10,000 characters, or an email that is invalid or over 254 characters gives `auth-expired` with BR1.3's message and without the value (NFR5.13, NFR5.17).
  - Answer schemas: a Drive file, a change page, a transcript and a Directory user with extra fields parse to only the fields U10 reads; a missing required field fails (NFR5.17).
  - Record the failing output.
- [x] **Step 4. Green.** `cursor.ts` (GoogleCursor, GoogleSubscription, BR3.1, BR3.4, BR5.6, NFR12.10), `credentials.ts` (GoogleCredentials, BR1.2, BR1.3), `schemas.ts` (DriveFileView, MeetTranscriptView and the answer shapes U10 reads).
- [x] **Step 5. Refactor** while green.

### Calls to Google: client, errors, tokens

- [x] **Step 6. Red.** `client.u10.test.ts`, `errors.u10.test.ts`, `token.u10.test.ts`:
  - The client builds URLs only from the five fixed origins with encoded path parts; a recorder checks every request's origin; a path part with `/` or `?` stays encoded (NFR5.15).
  - Errors map per BR6.1: 401 and `invalid_grant` give `auth-expired` with the BR1.3 message for the case (`unauthorized_client`/`access_denied`, subject, key, customer 403); 429 and 403 `rateLimitExceeded` give `rate-limited` with `Retry-After` or 60; 500 to 599 and a network error give `unavailable`; an aborted signal gives `timeout`; an answer failing its schema gives `unavailable`. Messages hold no Google error body (NFR6.4).
  - A media read stops past 25 MB without reading further; other answers stop past 1 MB.
  - Token: the signed assertion has `iss`, `sub`, the BR1.4 scope list, `aud`, a one-hour `exp`, header `alg` RS256 and `kid`, and verifies with the test public key; the form body is the jwt-bearer grant (NFR5.12).
  - Cache: a second call for the same key, subject and scopes reuses the token; an entry within 5 minutes of expiry is not reused; a different key with the same `private_key_id` gets no cached token; the cache never passes 1,000 entries; `useCache: false` always asks Google and never writes the cache (NFR5.14, BR6.3).
  - Record the failing output.
- [x] **Step 7. Green.** `client.ts`, `errors.ts`, `token.ts` (GoogleAccessToken, BR6.1 to BR6.3).
- [x] **Step 8. Refactor** while green.

### Business logic: connect, subjects and scope options

- [x] **Step 9. Red.** `connect.u10.test.ts`, `subjects.u10.test.ts`, `scopes.u10.test.ts`:
  - `testConnection` (AC1.1.1, AC1.1.3, BR1.2): with a good key it returns the customer id as `externalAccountId` and always asks for a fresh token; refused delegation, unknown admin email, deleted key and a non-super-admin each give `auth-expired` with their BR1.3 message (NFR14.2).
  - Subjects (BR2.6, NFR5.18): a folder is read as its owner; folders with one owner share a feed; a shared drive is read as its first organiser, else first member, in the Workspace; an owner or member outside the Workspace (Directory 404) is skipped and no token is minted for them; a request for a subject outside the call's set throws; more than 40 feeds gives `not-supported` (BR3.4).
  - `describeScopes` (AC1.1.2, BR2.1, BR2.2): shared drives first as `drive:<id>`, then folders the Admin email sees with owners in the Workspace as `folder:<id>` labelled by path built from listed parents; groups then people as `group:<email>`, `person:<email>`; each kind cut at 2,000; it stops at 25 seconds on the fake clock and returns what it has (NFR4.12).
  - Record the failing output.
- [x] **Step 10. Green.** `subjects.ts`, `scopes.ts` (ScopeOption, Feed), `testConnection` and `describeScopes` in `index.ts`; `manifest.ts` (GoogleManifest: kind `google-workspace`, webhook push, folder and meeting scope kinds, `serviceAccountKey` secret and `adminEmail` fields, `READ_ONLY_SCOPES`, BR1.1, BR1.4).
- [x] **Step 11. Refactor** while green.

### Business logic: listing changes and Meet transcripts

- [x] **Step 12. Red.** `listing.u10.test.ts`, `meet.u10.test.ts`:
  - Null cursor: start-page tokens are recorded for each feed, then each feed is listed page by page; only files under a chosen scope up to 50 levels are reported (BR2.3); folders and shortcuts are skipped; a file under two scopes is reported once with the first scope (BR2.4); phase moves to incremental when done (BR3.1).
  - A cursor for other scopes restarts a full listing (BR3.1).
  - Incremental: changes per feed from its token; a removed or trashed file is a delete; a file moved out of scope is not reported (BR3.2, BR3.3).
  - Each call stops at `pageSize` and at 45 seconds on the fake clock with `hasMore` true and the cursor at the next unread position, under 4,000 characters (BR3.4, NFR4.12).
  - A chosen folder, drive, person or group answering 404 or 403 gives `not-supported` naming its scope id and reports no deletes (BR3.5).
  - Meet: organisers are chosen people plus members of chosen groups, nested included, deduplicated; for each, conference records ending since `meetSince` minus 24 hours are read and transcripts in `FILE_GENERATED` are reported once as `meet:<organiser>:<documentId>`; a transcript not yet generated is reported on a later call; a suspended organiser is skipped; a long organiser list pages through `meetPosition` with no one dropped; `meetSince` moves to the pass start when done (BR3.6, BR3.7, NFR1.2 test).
  - Record the failing output.
- [x] **Step 13. Green.** `listing.ts`, `meet.ts`, `listChanges` in `index.ts`.
- [x] **Step 14. Refactor** while green.

### Business logic: reading one document

- [x] **Step 15. Red.** `fetch.u10.test.ts`:
  - A Doc and a Slides deck are read as `text/plain` export, kind `document`, no raw (BR4.1); an export too large gives `not-supported`.
  - A Sheet with three tabs gives `## <tab>` sections with tab-joined cells (BR4.2); one past 5,000,000 characters gives `not-supported` without building the rest.
  - A text and a Markdown file return text (invalid UTF-8 replaced) and raw bytes with the media type; one over 25 MB gives `not-supported` without downloading; a 26 MB stream stops at the limit (BR4.3, NFR4.12).
  - A PDF and a DOCX give `not-supported` naming the type (BR4.4).
  - A `meet:` id is read as its organiser as a transcript with the Doc's name, link, organiser and modified time; a deleted Doc gives `not-supported` (BR4.5).
  - Title, link and author are cut at 500, 2,000 and 200 characters; a trashed or missing file gives `not-supported` (BR4.6).
  - Record the failing output.
- [x] **Step 16. Green.** `fetch-document.ts`, `fetchDocument` in `index.ts` (NFR10.9: one document refused alone).
- [x] **Step 17. Refactor** while green.

### Business logic: push

- [x] **Step 18. Red.** `push.u10.test.ts`:
  - `subscribe` opens one channel per folder and drive feed as its person with ids `<baseId>-<n>`, the secret as token, a one-week expiry, and returns the earliest expiry and a 43-character random secret; no feeds gives `not-supported`; a subscription id over 400 characters gives `not-supported` before any channel opens; one failed watch stops the opened channels and throws its code (BR5.1, BR5.5, BR5.6, NFR5.16).
  - `renew` always gives `not-supported` (BR5.2).
  - `unsubscribe` stops every channel with its `resourceId`; a 404 counts as stopped; a bad subscription id returns with nothing stopped (BR5.3, NFR5.17).
  - `verifyPush`: the right token is valid, including on `sync`; a missing, wrong-length or wrong token is invalid; header names in any case work (BR5.4, NFR5.16).
  - Record the failing output.
- [x] **Step 19. Green.** `push.ts`, the four push operations in `index.ts`.
- [x] **Step 20. Refactor** while green.

### Connector entry, registry and guards

- [x] **Step 21. Red.** `registry.u10.test.ts`, `guards.u10.test.ts`:
  - The registry lists `google-workspace` once and U8's start-up contract check accepts it (`connectors/test/check.u8.test.ts` stays green) (BR1.1, NFR12.7).
  - Every C4 operation passes with `globalThis.fetch` replaced by a stub that throws (NFR5.15).
  - ESLint (Node API `lintText` with a path under `connectors/src/google/`) rejects a planted global `fetch`, a `node:https` import and a `jose` import other than `SignJWT`/`importPKCS8` (NFR5.15).
  - Every `googleapis.com/auth/` string in `connectors/src/google/` ends in `.readonly` and the manifest's list equals BR1.4 (NFR5.12).
  - Leak tests: a key with a planted marker and fixtures with a marker in file names, Doc titles, Sheet cells, meeting titles and transcript text; every operation's error paths throw messages without the marker, and the key marker appears in no request other than the token assertion and in no return value (NFR5.13, NFR6.4).
  - Record the failing output.
- [x] **Step 22. Green.** Register the connector in `connectors/src/registry.ts`; fix whatever the guards find.
- [x] **Step 23. Refactor** while green.

### U8 change: subscribe afresh when renew is not supported (BR5.7)

- [x] **Step 24. Red.** `api/test/ingestion/push-service.u10.test.ts` and `worker/test/ingestion/push-setup.u10.test.ts`, using U8's existing fixtures and the `test-fixture` connector set to answer `renew` with `not-supported`:
  - `plan()` for a due renewal also returns `scopes`, a new `pushToken` and its `callbackUrl`.
  - The worker, on `renew` `not-supported`, calls `unsubscribe` on the old id, then `subscribe`, seals the new secret and reports `subscribed` with the new id, sealed secret and push token; `api` stores them and the old token no longer verifies.
  - An `unsubscribe` failure still subscribes; any other `renew` error still reports `failed` with push off (U8 behaviour unchanged).
  - Record the failing output.
- [x] **Step 25. Green.**
  - `api/src/ingestion/push-service.ts`: add the three fields to the `renew` plan; the ingestion wire type for the plan answer gains them.
  - `worker/src/ingestion/push-setup-handler.ts`: the `not-supported` fallback before the general `catch`.
  - `test-fixture` connector: a scripted `renew` answer.
  - `connectors/src/contract.ts`: the `renew` doc text says `not-supported` means "subscribe afresh"; regenerate `connectors/docs/connector-contract.md` with `npm run docs -w @ce/connectors`; add the note to C4 in `inception/contract-design/contract-summary.md` (functional spec, Contract changes).
- [x] **Step 26. Refactor** while green; U8's existing `*.u8.test.ts` push tests stay green.

### Finish

- [x] **Step 27. Configuration and documentation.** No new environment variable or container (infrastructure design). The connector's own setup facts (service account, delegation for the BR1.4 scopes, APIs to enable) go in `code-summary.md` for U19's help text.
- [x] **Step 28. Checks.** Run the unit-scoped commands in `unit-test-instructions.md`, `npm run lint`, `npm run typecheck`, `npm run format:check` and `npm run check:connector-docs`; write `code-summary.md`, `source-manifest.json` and `traceability.json`.

## Story and rule traceability

| Story / AC | Rules | Steps |
|---|---|---|
| AC1.1.1 connect with a service account | BR1.1, BR1.2, BR1.4 | 3, 4, 6, 7, 9, 10, 21, 22 |
| AC1.1.2 choose folders and meetings | BR2.1 to BR2.6, BR3.1 to BR3.7, BR4.1 to BR4.6 | 9 to 17 |
| AC1.1.3 refusals say what to fix | BR1.2, BR1.3, BR6.1 | 6, 7, 9, 10 |
| FR5.2 instant updates (Q6) | BR5.1 to BR5.7 | 18 to 20, 24 to 26 |
| NFR5, NFR6 safety | BR6.2, BR6.3 | 6, 7, 21, 22 |

## Decisions still open for the person (raised at U10's checkpoint)

- **Transcript latency with push active (NFR1.2).** With Drive push on, U8 checks every 15 minutes, so transcripts can take up to 15 minutes, beyond NFR1's 5-minute target. The proposed fix is that `subscribe` refuses when meeting scopes are chosen; this plan builds the design as approved and does not include that fix.
- **Meet with domain-wide delegation** is unconfirmed by Google's pages (above).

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
  "input_sha256": "sha256:820b96624d81e21a900353f3bb9f15e6c2c73ba640d8a719f6f2477935024770",
  "contract_sha256": "sha256:a78c365615ef2e8e756bc013980845ff0bf844f1cc63455677df97adab0de188"
}
```
