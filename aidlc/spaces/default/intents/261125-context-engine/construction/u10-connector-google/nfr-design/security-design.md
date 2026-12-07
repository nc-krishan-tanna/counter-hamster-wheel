# Security Design — U10 Google Workspace connector

How U10 meets `../nfr-requirements/security-requirements.md` (NFR IDs below). Behaviour is in `../functional-design/functional-spec.md` and `../functional-design/rules.md` (BR IDs); tech choices are in `../nfr-requirements/tech-stack-decisions.md`. The connector contract is C4 in `inception/contract-design/contract-summary.md`, as U8 built it in `connectors/src/contract.ts`. No questions were needed: the functional design answers (Q1 to Q6), the NFR requirements and U8's security design settle every point below.

## Layers a call passes through

```
U8 worker sync handler / push-setup handler        U8 api (testConnection, describeScopes, verifyPush)
        |  opens sealed credentials for this call only (U8 NFR5.3, NFR5.4)
        v
+----------------------------------------------------------------------------+
| connectors/src/google  (C4 operations)                                     |
|  1. credentials.ts  zod check of key JSON and adminEmail (NFR5.17)          |
|  2. cursor.ts       decode cursor / subscription id; bad -> null (NFR5.17)  |
|  3. subjects.ts     who may be acted as: Admin, folder owners, drive        |
|                     members, organisers, from Directory answers (NFR5.18)   |
|  4. token.ts        jose SignJWT RS256 -> token endpoint; cache (NFR5.14)   |
|  5. client.ts       fixed Google hosts, encoded path parts, ctx.fetch only, |
|                     zod answer schemas, errors -> C4 codes (NFR5.15, 6.4)   |
|  6. listing / fetch / push modules return C4 results                       |
+----------------------------------------------------------------------------+
        |  HTTPS via ctx.fetch (no redirects, no private addresses; C4)
        v
oauth2.googleapis.com, www.googleapis.com, sheets.googleapis.com,
meet.googleapis.com, admin.googleapis.com
```

<!-- Text fallback: U8 opens the sealed credentials for one call and calls a C4 operation. Inside the Google connector, the credentials and any cursor or subscription id are checked first; a bad cursor counts as none. The connector then works out which people it may act as from Directory answers, mints a short-lived token for each with a signed JWT, and calls a fixed list of Google hosts through the guarded fetch U8 passes in. Every Google answer is checked against a schema, and every failure becomes a C4 error code with a fixed message. -->

## Module and boundary

- U10 is the folder `connectors/src/google/` in `@ce/connectors`. Its `index.ts` exports only the connector object; `connectors/src/registry.ts` lists it once (BR1.1). Files: `index.ts`, `manifest.ts`, `credentials.ts`, `cursor.ts`, `subjects.ts`, `token.ts`, `client.ts`, `schemas.ts` (zod answer shapes), `scopes.ts`, `listing.ts`, `meet.ts`, `fetch-document.ts`, `push.ts`, `errors.ts`.
- U10 holds no state between calls except the token cache (below). It has no routes, tables, jobs or logs; U8 owns storage, sealing, the push route, logging and organisation isolation (U8 NFR5.3, NFR5.4, NFR5.6, NFR6.1, NFR6.2, NFR14.1), and U10 relies on them unchanged.
- The BR5.7 change is in U8, generic for any kind whose `renew` answers `not-supported`, in three places:
  - `api/src/ingestion/push-service.ts` `plan()`: the `renew` answer also carries what a fresh subscribe needs, made the same way as for `subscribe`: `scopes`, a new random `pushToken` and its `callbackUrl`. The plan answer type in the ingestion wire types gains these as fields of the `renew` action.
  - `worker/src/ingestion/push-setup-handler.ts`: when `renew` throws a `ConnectorError` with code `not-supported`, the handler (before its general `catch`) runs `unsubscribe` on the old subscription id, then `subscribe` with the plan's scopes and callback, seals the new secret in the worker as it already does for `subscribe`, and reports `subscribed` with the new subscription id, sealed secret and push token. Any other `renew` error keeps today's behaviour (`failed`, push off, checks carry on).
  - A failed `unsubscribe` there is logged with its code only and does not stop the fresh subscribe: the old channels end at their own expiry, and pushes on the old token then get U8's 202 for an unknown token. A failed `subscribe` reports `failed` as today.
  - Tests in U8's push-setup and push-service tests: renew `not-supported` leads to unsubscribe then subscribe and a `subscribed` report; an unsubscribe failure still subscribes; another renew error still reports `failed`.

