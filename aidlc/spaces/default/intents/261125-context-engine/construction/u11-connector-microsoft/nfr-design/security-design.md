# Security Design — U11 Microsoft 365 connector

How U11 meets `../nfr-requirements/security-requirements.md` and `../nfr-requirements/tech-stack-decisions.md` (NFR IDs below). Behaviour is in `../functional-design/functional-spec.md` and `../functional-design/rules.md` (BR IDs). The connector contract is C4 in `inception/contract-design/contract-summary.md`, as U8 built it in `connectors/src/contract.ts`. No questions were needed: the functional design answers (Q1 to Q5), the NFR answer (Q1 B), U8's security design and U10's pattern settle every point below.

This design also settles the five findings of the NFR Requirements review (`../nfr-requirements/reviews/review-01.md`). Where it is stricter or more exact than the earlier wording, Code Generation follows this design:

| Finding | Settled in |
|---|---|
| R-01 (Major): a refused Teams scope does not leave file sync alone | Refused scopes and the whole check, below. NFR5.26, NFR10.10 and the threat row are restated honestly |
| R-02: `failed` must never drop a live subscription; pending rows need an end | The U8 push changes: a separate pending column, never a deleted row, 10-minute life |
| R-03: what the pending branch does with `valid`; the route must pass the query | The U8 push changes: the pending branch reads only `challengeResponse` |
| R-04: the fresh-token check must cover every operation; the `roles` claim risk | Tokens and permissions: one shared check in `client.ts`; the claim is confirmed in the Code Generation plan |
| R-05: the 2-minute Teams figure assumes one page | Limits, below |

## Layers a call passes through

```
U8 worker (listChanges, fetchDocument, subscribe, renew, unsubscribe)   U8 api (testConnection, describeScopes, verifyPush)
        |  opens sealed credentials for this call only (U8 NFR5.3, NFR5.4)
        v
+-----------------------------------------------------------------------------+
| connectors/src/microsoft  (C4 operations)                                   |
|  1. credentials.ts  zod: tenantId, clientId GUIDs; secret 1-500 (NFR5.25)    |
|  2. cursor.ts       decode cursor / subscription id; bad -> null (NFR5.25)   |
|  3. token.ts        MSAL client credentials over ctx.fetch; roles claim;     |
|                     SHA-256-keyed cache (NFR5.20, NFR5.21, NFR12.13)         |
|  4. client.ts       fixed hosts, encoded path parts, nextLink host check,    |
|                     zod answers, 403 fresh-token check, C4 codes (NFR5.22)   |
|  5. scopes / drives / chats / meetings / fetch / push modules               |
+-----------------------------------------------------------------------------+
        |  HTTPS via ctx.fetch (no redirects, no private addresses; C4)
        v
login.microsoftonline.com, graph.microsoft.com (and Graph's file download URLs, through ctx.fetch only)
```

<!-- Text fallback: U8 opens the sealed credentials for one call and calls a C4 operation. Inside the Microsoft connector the credentials and any cursor or subscription id are checked first; a bad cursor counts as none. The connector mints an app-only token with Microsoft's own library, whose network calls go through the guarded fetch U8 passes in, reads the permissions the token carries, and calls Graph through one client that allows only fixed hosts, checks every answer against a schema, and turns every failure into a C4 error code with a fixed message. -->

## Module and boundary (NFR12.11)

- U11 is the folder `connectors/src/microsoft/` in `@ce/connectors`. `index.ts` exports only the connector object; `connectors/src/registry.ts` lists it once (BR1.1). Files: `index.ts`, `manifest.ts`, `credentials.ts`, `cursor.ts`, `token.ts`, `client.ts`, `schemas.ts`, `errors.ts`, `scopes.ts`, `drives.ts`, `chats.ts`, `meetings.ts`, `vtt.ts`, `html.ts`, `fetch-document.ts`, `push.ts`.
- U11 keeps no state between calls except the token cache. It has no routes, tables, jobs or logs; U8 owns storage, sealing, the push route, logging and organisation isolation, and U11 relies on them unchanged (U8 NFR5.3, NFR5.4, NFR5.6, NFR5.9, NFR6.1, NFR14.1).

