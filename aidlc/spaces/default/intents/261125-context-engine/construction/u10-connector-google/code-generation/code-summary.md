# Code Summary — U10 Google Workspace connector

## What was built

- **`connectors/src/google/`**: the `google-workspace` connector (C4, push mode `webhook`).
  - `manifest.ts`: the manifest and the seven read-only BR1.4 scopes.
  - `credentials.ts`: checks the service-account key and the admin email.
  - `token.ts`: signs the service-account JWT with jose (`SignJWT`, `importPKCS8`) for each person it acts as. Only confirmed people may be acted as. Tokens are cached (bounded to 1,000) until 5 minutes before they expire.
  - `client.ts`: the only network path. It calls through `ctx.fetch` to fixed Google origins, refuses redirects, and caps replies at 1 MB for JSON and 25 MB for media.
  - `errors.ts`: maps Google answers to C4 codes with fixed messages that never repeat content or key material.
  - `subjects.ts`: confirms people in the Directory and resolves the chosen scopes into at most 40 read feeds.
  - `scopes.ts`: describes the scope options (shared drives, folders, groups, people), with a 25-second limit and at most 2,000 options.
  - `listing.ts`: lists changes as a full listing, then incrementally from Drive change tokens, with a 45-second limit per call.
  - `meet.ts`: finds saved Meet transcripts for the chosen people and groups.
  - `cursor.ts`: the versioned base64url cursor (at most 4,000 characters) and the subscription id (at most 400 characters).
  - `fetch-document.ts`: reads Docs and Slides as exported text, Sheets through `values:batchGet`, stored text files as media, and Meet transcripts.
  - `push.ts`: Drive `changes.watch` and `channels.stop`, and checks the channel token with `timingSafeEqual`. Renew always answers `not-supported`, because Drive channels cannot be extended.
- **Registry**: `connectors/src/registry.ts` lists Google as the first production connector.
- **U8 change (BR5.7)**: a renew refused with `not-supported` now means "subscribe afresh".
  - `api/src/ingestion/push-service.ts` and `wire.ts`: the renew plan also carries `scopes`, a new `pushToken` and its `callbackUrl`.
  - `worker/src/ingestion/push-setup-handler.ts`: unsubscribes the old id, then subscribes. If the unsubscribe fails, only its code is logged and the subscribe still goes ahead.
  - The `test-fixture` connector can now script `renewError` and `unsubscribeError`.
  - The C4 contract's renew text was updated, `connectors/docs/connector-contract.md` was regenerated, and a note was added to C4 in `inception/contract-design/contract-summary.md`.
- **Configuration**:
  - jose 6.3.0 is pinned in `connectors/package.json`. The lockfile dedupes jose to 6.3.0 for better-auth and the MCP SDK.
  - A new ESLint block for `connectors/src/google/**` forbids the global `fetch`, Node network modules, and any jose import other than `SignJWT` and `importPKCS8`.
  - `vitest.config.ts` now has an 80% line threshold for `connectors/src/**`.

## Setup facts for U19's help text

No new environment variable or container is needed. To connect a Workspace, an administrator:

1. Creates a Google Cloud project and a service account in it, and downloads the service account's JSON key.
2. Enables these APIs in that project: Google Drive API, Google Sheets API, Google Meet REST API and Admin SDK API.
3. In the Google Admin console (Security, then API controls, then Domain-wide delegation), adds the service account's client ID with exactly these scopes:
   - `https://www.googleapis.com/auth/drive.readonly`
   - `https://www.googleapis.com/auth/spreadsheets.readonly`
   - `https://www.googleapis.com/auth/meetings.space.readonly`
   - `https://www.googleapis.com/auth/admin.directory.customer.readonly`
   - `https://www.googleapis.com/auth/admin.directory.user.readonly`
   - `https://www.googleapis.com/auth/admin.directory.group.readonly`
   - `https://www.googleapis.com/auth/admin.directory.group.member.readonly`
4. Enters the JSON key and the email of a super administrator in the connection form. The test checks the key, the delegation and the administrator's role, and says what to fix when one is refused.

## Tests and checks (2026-12-07)

