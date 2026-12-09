# Entities — U12 Slack connector

Source of truth for the shapes U12 handles. U12 is a library inside `worker` that follows the C4 connector contract U8 built and U10 and U11 extended (`connectors/docs/connector-contract.md`, `inception/contract-design/contract-summary.md` C4). It stores nothing itself: U8 keeps the connection, its scopes, the cursor, the push subscription and the documents. The shapes below are what U12 reads from and writes into those U8 fields, so they are value objects, not tables.

Inputs: `inception/units-generation/unit-of-work.md` (U12), `inception/units-generation/unit-of-work-story-map.md` (US1.3, shared with U19), `inception/user-stories/stories.md` (US1.3), `inception/requirements-analysis/requirements.md` (FR5.4, FR5.7, FR5.8, FR12.4, NFR5, NFR6), `inception/domain-design/components.md` (Ingestion: Connection, SourceDocument) and `inception/contract-design/contract-summary.md` (C4). Answers are in `functional-design-questions.md`.

```yaml
entities:
  - name: SlackManifest
    description: The registry entry U8 checks at start-up (U8 BR1.1, BR1.2).
    attributes:
      - { name: kindId, type: string, required: true, allowed: [slack] }
      - { name: displayName, type: string, required: true, allowed: ["Slack"] }
      - { name: contractVersion, type: integer, required: true, allowed: [1] }
      - { name: scopeKinds, type: "list of enum", required: true, allowed: [[channel]] }
      - { name: credentialFields, type: "list of {name, label, secret}", required: true, constraints: "exactly the two SlackCredentials fields, in that order" }
      - { name: pushMode, type: enum, required: true, allowed: [webhook] }
      - { name: pushSetup, type: enum, required: true, allowed: [manual], constraints: "Slack's manifest always sets it; the field itself is new and optional in C4 (BR5.7), absent meaning api, as for Google and Microsoft" }
    constraints:
      - "listed once in connectors/src/registry.ts; nothing else in the core changes for the kind itself (FR5.1); the two additive C4 changes are in BR5.7"
    relationships:
      - { to: SlackCredentials, cardinality: "1 to 1", direction: "manifest declares the credential fields" }

  - name: SlackCredentials
    description: What the Admin pastes into Settings from their own Slack app (Q1 A). U8 stores it sealed and passes it into every call; U12 never keeps it.
    attributes:
      - { name: botToken, type: string, required: true, constraints: "secret: true; the app's bot user OAuth token, starting 'xoxb-'; 1 to 300 characters" }
      - { name: signingSecret, type: string, required: true, constraints: "secret: true; the app's signing secret from its Basic Information page, 32 hexadecimal characters" }
    constraints:
      - "the app was created from the manifest U12 publishes and installed in exactly one workspace, with every SlackPermission granted (BR1.4)"
    relationships:
      - { to: ScopeOption, cardinality: "1 to many", direction: "the token decides which channels can be offered" }

  - name: ScopeOption
    description: One channel the Admin may choose (C4 ScopeOption, kind channel; Q2 A).
    attributes:
      - { name: scopeId, type: string, required: true, max: 400, constraints: "'channel:<channelId>'" }
      - { name: kind, type: enum, required: true, allowed: [channel] }
      - { name: label, type: string, required: true, max: 200, constraints: "'#<name>', then ' (private)' for a private channel and ' (shared with other companies)' for a channel shared through Slack Connect; cut at 200 characters" }
    constraints:
      - "public channels that are not archived, and private channels the app has been invited to; never direct messages or group direct messages (BR2.1)"
      - "describeScopes returns at most 2,000 options; at most 50 may be chosen (BR2.2)"
    relationships:
      - { to: SlackCursor, cardinality: "many to 1", direction: "the chosen channels decide what the cursor tracks" }

  - name: SlackCursor
    description: The opaque cursor U8 stores between checks (C4, at most 4,000 characters), as compact JSON.
    attributes:
      - { name: v, type: integer, required: true, allowed: [1] }
      - { name: scopesDigest, type: string, required: true, constraints: "a hash of the sorted chosen scope ids; a different digest means a full listing (BR3.1)" }
      - { name: phase, type: enum, required: true, allowed: [full, incremental] }
      - { name: since, type: timestamp, required: false, constraints: "when the last completed pass started; absent in the full phase" }
      - { name: passStartedAt, type: timestamp, required: true, constraints: "when the current pass started; becomes since when the pass completes" }
      - { name: position, type: ChannelPosition, required: false, constraints: "absent between passes" }
    constraints:
      - "always well under 4,000 characters: it never lists messages, only where the pass stopped"
      - "a cursor that does not parse, or has another version, is treated as null (full listing)"
    relationships:
      - { to: ChannelPosition, cardinality: "1 to 0..1", direction: "cursor keeps where the current pass stopped" }

  - name: ChannelPosition
    description: Where a pass stopped inside its list of chosen channels.
    attributes:
      - { name: index, type: integer, required: true, min: 0, constraints: "index into the chosen channel ids, sorted" }
      - { name: pageCursor, type: string, required: false, max: 500, constraints: "Slack's next_cursor for that channel's history; absent at the channel's start" }
    constraints: []
    relationships: []

  - name: ThreadView
    description: One stored Slack document (Q3 A) - a top-level message with its thread of replies. Built in fetchDocument.
    attributes:
      - { name: externalId, type: string, required: true, constraints: "'thread:<channelId>:<ts>', ts being the thread's first message's Slack timestamp; every message, reply or not, maps to its thread's id (BR3.7)" }
      - { name: kind, type: enum, required: true, allowed: [message] }
      - { name: title, type: string, required: true, max: 500, constraints: "'#<channel>: ' plus the top-level message's first 80 characters of plain text" }
      - { name: url, type: string, required: true, max: 2000, constraints: "Slack's permalink to the top-level message" }
      - { name: author, type: string, required: false, max: 200, constraints: "the top-level message's author name" }
      - { name: sourceTimestamp, type: timestamp, required: true, constraints: "the latest of the messages' times and edit times" }
      - { name: text, type: string, required: true, max: 5000000, constraints: "the messages oldest first, each '<author> (<time>):' then its plain text, blocks separated by a blank line (BR4.1, BR4.2)" }
    constraints:
      - "no raw bytes: attached files are named, never read (BR4.2)"
    relationships:
      - { to: ScopeOption, cardinality: "many to 1", direction: "read from one chosen channel" }

  - name: SlackSubscription
    description: What U12 returns from subscribe (BR5.1). Slack's events are set up by hand in the app's settings, so nothing is created at Slack.
    attributes:
      - { name: subscriptionId, type: string, required: true, constraints: "'slack:<teamId>'" }
      - { name: expiresAt, type: timestamp, required: false, constraints: "always null: the address in the app's settings does not expire" }
      - { name: secret, type: string, required: true, constraints: "the signing secret, so U8 stores it sealed with the push token and passes it to verifyPush" }
    constraints: []
    relationships:
      - { to: SlackEvent, cardinality: "1 to many", direction: "Slack sends events signed with the secret" }

  - name: SlackEvent
    description: One request Slack sends to the push address. Read only inside verifyPush.
    attributes:
      - { name: signature, type: string, required: true, constraints: "header X-Slack-Signature, 'v0=' plus a hexadecimal HMAC-SHA256" }
      - { name: requestTimestamp, type: integer, required: true, constraints: "header X-Slack-Request-Timestamp, Unix seconds" }
      - { name: type, type: enum, required: true, allowed: [url_verification, event_callback], constraints: "anything else is answered valid with no changes" }
      - { name: challenge, type: string, required: false, max: 200, constraints: "url_verification only" }
      - { name: teamId, type: string, required: false, constraints: "event_callback: the workspace" }
      - { name: event, type: "message event", required: false, constraints: "event_callback: type message with channel, ts, optional thread_ts and optional subtype; subtype message_changed carries message (the message as it is now, with its ts and thread_ts); subtype message_deleted carries deleted_ts and previous_message (with its ts, thread_ts and reply_count)" }
    constraints:
      - "body at most 1 MB (U8's push intake limit)"
    relationships: []

  - name: PendingPushChange
    description: U8's new per-connection store of changes an event carried, waiting for the next sync run (BR5.7). Owned by U8, not U12.
    attributes:
      - { name: connectionId, type: reference, required: true, references: Connection }
      - { name: externalId, type: string, required: true, max: 400 }
      - { name: type, type: enum, required: true, allowed: [upsert, delete] }
      - { name: scopeId, type: string, required: false, max: 400 }
      - { name: receivedAt, type: timestamp, required: true }
    constraints:
      - "unique per connectionId and externalId: a later change replaces an earlier one"
      - "at most 1,000 per connection; beyond that the oldest is dropped and counted"
      - "taken (removed) by the sync run that claims the connection, and applied in receivedAt order before listChanges"
    relationships: []
```

## Summary

- **Connecting:** one kind, `slack`, with two pasted secrets from the organisation's own Slack app: its bot token and its signing secret (Q1 A).
- **Choosing:** channels only, public and private, shared ones included and marked; never direct messages (Q2 A).
- **Tracking:** a small cursor that holds where the current pass stopped and when the last one started, never a list of messages.
- **Reading:** one document per top-level message with its thread (Q3 A).
- **Events:** one "subscription" per workspace, set up by hand in Slack, verified by the signing secret (Q5 B).