## Credentials and the secret (NFR5.20, NFR5.25)

| Item | Design |
|---|---|
| Shape check | `credentials.ts` parses with zod: `tenantId` and `clientId` as GUIDs, `clientSecret` 1 to 500 characters. A failure throws `ConnectorError('auth-expired', ...)` naming the field, never its value |
| Secret in memory | The secret is passed as an argument from the operation to `token.ts` and into MSAL's `clientSecret` for one token request. It is never assigned to a module variable, a returned object or an error. MSAL is built per mint and dropped afterwards; it is never kept in a module variable, so its own cache dies with it |
| Messages | `errors.ts` holds every message as a fixed string, or a template that takes only codes, permission names, scope ids and Graph ids. Graph error bodies are read only for `error.code`, then dropped |
| Test | A secret, tenant and client carrying a planted marker, run through every operation's success and failure paths: the marker appears in no thrown error, return value or `ctx.fetch` request except the body of the token request |

## Tokens and permissions (NFR5.19, NFR5.21, NFR5.26, NFR12.13, NFR14.5)

- **Minting.** `token.ts` builds a `ConfidentialClientApplication` for `https://login.microsoftonline.com/<tenantId>` with the client id and secret, and calls `acquireTokenByClientCredential({ scopes: ['https://graph.microsoft.com/.default'] })`. Its `system.networkClient` is an adapter whose `sendGetRequestAsync` and `sendPostRequestAsync` call `ctx.fetch` and return MSAL's expected `{ headers, body, status }`. Instance discovery and authority metadata are turned off or supplied, so the only host MSAL needs is `login.microsoftonline.com`. MSAL errors map to `auth-expired` with BR1.3's message for its error code (unknown tenant, unknown application, invalid or expired secret).
- **Permissions.** The token's payload (the middle part) is base64url-decoded and checked with zod for `roles: string[]` and `tid`. It is never verified or trusted beyond this: the token is only sent to Graph, which verifies it. `REQUIRED_PERMISSIONS` in `manifest.ts` is the frozen BR1.4 list and the only place a permission is named. A test checks it equals BR1.4; a source test checks no file under `connectors/src/microsoft/` names a permission containing `Write` (NFR5.19).
- **Cache.** A module-level `Map` from `sha256(tenantId + '\n' + clientId + '\n' + clientSecret)` (Node `crypto.createHash`) to `{ accessToken, roles, expiresAt }`. It never holds the secret. An entry is used only until 5 minutes before expiry; a read of a stale entry deletes it. At 1,000 entries the oldest inserted goes first. A replaced secret hashes differently, so it never gets an old token, and two organisations never share an entry (NFR14.5).
- **testConnection** mints with `{ useCache: false }` and does not write its token to the cache, so a withdrawn consent or a revoked secret always fails the test. It returns `externalAccountId = tid` from the token, which must equal the given `tenantId`.
- **A 403 from Graph, in any operation (R-04).** The check lives in `client.ts`, so every operation gets it. On the first 403 of an operation call, `client.ts` mints one fresh token (bypassing and then replacing the cache entry) and compares its `roles` to `REQUIRED_PERMISSIONS`:
  - one or more missing: `auth-expired` 'admin consent is missing for: <names>' (AC1.2.3, BR1.3);
  - none missing: the 403 is a refusal for that resource. In `listChanges` and `describeScopes` it is BR3.5 `not-supported` naming the scope; in `fetchDocument` the document alone is refused (`not-supported`); in `subscribe`, `renew` and `unsubscribe` it is `not-supported`, and U8 keeps scheduled checks.
  - A later 403 in the same call reuses the first answer: at most one fresh mint per operation call.