| Command | Result |
|---|---|
| `npx vitest run --coverage.enabled=false u10.test` | 16 files, 130 tests passed (after the review fixes) |
| `npx vitest run --coverage.enabled=false connectors/test/google` | 14 files, 126 tests passed (after the review fixes) |
| `npx vitest run --coverage.enabled=false connectors/test/check.u8.test.ts api/test/ingestion worker/test/ingestion` | 20 files, 188 tests passed (one earlier run had one failure, see below) |
| `npm run check:connector-docs` | up to date |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run format:check` | all files formatted |
| Coverage, connectors project (`connectors/src/**`) | 85.27% lines overall; `src/google` 97.77% lines |

No test calls Google: the tests use a fake behind `ctx.fetch`, and the global `fetch` is stubbed to throw in the guard tests. The RSA test key is generated when the tests start.

## Red evidence (TDD)

| Step | Failing output recorded |
|---|---|
| 2 | `No test files found, exiting with code 1` |
| 3 | 2 files, 14 tests failing (`TypeError: scopesDigest is not a function`, `parseCredentials is not a function`) |
| 6 | 28 tests failing |
| 9 | 6 tests failing, and 2 files that did not load (`createGoogleConnector is not a function`) |
| 12 | 15 tests failing (`Error: built in Step 13`) |
| 15 | 11 tests failing |
| 18 | 12 tests failing (`connector.subscribe is not a function`) |
| 21 | 2 registry tests failing (`expected [] to have a length of 1`); the guard and leak tests passed on their first run |
| 24 | 2 files, 4 tests failing (e.g. `expected [ 'subscribe', 'renew:sub-1' ] to deeply equal [ 'renew:sub-1', …(2) ]`) |

| Review fixes | 4 listing tests failing: `expected 126000 to be less than 60000` (slow ancestry), `expected [ { type: 'delete', …(1) } ] to deeply equal [ { type: 'upsert', …(2) } ]` and the reverse (last change wins), `expected [] to deeply equal [ { type: 'upsert', …(2) } ]` (a feed that joined later) |

## Code review fixes (review verdict READY, four findings)

1. **Time limit inside a page (major)**: the time limit is now checked before each item of a page and before each parents lookup of the ancestry walk.
   - A call that stops part way through a page records `pageResume` in the cursor: the feed, the page size used, how many items were handled, and the id of the last one handled.
   - The next call reads the same page with the same size and skips what was handled. If the page no longer matches the recorded last id, it handles the whole page again, which is safe because upserts are idempotent.
   - The Drive change token only moves on once a page is fully handled.
   - The first item of every call always finishes, so every call makes progress.
   - Test: 30 files behind 2-second parents lookups on the fake clock. Each call returns in under 60 seconds, and successive calls finish the listing.
2. **Last change wins (minor)**: when a file has several changes in one call, the last one replaces the earlier one, in the earlier one's position. Tests cover both orders: an upsert then a removal, and a removal then a re-creation.
3. **Feeds that join later (minor)**: in the incremental phase, a feed with no change token in the cursor is listed in full on its own. Examples are a folder whose owner changed, or a drive with a new reader.
   - The listing switches back to `full` with `fullFeeds` naming only the new feeds.
   - The other feeds keep their tokens and carry on afterwards.
   - Test: after a folder's owner changes, its file is reported under the new owner, and nothing else is listed again.
4. **Who a document is read as (minor)**: kept as it was, with the Directory check only. The residual risk is in the deviations below and in the header comment of `fetch-document.ts`.

## Deviations and findings

- **Document ids**: a Drive file's external id is `file:<actAs>:<fileId>`, and a transcript's is `meet:<organiser>:<documentId>`. The reason is that `fetchDocument` receives no scopes, so the id has to say whom to read the file as (BR2.6). If a feed's reader changes, its documents get new ids, and the new feed is listed in full (review fix 3).
- **Residual risk (review finding 4)**: `fetchDocument` only checks the person in a `file:<actAs>:` id against the Directory (an active Workspace person). Because it receives no scopes, it cannot check that the person is one the chosen scopes read as. Ids normally come from this connector's own listing, which U8 stores, but a forged id that reached `fetchDocument` could read a file as any active Workspace person. Closing this fully would need U8 to pass the scopes, or the allowed readers, to `fetchDocument`, which is a C4 contract change.
- **Resume within a page**: resuming relies on Drive returning the same page for the same page token and page size. If it does not, the page is handled again in full, so files may be reported twice (U8 stores them idempotently) but none are lost.
- **Bad-key message**: the BR1.2 wording "the key file is not a Google service account key" is used. The security design's "refused or deleted" wording was not, because rules.md is the source.
- **Subscription capacity**: within the 400-character id, 4 to 5 feeds with distinct people fit, not 6. Past that, `subscribe` refuses with `tooManyChannels` before it opens any channel.
- **Drive page size**: the listing asks for a page sized to the room left in the call, so a reused page token can arrive with a different `pageSize`. This is an open risk that the fake cannot show.
- **`meetSince`**: it is set to the start of the call that completes a pass. The 24-hour lookback covers the gap.
- Each listing call reads at least one page, so a slow Google still makes progress.
- `fetchDocument` and `unsubscribe` confirm their people in the Directory, which means extra requests.
- **U8 tests changed**: `push-setup.u8.test.ts`, `sync.u8.test.ts` and `routes.u8.test.ts` assumed `test-fixture` was the only registry entry. They now pick the fixture by kind, and `/connector-kinds` checks that the fixture is in the list. What each test checks is unchanged.
- **Flaky test**: one full run of command 3 failed `sync.u8.test.ts › run bounds › a worker killed between object writes and commit…` with `DeferError: job deferred: connection-busy`. The file passed twice on its own and the full set passed on a rerun. The test is in U8's code, which this unit did not touch, so it looks timing-dependent under parallel load.

## Decisions still open for the person

- NFR1.2 transcript latency while push is active: up to 15 minutes, against the 5-minute target.
- Meet API access through domain-wide delegation is not confirmed by Google's documentation.
