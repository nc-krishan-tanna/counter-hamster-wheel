# Functional Design Questions — U12 Slack connector

U12 is the Slack connector: it reads messages in the Slack channels an Admin chose, through the standard connector contract U8 built (C4). Story: US1.3 (FR5.4, FR12.4). The Settings screens are U19; extraction into proposals is U9; answering questions inside Slack is U16.

Already settled and carried forward, not asked again:
- The connector follows C4 as built in U8 and extended in U10 and U11 (`connectors/docs/connector-contract.md`): `describeScopes`, `testConnection` (returns the provider's account id), `listChanges` with an opaque cursor and deletions, `fetchDocument`, and optional push. It makes network calls only through U8's guarded `fetch`, never logs, and never touches the database or the API.
- Credentials are fields an Admin types into Settings; U8 stores them sealed. There is no sign-in redirect in the core.
- U8 owns scheduling, the 15-minute safety check (2 minutes where push is impossible), "Sync now", health and failure rules (refused access fails at once, AC1.3.3), content hashing, de-duplication and deletions kept as marked.
- One Slack workspace belongs to one organisation; a workspace already connected elsewhere is refused (U8, `externalAccountId`).
- As for Google and Microsoft: everything in a chosen scope is read; the Admin's choice is the decision, and Settings warns them when they choose.

Checked against Slack's documentation on 2026-12-09: since May 2025, apps distributed to other companies outside the Slack Marketplace may read channel history only once a minute, 15 messages at a time. Apps a company builds for its own workspace keep the higher limits (50 or more calls a minute, up to 1,000 messages each). A bot can read a channel's history only once it is in the channel; it can join public channels itself, and must be invited to private ones.

## Q1. [Product owner] How the organisation gives the engine access to Slack

AC1.3.1 says Alex installs the Slack app. Settings can only take typed-in fields, and a self-hosted copy may have no public address. Which way should the Admin connect?

A. The Admin creates the organisation's own Slack app from a ready-made app manifest we publish (read-only scopes), installs it in their workspace and pastes its bot token into Settings. No public address needed, and an app built for the company's own workspace keeps Slack's higher reading limits
B. A shared "Context Engine" Slack app installed through Slack's sign-in-and-approve page: needs a redirect in the core (a change to U8 and U2) and a public address, and as an app not listed in the Slack Marketplace it could read only 15 messages a minute per channel
C. A person's own Slack token: reads what that person can see, and stops working when they leave
X. Other (please specify)

[Answer]: A

## Q2. [Product owner] Which conversations can be chosen

FR5.4 says messages in channels the organisation chooses, and AC1.3.2 says a channel not picked is never read. Slack also has direct messages and channels shared with other companies. What can the Admin choose?

A. Public and private channels, including channels shared with other companies; the bot joins chosen public channels itself, and must be invited to private ones. Direct messages and group direct messages are never offered
B. As A, but channels shared with other companies are never offered (they hold other companies' messages)
C. Public channels only
X. Other (please specify)

[Answer]: A

## Q3. [Product owner] What one stored document is

Each stored document becomes the source a proposal quotes and links to (AC1.6.2). Slack channels hold many short messages, some with threads of replies. For Teams channels each conversation (a message and its replies) is one document. What should one Slack document be?

A. One top-level message together with its thread of replies, as for Teams channels; the link opens that message
B. All of one channel's messages for one day, threads included, as for Teams group chats; the link opens the channel at that day
C. Every message on its own, replies included
X. Other (please specify)

[Answer]: A

## Q4. [Developer] How new and changed messages are found

Unlike Google and Microsoft, Slack cannot be asked to start sending changes through its API: instant events need the app's settings to name our public address, and they arrive for every channel the bot is in. Without events, the connector finds new messages and replies by reading recent history on each U8 check, but it cannot see an edit or deletion of an older message unless it reads that history again. Which approach?

A. No instant events: U8 checks every 2 minutes; each check reads new messages and replies, and reads the last 7 days again so edits and deletions in that week are caught. Older edits and deletions are not seen. Works on every install
B. As A, plus instant events where the install has a public address: the Admin pastes our event address into the app's settings and its signing secret into Settings, so edits and deletions arrive at once. Needs a small C4 change, because the address is set by hand rather than through the API
C. As A, but reading the last 30 days again on each check (more calls to Slack)
X. Other (please specify)

[Answer]: A

## Q5. [Product owner] Two limits of checking without instant events (follow-up to Q4)

Option A in Q4 said edits and deletions within the week are caught. Edits are, but two things are not:
- A deleted message simply disappears from Slack's history, and the connector cannot remember every message it has read (its saved position holds at most 4,000 characters), so it cannot tell which one went. Only a deleted message that had replies leaves Slack's "This message was deleted." marker, which is caught.
- New replies are found through the thread's first message, so a reply to a thread started more than 7 days earlier is missed.

What should U12 do?

A. Accept both limits for this release: a deleted message without replies stays stored as it was, and late replies to threads older than 7 days are not read. Settings' setup help says so; instant events can close both later
B. Add instant events now (Q4 option B): where the install has a public address, Slack sends edits, deletions and every reply as they happen, closing both gaps there; installs with no public address keep both limits
C. As A, but read the last 30 days again on each check, so replies to threads up to 30 days old are found (more calls to Slack, so fewer channels can be chosen)
X. Other (please specify)

[Answer]: B
