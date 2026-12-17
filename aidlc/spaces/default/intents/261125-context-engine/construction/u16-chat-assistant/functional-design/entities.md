# Entities — u16-chat-assistant

Upstream: `inception/domain-design/components.md` (ChatAssistant, IdentityAccess), `inception/contract-design/contract-summary.md` (C1, C3, C6), `inception/user-stories/stories.md` (US4.2 to US4.6, AC5.2.1), `functional-design-questions.md` (Q1 to Q4).

U16 owns no new aggregate. It adds fields to two IdentityAccess entities that U2 owns and one field to a Notifications entity that U7 owns. The `chatbot` container itself stores nothing (C1: it reaches data only through the `api`).

## ChatWorkspaceLink (U2, extended)

One Slack workspace or Microsoft 365 tenant linked to exactly one organisation (ADR-010).

| Field | Type | Notes |
|---|---|---|
| `chat_workspace_link_id`, `organisation_id`, `platform`, `external_workspace_id`, `linked_by`, `linked_at` | existing | unchanged |
| `sealed_credentials` | sealed JSON, nullable | New. The bot app's keys, sealed with the keyring like connection credentials (U8). Slack: `{ botToken, signingSecret }`. Teams: `{ appId, appPassword }` (the tenant is the link's `external_workspace_id`). Never returned by any route, never logged. A link without keys answers nothing. |
| `display_name` | text, nullable | New. Slack: the workspace name from `auth.test`. Teams: the name the Admin gives (default "Microsoft Teams"), since a token request returns none. |
| `status` | `active` \| `failing` | New, default `active`. `failing` when the platform last refused the keys (BR5.3). |

Unique `(platform, external_workspace_id)` across all organisations (existing).

## ChatIdentityLink (U2, extended)

One chat user in a linked workspace, matched to a person by work email at each request (BR4.3 to BR4.6).

| Field | Type | Notes |
|---|---|---|
| existing fields | | unchanged |
| `dm_reference` | JSON, nullable | New. What the platform needs to send this person a direct message later: Teams `{ serviceUrl, conversationId }`; Slack `{ channelId }`. Written by the `chatbot` only from a verified event: a direct message to the bot, or a one-to-one conversation it opened to answer a channel question (BR1.5, BR5.7). |

## NotificationPreference (U7, extended)

| Field | Type | Notes |
|---|---|---|
| `chat` | boolean, default `true` | New, beside `email`. Delivered only when the person has a ChatIdentityLink with a `dm_reference` (BR6.1). |

## Notification (U7, extended)

| Field | Type | Notes |
|---|---|---|
| `chat_delivered_at` | timestamp, nullable | New. Set when the bot has sent the direct message (BR6.3), so a retried job does not send it again. |
| `kind` | enum | Gains `chat-app-failing`, with subject type `chat-workspace` (BR5.3). |

## Values the `chatbot` handles but never stores

- **ChatQuestion**: platform, workspace id, user id, channel or direct message, thread, text (1 to 1,500 characters after removing the mention, BR1.2).
- **ChatReply**: the two-step reply (BR2.1) rendered for the platform: Slack Block Kit, Teams Adaptive Card. Built from C1 responses only.

## Summary

- No new table. Three new fields on ChatWorkspaceLink (`sealed_credentials`, `display_name`, `status`), one on ChatIdentityLink (`dm_reference`), one on NotificationPreference (`chat`) and one on Notification (`chat_delivered_at`), plus the notification kind `chat-app-failing`, in one migration.
- The `chatbot` container keeps no database and no copy of answers; it holds an organisation's keys in memory for at most 5 minutes, only after receiving an event on that organisation's address (BR5.2).