## Credentials and keys (NFR5.13, NFR5.17)

| Item | Design |
|---|---|
| Shape check | `credentials.ts` parses `serviceAccountKey` (at most 10,000 characters) as JSON with zod: `type` `service_account`, `client_email`, `private_key` (PEM), `private_key_id`. `adminEmail` is a zod email of at most 254 characters. A failure throws `ConnectorError('auth-expired', ...)` with BR1.3's message 'the service account key was refused or deleted' and no part of the value |
| Key in memory | `importPKCS8(private_key, 'RS256')` gives a `CryptoKey` held in a local variable of the operation; it is passed down as an argument and never assigned to a module variable, a returned object or an error. The PEM string is used once more, only to compute the cache key hash |
| Messages | `errors.ts` holds every message as a fixed string or a template that takes only codes, scope ids and Google ids. Google error bodies are read only for their `reason` field and then dropped |
| Test | A key with a planted marker in `client_email`, `private_key_id` and the PEM comment, run through every operation's success and failure paths: the marker appears in no thrown error, return value or `ctx.fetch` request, except inside the signed assertion of the token request |

## Tokens and the cache (NFR5.12, NFR5.14, NFR14.2)

- `token.ts` signs `{ iss: client_email, sub: <subject>, scope: <BR1.4 list joined by spaces>, aud: 'https://oauth2.googleapis.com/token' }`, `iat` now, `exp` one hour, header `{ alg: 'RS256', kid: private_key_id }`, with `SignJWT`, and posts it as `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` to `https://oauth2.googleapis.com/token` through `ctx.fetch`.
- The scope list is one frozen constant, `READ_ONLY_SCOPES`, in `manifest.ts`; no other file names a Google scope. A unit test checks the sent `scope` equals the BR1.4 list, and a test over the package's source files checks every `googleapis.com/auth/` string ends in `.readonly` (NFR5.12).
- Cache: a module-level `Map` from `sha256(private_key + '\n' + subject + '\n' + sorted scopes)` (Node `crypto.createHash`) to `{ accessToken, expiresAt }`. It never holds a key. An entry is used only until 5 minutes before Google's `expires_in`; a read of a stale entry deletes it. At 1,000 entries the oldest inserted is deleted first (a `Map` keeps insertion order). Because the hash covers the whole private key, a replaced key, or a second organisation's key with the same `private_key_id`, never matches (NFR14.2).
- `testConnection` calls `mintToken` with `{ useCache: false }` and does not write its token to the cache either, so a revoked key always fails the test (BR1.2).
- `externalAccountId` is the `id` from Directory `customers/my_customer`, read as the Admin email (NFR14.2); U8 refuses a tenant already used by another organisation.

## Outbound calls (NFR5.15)

- `client.ts` is the only file that calls `ctx.fetch`. It takes a host key (`oauth`, `drive`, `sheets`, `meet`, `admin`) mapped to a fixed `https://` origin, a list of path parts each passed through `encodeURIComponent`, and query values set through `URLSearchParams`. No URL is taken from a Google answer: `webViewLink` and `exportLinks` are only copied into results.
- Each answer is read with a byte limit (25 MB for file media, 1 MB otherwise) and checked against its zod schema in `schemas.ts`; a mismatch becomes `unavailable` with the endpoint name only.
- ESLint: a block for `connectors/src/google/**`, added after U8's connector block so it repeats U8's `connectorForbidden` patterns (a later `no-restricted-imports` replaces an earlier one for the same file), plus:

```js
// connectors/src/google/**: ctx.fetch only (NFR5.15)
'no-restricted-globals': ['error', 'fetch', 'XMLHttpRequest', 'WebSocket'],
'no-restricted-imports': ['error', {
  paths: [{ name: 'jose', allowImportNames: ['SignJWT', 'importPKCS8'] }],
  patterns: [...connectorForbidden.patterns, { group: ['jose/*'], message: 'Import jose by name.' },
    { group: ['node:http', 'node:https', 'node:net', 'node:tls', 'node:dgram',
              'http', 'https', 'net', 'tls', 'dgram', 'undici'],
      message: 'Google calls go through ctx.fetch only (C4, NFR5.15).' }],
}],
```

- Tests: the lint rule rejects a planted global `fetch` and a planted `node:https` import (a lint fixture test, as U8 does for its import ban); every operation's suite runs with `globalThis.fetch` replaced by a stub that throws; a recorder on the fake `ctx.fetch` checks every request's origin is one of the five fixed origins.