- **The `roles` claim risk** (tech-stack-decisions Risks). Code Generation's plan confirms from Microsoft's current documentation that app-only Graph tokens carry the granted application permissions in `roles`. If it cannot be confirmed, the plan goes back to the person before building, with the fallback: read the app's role assignments from Graph, which adds `Application.Read.All` to BR1.4.

## Refused scopes and the whole check (R-01, restating NFR5.26, NFR10.10)

C4's `listChanges` answers one page for all of a connection's scopes and has no per-scope error channel, and U8 commits a cursor only with a page. So a Teams scope that Graph refuses, with every permission present, makes the call throw BR3.5 `not-supported` naming that scope. The drive changes collected in that call are dropped, the cursor stays where it was, and file sync for that connection waits too. After three failures in a row U8 fails the connection and Settings shows the named scope (U8's rule). The Admin then removes the scope, or obtains Microsoft's approval for the Teams message APIs.

This matches how a vanished scope already behaves, which the person accepted in the functional design (as for Google, U10 BR3.5). The design keeps it rather than adding a per-scope error channel to C4, because a stored, reported "skipped scope" would need a new U8 field, screen text and a retry rule.

What does hold:
- A connection with no Teams scope chosen never calls a Teams API, so a tenant without Microsoft's Teams approval runs files-only connections without trouble.
- The reason is exact: withdrawn consent is `auth-expired` naming the permission; a refused scope is `not-supported` naming the scope id.
- U19's setup help tells the Global Administrator that reading Teams messages may need Microsoft's approval of the protected Teams APIs, and to choose Teams scopes only once it is in place.

The NFR Requirements wording "fails only the Teams scopes concerned" and the threat row "a missing Teams approval silently breaks file sync" are superseded by this section: a missing approval stops the whole connection's checks, loudly and by name, never silently.

## Outbound calls (NFR5.22)

- `client.ts` is the only file that calls `ctx.fetch`, apart from MSAL's network adapter in `token.ts`. It takes a path under `https://graph.microsoft.com/v1.0`, with each id passed through `encodeURIComponent`, and query values set through `URLSearchParams`.
- `@odata.nextLink` and `@odata.deltaLink` are parsed with `new URL`; they are followed only when `protocol` is `https:` and `hostname` is exactly `graph.microsoft.com`, else `unavailable` 'a Graph page link pointed elsewhere'. The delta token kept in the cursor is the link's `token` query value only, rebuilt into a fixed URL on the next call (keeps the cursor short and the host fixed).
- File content is read from the item's `@microsoft.graph.downloadUrl` through `ctx.fetch` only, which refuses private addresses and redirects; it is the one URL taken from an answer, as NFR5.22 allows. If `ctx.fetch` refuses it, the content is fetched through `/drives/{d}/items/{i}/content` instead, whose redirect `ctx.fetch` will not follow, so the document is refused alone (`unavailable`). Code Generation checks which of the two Graph actually serves.
- Each answer is read with a byte limit (25 MB for file content, 4 MB for message and transcript pages, 1 MB otherwise) and checked against its zod schema in `schemas.ts`; a mismatch becomes `unavailable` with the endpoint name only.
- ESLint: a block for `connectors/src/microsoft/**`, added after U8's connector block so it repeats U8's `connectorForbidden` patterns, as U10 does:

```js
// connectors/src/microsoft/**: ctx.fetch only (NFR5.22)
'no-restricted-globals': ['error', 'fetch', 'XMLHttpRequest', 'WebSocket'],
'no-restricted-imports': ['error', {
  patterns: [...connectorForbidden.patterns,
    { group: ['node:http', 'node:https', 'node:net', 'node:tls', 'node:dgram',
              'http', 'https', 'net', 'tls', 'dgram', 'undici', 'axios'],
      message: 'Microsoft calls go through ctx.fetch only (C4, NFR5.22).' }],
}],
```

- Tests: the lint rule rejects a planted global `fetch` (lint fixture test); every operation's suite runs with `globalThis.fetch` replaced by a stub that throws; a recorder on the fake `ctx.fetch` checks every request's origin is `login.microsoftonline.com`, `graph.microsoft.com` or a fixture download host; a `nextLink` to another host is refused.

## Push (NFR5.23)

- `subscribe` makes the secret as `randomBytes(32).toString('base64url')` and sets it as each subscription's `clientState`, returning it as C4's `secret` for U8 to seal.
- `verifyPush({ query, headers, body, secret })`:
  - `query.validationToken` present: 1 to 1,024 characters, all printable (code points 0x20 to 0x7E), answers `{ valid: true, challengeResponse: { status: 200, contentType: 'text/plain', body: token } }`; empty or longer answers `{ valid: false }`. The secret is not used, so this works on a pending row.
  - otherwise: an empty secret answers `{ valid: false }`; the body is parsed as JSON and checked by zod for a non-empty `value` list; every `clientState` must have the secret's byte length and match by `timingSafeEqual`. Any failure answers `{ valid: false }`.
- Tests: as NFR5.23 lists, plus non-printable and 1,025-character tokens.

## The U8 push changes (NFR5.24, settling R-02 and R-03)

Additive changes to U8, made and tested in U11's Code Generation:

1. **Migration `db/src/migrations/0019_push_pending.ts`.** `push_subscriptions` gains `pending_token_hash text UNIQUE` and `pending_since timestamptz`, and `token_hash` becomes nullable (a connection subscribing for the first time has no active token yet). `ingestion_push_target(p_token_hash)` is replaced to also return `pending boolean`: it matches `token_hash` (pending false) or `pending_token_hash` with `pending_since` within the last 10 minutes (pending true). The function stays SECURITY DEFINER with the same grants.
2. **`plan()`** (`api/src/ingestion/push-service.ts`): for `subscribe`, and for `renew` (whose token is used only if renew falls back to a fresh subscribe, U10 BR5.7), it stores `pending_token_hash` and `pending_since` on the connection's row, creating the row when there is none. The active `token_hash`, subscription id and sealed secret are never touched here.
3. **`record()`**: `subscribed` moves the pending hash into `token_hash`, stores subscription id, expiry and sealed secret, and clears the pending columns. `renewed` and `failed` clear only the pending columns; a row that then has no `token_hash` is deleted. So a failed renew never drops a live subscription, and a failed first subscribe leaves nothing behind.
4. **Ending pending tokens.** A pending token stops matching 10 minutes after `pending_since` (Graph's handshake comes within seconds of the create call), and the next `plan()` replaces it.
5. **Intake** (`api/src/ingestion/push-intake.ts`): the route passes `query` (`r.query`, string values only, at most 10 keys) to `pushIntake` and on to `verifyPush`; C4's `verifyPush` input gains `query: Record<string, string>` (additive; U10 ignores it). For a `pending` target, before the existing inactive check: the per-token rate limit applies, the connection must belong to an active organisation, `verifyPush` is called with `secret: ''`, and only `challengeResponse` is used. `valid` is ignored, so the answer is the challenge or 202, never 401, and no sync is queued and no push recorded. An active target behaves exactly as today, including 401 when `valid` is false.
6. **The route body.** Graph's handshake is a POST that may carry no body or a `text/plain` one; the push route must accept it without a parse error. Code Generation checks the route's content-type handling and adds a test.

Tests (U8 suites): a handshake to a pending token gets the echo and queues nothing; a notification to a pending token gets 202 and queues nothing; a pending token older than 10 minutes is unknown (202); a failed first subscribe leaves no row; a failed renew leaves the active row, its id and secret intact; `subscribed` after a renew-fallback replaces the old token; an active row answers as today; Google's pushes (no `validationToken`) are unchanged; the route passes the query through.

## Raw-only documents (NFR6.8, BR4.1)

The C4 and U8 change for Office and PDF files, made in U11's Code Generation:
- `FetchedDocument` gains an optional raw-only form: `raw` bytes with `mediaType`, and `text` absent. U10 and other kinds are unchanged.
- U8's sync handler sends a raw-only document through the upload extractor already used by `api/src/ingestion/upload-routes.ts` (same sniffing, 25 MB maximum, sandbox), stores the text, and keeps the bytes only when the organisation's sensitive-content policy keeps raw content. An extractor failure is skipped and counted (U8's per-document rule).
- U11 never parses Office or PDF files. Tests in U8's suites, as NFR6.8 lists.

## Content stays inside results (NFR6.6, NFR6.7)

- File names, message text, chat topics, meeting subjects and people's names travel only in `FetchedDocument` and `ScopeOption.label`. Error messages carry codes, permission names, scope ids and Graph ids only; U8's allow-list check then applies.
- Teams HTML goes through `html-to-text` only (NFR12.14); the WebVTT parser in `vtt.ts` reads cue lines and `<v Speaker>` tags and nothing else. Both outputs are plain text treated as untrusted by U9.
- `describeScopes` lists chats with `chatType eq 'group'` only and `chats.ts` refuses any chat id whose type is not `group` (BR2.2). Test: fixture one-to-one and meeting chats never appear in scopes and are never requested.
- Test: every error path, on fixtures with a planted marker in file names, message bodies, chat topics and meeting subjects, throws messages without the marker.

## Limits (NFR4.13, NFR1.3, settling R-05)

- Enforced in `drives.ts`, `chats.ts`, `meetings.ts` (`pageSize`, 45 seconds, 20 feeds, 200 conversations), `scopes.ts` (25 seconds, 20 seconds for chats, 2,000 options a kind) and `fetch-document.ts` (25 MB streamed, 5,000,000 characters), each with a fake-clock or large-fixture test.
- `cursor.ts` checks the encoded length before returning: over 4,000 characters, `meetSeen` is cut oldest first; if the delta tokens alone do not fit, it throws NFR4.13's `not-supported`. `subscribe` checks the 400-character subscription id before creating anything (BR5.5).
- **Teams timing.** The 2-minute figure for Teams without instant updates holds when the chat and transcript passes finish in one page. When they do not (many conversations or a busy day), U8 continues with the next page in the same run (`worker/src/ingestion/sync-handler.ts`), so each further page adds up to 45 seconds. With the 200-conversation maximum the last conversation is reached within about four pages. Test: a fixture with 200 busy conversations and fake per-request delays shows the page count at which the last conversation is reached.
- Failures map to C4 codes in `errors.ts` (BR6.1, NFR10.10): token refused or 401 gives `auth-expired`; a 403 follows the fresh-token check above; 429, or 503 with `Retry-After`, gives `rate-limited` with its seconds (else 60); other 5xx, network errors and schema mismatches give `unavailable`; the call signal firing gives `timeout`; a 404 on a chosen scope gives BR3.5; a 404 for one document refuses that document only.

## Sources

- `../nfr-requirements/security-requirements.md` NFR5.19 to NFR5.26, NFR6.6 to NFR6.8, NFR14.5; `../nfr-requirements/tech-stack-decisions.md` NFR1.3, NFR4.13, NFR10.10, NFR11.4, NFR12.11 to NFR12.16, NFR13.11; `../nfr-requirements/reviews/review-01.md` R-01 to R-05.
- `../functional-design/rules.md` BR1 to BR6; `../functional-design/functional-spec.md` W1 to W8.
- `../../u10-connector-google/nfr-design/security-design.md` (pattern and BR5.7); `../../u8-ingestion-framework/nfr-design/security-design.md`.
- Code as built: `connectors/src/contract.ts`, `api/src/ingestion/push-service.ts`, `api/src/ingestion/push-intake.ts`, `api/src/ingestion/routes.ts`, `worker/src/ingestion/sync-handler.ts`, `db/src/migrations/0018_ingestion.ts`, `eslint.config.js`.
