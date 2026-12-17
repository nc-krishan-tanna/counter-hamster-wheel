# Security Design — u16-chat-assistant

Upstream: `nfr-requirements/security-requirements.md` (NFR5.1 to NFR5.11, NFR6.1, NFR9.1, NFR14.1), `functional-design/rules.md` (BR1.5, BR3.4, BR4, BR5), `functional-design/functional-spec.md` (contract changes), `inception/contract-design/contract-summary.md` (C1 internal address, acting header; C6). Code: `api/src/access/pipeline.ts`, `deploy/caddy-routes.caddy`.

## SD1 Inbound check order (NFR5.1, NFR5.2, NFR5.10)

For every `POST /chat/*` in `chatbot` (Fastify, raw body kept as a `Buffer` with a 1 MB `bodyLimit`):
1. Whole-copy limit (6,000 a minute) → `429`.
2. Address = the `Host` header (Caddy passes it through unchanged, as for the `api`). Keys from the in-memory cache, or `GET /internal/chat/organisations/by-address/{address}?platform=` (0.5 s cap; at most 600 lookups a minute per copy, beyond which uncached addresses get `401`). A remembered `404`, or an address over its 600-a-minute failure quota with no cached keys → `401`.
3. Slack: `X-Slack-Request-Timestamp` within 300 s; `v0=` + HMAC-SHA256(`v0:{ts}:{rawBody}`) with each of the organisation's Slack signing secrets, compared with `timingSafeEqual` on equal-length buffers. Each workspace is its own link, and one Slack app installed in two workspaces gives two links sharing a signing secret, so the link used is the one whose secret matched and whose `externalWorkspaceId` equals the body's `team_id` (`team.id` for clicks); none → `401` (`url_verification` needs only a matching signature). Teams: the link is the one whose tenant equals the activity's `channelData.tenant.id` (one link per tenant); the Bot Framework SDK validates the token with that link's app id and tenant (one configuration per link, cached with the keys); the activity's `serviceUrl` must be `https` and equal the token's `serviceurl` claim.
4. Any failure → `401`, empty body, counts towards that address's failure quota; logged with the reason code only.

## SD2 Acting as the person (NFR5.3)

`chatbot` calls the `api` only on the internal address `http://api:3000` with `Authorization: Bearer <SYSTEM_TOKEN_CHATBOT>`, `X-Organisation-Id` from the verified lookup, and, for knowledge and gap calls, `X-Acting-Chat-Identity: <platform>:<workspace>:<user>`. The existing `systemPrincipal` (pipeline) resolves the person per request; no change there.

New route class `internal-chatbot` in the pipeline: internal address only, chatbot token (constant-time), no organisation (used by the by-address lookup and by `POST /internal/chat/observations`). The existing `internal` class accepts the chatbot token as well as the worker token for the U16 routes that carry `X-Organisation-Id` (`identities`, `notifications/*`, `workspaces/*/health`), marked per route with `config.systemCaller: 'chatbot'`; a worker token on those routes, or a chatbot token on worker routes, is `401`.

## SD3 Private channel replies (NFR5.4, NFR5.5)

One `ReplyTarget` value decides where every message of a question goes, and an ESLint `no-restricted-imports` rule lets only `chatbot/src/reply/` import the platform post functions, so no other module can post: `dm` (direct message), `slack-ephemeral { channel, threadTs, user }` or `teams-dm-with-note { conversation }`. The reply module has no function that posts to a channel publicly except `postNeutralNote(text)`, which accepts only the two fixed note strings (BR1.5). A Slack `response_url` follow-up always sends `response_type: 'ephemeral'` with `replace_original: true`. A failing ephemeral post re-targets to `dm`; a failing Teams one-to-one creation posts the "couldn't message you privately" note. Gap buttons carry `{ q, u }` (question, asker id); the click handler compares `u` with the clicking user before anything else.

## SD4 Keys (NFR5.6, NFR5.7, NFR5.8)

- `api`: keys sealed with the existing keyring (`sealKey`/`openKey`, bound to `{ organisationId, credentialId: <chatWorkspaceLinkId> }` as connection credentials are) into `chat_workspace_links.sealed_credentials`; Admin responses list `credentialFieldsSet` only. Opened only in the by-address lookup.
- `chatbot`: keys held in an LRU of at most 1,000 organisations, 5-minute expiry; never logged (log calls take an allow-listed field set). `404`s in a separate LRU of 10,000 addresses, 1-minute expiry.
- Outbound: one HTTP client wrapper with an allow-list built from configuration: `SLACK_API_URL` (default `https://slack.com/api`), `hooks.slack.com` (only a `response_url` from a verified click), `login.microsoftonline.com` (app tokens), `login.botframework.com` (Microsoft's token signing keys), and a `serviceUrl` from a verified activity whose host ends with `.botframework.com` or equals `smba.trafficmanager.net`. Every address must be `https` unless `CHAT_ALLOW_TEST_HOSTS=1` (set only by the test and load harnesses, refused at start-up when `NODE_ENV=production`), which adds the stand-in hosts. Any other host throws before sending.

## SD5 Delivery hop (NFR5.11)

`chatbot`'s `POST /internal/deliveries` listens only on the private port 3101 (not routed by Caddy, not published) and takes no credential, so the internet-facing `chatbot` never holds the worker token. This is safe because the call can only cause a stored notification to be sent to its own recipient, at most once (`chat_delivered_at`): it never takes text from the caller, reads the message from the `api` with the chatbot's own token, and returns nothing but a result word.

## SD6 Admin routes and records (NFR5.9, NFR9.1)

`/v1/chat-workspaces*` use the `org-signed-in` class with the Admin check; key checks call Slack `auth.test` / Microsoft's token endpoint through the same allow-listed client (in `api`); refusals map to `422 validation-failed` with a field and a fixed message. Admin activity entries `chat-app.connected`, `chat-app.keys-replaced`, `chat-app.removed` are written in the same transaction.

## SD7 Logs (NFR6.1)

`chat_question` and `chat_delivery` log lines take `{ organisationId, platform, workspaceId, userHash, outcome, ms }`; `userHash` is the first 16 hex characters of SHA-256 of the platform user id. A log-scan test runs a full question, a gap click and a delivery and asserts that no question text, answer, email, token or secret appears.

## SD8 Isolation tests (NFR14.1)

`api/test/isolation/isolation.u16.test.ts`: each new `/v1/chat-workspaces*` route as organisation B on A's link (`404`); `identities` and `notifications/*` with B's `X-Organisation-Id` on A's ids (`404`); the by-address lookup for B's address never returns A's links. `chatbot` test: an event signed with A's secret sent to B's address → `401`. Job type `notification.deliver`: the isolation test runs B's job id against A's notification (`404`, nothing sent), as the C3 rule requires. `/internal/*` on the public address → `404` (Caddy). The isolation check lists the new routes.

## Summary

- A fixed check order: limits, keys by address, then the platform's signature or token, before anything else.
- One reply router that cannot post knowledge publicly.
- Keys sealed in the database, cached briefly in memory, and only ever sent to Slack's or Microsoft's own hosts.