## Push secret (NFR5.16)

- `subscribe` makes the secret as `randomBytes(32).toString('base64url')` and sets it as each Drive channel's `token`. It returns it to U8 as C4's `secret`, which U8 seals at rest (U8 NFR5.3) and hands back to `verifyPush`.
- `verifyPush` reads the `X-Goog-Channel-Token` header, looked up case-insensitively (names compared in lower case). Missing, a different length from the secret, or unequal by `timingSafeEqual` answers `{ valid: false }`. A match answers `{ valid: true }` for both `X-Goog-Resource-State: sync` (the handshake) and change notices; it never returns a challenge, as Drive needs none.
- BR5.7 makes a fresh random secret on every re-subscribe, so a replaced key or a renew never reuses an old one.

## Input from Google and U8 (NFR5.17)

- Cursor and subscription id: base64url JSON with `version: 1`, decoded and checked by zod. A cursor that fails to decode, has another version or is over 4,000 characters is treated as null, and a full listing starts (BR3.1). A subscription id that fails the same check makes `unsubscribe` return with nothing stopped; `renew` answers `not-supported` whatever it receives (BR5.2).
- Encoding checks the size before returning: a cursor that would exceed 4,000 characters is fitted by cutting `meetSeen` oldest first (BR3.4). The subscription id is checked before any channel is opened: if it would exceed 400 characters (roughly more than 6 feeds), `subscribe` throws `not-supported` and U8 keeps scheduled checks (BR5.6). Tests at both limits.
- Every Google answer passes its zod schema, which holds only the fields U10 reads; unknown fields are dropped.

## Acting as people (NFR5.18)

- `subjects.ts` builds the set of people a call may act as, from answers read as the Admin email: a chosen folder's `owners[0].emailAddress`; for a chosen shared drive, the first member with at least reader access from `permissions.list` (with `supportsAllDrives` and `useDomainAdminAccess`); chosen people; members of chosen groups from `groups/{id}/members`.
- Each candidate is confirmed in the Workspace with Directory `users.get` as the Admin email; a 404 means outside the Workspace and the candidate is skipped (the scope option shows as unreadable in the result, BR2.1). Only confirmed subjects reach `token.ts`, which refuses (throws) any subject not in the call's set.
- Test: fixtures with a folder owned by `someone@other.example` and a group member from another domain request no token for either; no token is requested for a person outside the chosen scopes.

## Content stays inside results (NFR6.4, NFR6.5)

- Text, file names, titles and people's names travel only in `FetchedDocument` and `ScopeOption.label`. Error messages carry codes, scope ids and Google ids only (above). U8's allow-list check then applies to every message (U8 NFR6.1).
- Test: every error path, run on fixtures with a planted marker in file names, Doc titles, Sheet cells, meeting titles and transcript text, throws messages without the marker.
- No per-file sharing filter (Q5): everything readable in a chosen folder is listed. The warning is U19's Settings text; what reaches items follows U8 NFR6.2 (raw content only to Admins).

## Limits

- Operation limits (NFR4.12) are enforced in `listing.ts` (45 seconds, `pageSize`, 40 feeds), `scopes.ts` (25 seconds, 2,000 options a kind) and `fetch-document.ts` (25 MB, 5,000,000 characters), each with a fake-clock or large-fixture test.
- Failures map one-to-one to C4 codes in `errors.ts` (NFR10.9): 401 and `invalid_grant` give `auth-expired`; 403 `rateLimitExceeded`/`userRateLimitExceeded` and 429 give `rate-limited`; 5xx and schema mismatches give `unavailable`; an aborted request gives `timeout`; unsupported file types give `not-supported`. A 404 for one file refuses that document only.

## Sources

- `../nfr-requirements/security-requirements.md` NFR5.12 to NFR5.18, NFR6.4, NFR6.5, NFR14.2.
- `../nfr-requirements/tech-stack-decisions.md` NFR4.12, NFR10.9, NFR12.7 to NFR12.10.
- `../functional-design/rules.md` BR1 to BR6; `../functional-design/functional-spec.md` W1 to W7.
- U8 `construction/u8-ingestion-framework/nfr-requirements/security-requirements.md` NFR5.3, NFR5.4, NFR5.6, NFR5.9, NFR6.1, NFR6.2, NFR14.1, and `../../u8-ingestion-framework/nfr-design/security-design.md`.
- `connectors/src/contract.ts` (C4 as built) and `eslint.config.js` (`connectorForbidden`).
