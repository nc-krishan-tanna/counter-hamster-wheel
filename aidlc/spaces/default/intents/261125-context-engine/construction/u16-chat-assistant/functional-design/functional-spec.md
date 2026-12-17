# Functional Specification — u16-chat-assistant

Upstream: `inception/units-generation/unit-of-work.md` (U16), `inception/user-stories/stories.md` (US4.2, US4.3, US4.4, US4.5, US4.6; AC5.2.1 for chat reminders), `inception/requirements-analysis/requirements.md` (FR8.1 to FR8.3 answers in chat, FR11.5 chat identity, FR7.4, NFR2, NFR5), `inception/domain-design/components.md` (ChatAssistant: a thin adapter over KnowledgeQuery and IdentityAccess), `inception/contract-design/contract-summary.md` (C1, C3, C6), `inception/refined-mockups/mockups.md` (S11, S13), `functional-design-questions.md` (Q1 to Q4). Rules in `rules.md`, fields in `entities.md`.

## Scope

**In:**
- A new `chatbot` container (TypeScript) receiving Slack events and Teams activities (C6), answering questions through the `api` as the matched person (C1).
- Gap offers by button (US4.4).
- Chat identity refresh through a new internal route (U2's `recordChatIdentity`, until now not on HTTP).
- Settings → Chat apps for Admins: connect, replace keys, remove (Q3).
- Chat notifications: the `notification.deliver` job (C3, reserved for U16), the `chat` switch per kind, and the Chat column in Settings → Notifications (Q4).
- A Slack app description (manifest) and a Teams app package description in `deploy/chat/`, with setup steps in `deploy/README.md`.

**Out:**
- Web Ask conversations and drafts in chat (U14 decision: web only).
- Any knowledge stored in the `chatbot`.
- Slack Enterprise Grid org-wide installs and Teams group chats: the bot answers direct messages and channel mentions only.

## Decisions from the questions

| Q | Answer | Effect |
|---|---|---|
| Q1 | A: direct messages and @mentions | BR1.1 |
| Q2 | A: only the asker sees channel answers | BR1.5: Slack ephemeral replies in the thread; Teams by direct message plus a neutral thread note |
| Q3 | A: the Admin's own app, keys pasted in Settings | BR5.1 to BR5.4; same pattern as the Slack connection (U12); works for self-hosted and hosted |
| Q4 | A: chat notifications included | BR6.1 to BR6.5 |

## Workflows

### WF1 Sam asks in a direct message

1. Slack (or Teams) sends the event to `https://<organisation address>/chat/slack/events` (or `/chat/teams/messages`). Caddy routes these two paths to `chatbot`.
2. `chatbot` gets the organisation and its keys from the address the event arrived on (BR5.2), checks the signature or token and that the event's workspace is one of that organisation's links (BR5.5), and acknowledges at once (Slack needs an answer within 3 s). Step 1 then runs inside its 4.5 s budget (BR2.7).
3. It refreshes the identity (BR4.2).
4. Step 1: `GET /v1/query/search?q=<question>&limit=3` and, for the top result, `GET /v1/items/{itemId}` for its text; it posts the "Closest approved item" reply (BR2.1, BR2.3).
5. Step 2: `POST /v1/query/answers { question }`; it posts the AI answer, or "None of these answers it" with the gap offer.
6. Every `api` call goes to the internal address with the chatbot's system token, `X-Organisation-Id` and `X-Acting-Chat-Identity: <platform>:<workspace>:<user>` (C1, existing).

### WF2 Sam mentions the bot in a channel

As WF1, except the replies follow BR1.5: Slack ephemeral messages in the question's thread (a direct message when that fails); Teams a direct message in a one-to-one conversation the bot creates with Sam, and one neutral note in the thread.

### WF3 Nothing matches

Search finds nothing (BR2.2) or step 2 says `no-match`: the reply offers "Raise a gap" and "No thanks". Sam clicks "Raise a gap": the platform sends the click to the same address; `chatbot` checks it as in WF1 step 2, checks the clicker is the asker (BR3.4), calls `POST /v1/gap-requests` as Sam and replaces the buttons (BR3.2) through the click's `response_url` (Slack) or by updating the card (Teams). It appears for Approvers as an unowned item request (U6, AC4.4.2).

### WF4 An unknown or deactivated user asks

`api` answers `403` to the first acting call; the bot replies "I can't match your account. Ask an Admin to invite your work email." (BR4.3).

### WF5 The engine is unreachable

Any `api` failure in step 1 gives "I can't answer right now. Please try again in a few minutes." (BR2.6). When `chatbot` cannot reach the `api` to look up the workspace's keys (and holds none in memory), it cannot check the event, so it answers `503` and sends no reply; Slack retries, and a later retry is answered once the `api` is back (BR1.3 drops the duplicates). The platform-side outage message for this case is "the app did not respond", outside our control.

### WF6 Alex connects Slack

1. Alex creates a Slack app from `deploy/chat/slack-app-manifest.yaml` (scopes, events and the interactivity URL filled in, with their organisation address to put in). Slack tries the events URL at once and reports it unverified, because no keys are stored yet; the steps say this is expected. Alex installs the app to the workspace and copies the bot token and signing secret.
2. Settings → Chat apps → Connect Slack → paste both → Save.
3. `POST /v1/chat-workspaces { platform: slack, credentials }`: the `api` calls `auth.test`, reads the workspace id and name, refuses a workspace linked elsewhere (`409`), seals the keys and links the workspace (BR5.1). The answer shows the workspace name and the last step.
4. Last step, shown in Settings: in the Slack app's Event Subscriptions, press Retry; the URL check now passes (BR5.5).
5. Teams: Alex registers a single-tenant bot from `deploy/chat/teams-app/` (the steps name the messaging endpoint `https://<organisation address>/chat/teams/messages`), pastes the app id, password and tenant id, and installs the app package to the teams and people who should use it. The `api` checks them with a token request (BR5.1).

### WF7 A stale reminder reaches Priya in Slack

1. U7's daily check notifies Priya (`item-stale`). Her `chat` switch is on and she has messaged the bot before, so `notify` also publishes `notification.deliver` (BR6.2).
2. The worker's handler calls `chatbot`'s internal `POST /internal/deliveries { notificationId, organisationId }` with the worker's system token and waits for the answer.
3. `chatbot` reads `GET /internal/chat/notifications/{notificationId}`, sends the direct message, records it as delivered and answers `200` (BR6.3). `503` or no answer makes the job retry (BR6.4).

## Reply wording (S13)

```
Closest approved item
"Discounts above 15% need finance approval."
Owner: Priya - reviewed 12 days ago - [Open in Context Engine]

AI-written answer
Discounts over 15% need sign-off from finance before you quote them.
Sources: Discount policy (Priya) [Open]

(stale)    Note: last reviewed 120 days ago; it may be out of date.
(no match) Nothing approved matches.  [Raise a gap]  [No thanks]
(unknown)  I can't match your account. Ask an Admin to invite your work email.
(down)     I can't answer right now. Please try again in a few minutes.
(channel, Teams) I've sent you the answer in a direct message.
```

## Contract changes (additive)

**C1 (`/v1`, Admin, tag `identity`):**
- `POST /chat-workspaces` body becomes `{ platform, credentials }`. Slack credentials: `{ botToken, signingSecret }`. Teams: `{ appId, appPassword, tenantId, displayName? }`. The Slack workspace id is read from the platform, no longer typed. `201 { chatWorkspace }` (`200` when this organisation already had the link, BR5.1); `422 validation-failed` naming the refused key; `409 connection-conflict`. Breaking for the old body, which had no client outside U2's own tests (updated in U16; recorded in `breaking-ignore.txt` with this reason).
- `GET /chat-workspaces`: `{ chatWorkspaces: [{ chatWorkspaceId, platform, displayName, status, linkedAt, credentialFieldsSet }] }`, never a key.
- `PUT /chat-workspaces/{chatWorkspaceId}/credentials`: new keys, rechecked; they must belong to the same workspace (`422` otherwise).
- `DELETE /chat-workspaces/{chatWorkspaceId}`: `204` (BR5.4).

**C1 (`/v1`, signed-in people, tag `notifications`):** the preferences gain `chat` per kind, and `chatAvailable` (the person has a chat link with a direct-message reference).

**C1 internal address only (chatbot system token):**
- `GET /internal/chat/organisations/by-address/{address}?platform=slack|teams`: runs as `ce_system` (contract: lookups before the organisation is known) and answers `{ organisationId, status, links: [{ chatWorkspaceId, externalWorkspaceId, credentials }] }` (for Teams, `externalWorkspaceId` is the tenant id; the bot token travels with the signing secret because the same answer serves replying), or one `404` for an unknown address and for no links alike. The only route that returns keys, and only to the chatbot token on the internal address (BR5.2).
- `POST /internal/chat/identities` (with `X-Organisation-Id`): `{ platform, externalWorkspaceId, externalUserId, email?, dmReference? }` → `{ needsRefresh }` (U2's `recordChatIdentity`, extended to store the reference).
- `GET /internal/chat/notifications/{notificationId}` (with `X-Organisation-Id`): `{ platform, externalWorkspaceId, externalUserId, dmReference, text, url }`, or `404` when the person is inactive or unlinked (BR6.5).
- `POST /internal/chat/notifications/{notificationId}/chat-delivered` (with `X-Organisation-Id`): records the delivery; `GET` above then answers `409 already-sent` (BR6.3).
- `POST /internal/chat/workspaces/{chatWorkspaceId}/health` (with `X-Organisation-Id`): `{ status: active | failing }` (BR4.1, BR5.3); turning `failing` notifies Admins with `chat-app-failing`.

**C3:** `notification.deliver { notificationId }`, key `chat:<notificationId>`, 3 attempts, published by `notify`, consumed by the worker, which calls the `chatbot`.

**C6 (U16 owns):** `POST /chat/slack/events` (Events API and the URL check), `POST /chat/slack/interactions` (button clicks), `POST /chat/teams/messages` (Bot Framework activities and card actions), on every organisation address, routed by Caddy to `chatbot`. Each has an isolation test: an event signed for organisation A's workspace sent to B's address is ignored.

**`chatbot` internal (private network, worker system token):** `POST /internal/deliveries { organisationId, notificationId }` → `200 { result: sent | already-sent }`, `410`, or `503` (BR6.3). Synchronous, so the job queue's retries cover a failed send.

## Acceptance criteria

| AC | Met by |
|---|---|
| AC4.2.1 Slack reply quotes the rule, owner, link, within 5 s | BR2.1 step 1, WF1 |
| AC4.2.2 only items the role can see | BR2.5, BR4.3 |
| AC4.2.3 engine unreachable → cannot answer now | BR2.6, WF5 |
| AC4.3.1 Teams reply with owner and link | BR2.1, WF1 |
| AC4.3.2 Slack and Teams answers match | BR2.4 |
| AC4.3.3 Teams, engine unreachable | BR2.6 |
| AC4.4.1 no match → says so, offers a gap | BR2.2, BR3.1, WF3 |
| AC4.4.2 accepted gap appears for Approvers | BR3.2 (U6 builds the request list) |
| AC4.4.3 declined → nothing created | BR3.3 |
| AC4.5.1 stale answer says when last reviewed | BR2.3 |
| AC4.5.2 fresh → no warning | BR2.3 |
| AC4.6.1 matched user, answers within role | BR4.2, BR4.3 |
| AC4.6.2 unmatched → told to get an account, no knowledge | BR4.3, BR4.4 |
| AC4.6.3 deactivated → no knowledge | BR4.3 |
| AC5.2.1 (chat part) stale reminder by chat | Partly: BR6.1 to BR6.3, WF7, for people who have used the bot; others keep web-app and email reminders (BR6.1 says why). U7 owns AC5.2.1; it is not in this unit's traceability. |

AC4.5.3 (MCP stale status) belongs to U15 and is already met there.

## Summary

- New `chatbot` container, routed by Caddy on `/chat/*`; it stores nothing and calls the `api` as the matched person.
- Two-step replies; channel replies private to the asker; gap offers by button.
- Admins paste their own Slack or Teams app keys; the `api` checks them and finds the workspace.
- Chat notifications by direct message through the reserved `notification.deliver` job.
- One migration (six new fields and one notification kind), four new Admin routes, five internal `api` routes, one `chatbot` internal route, three webhook paths.
