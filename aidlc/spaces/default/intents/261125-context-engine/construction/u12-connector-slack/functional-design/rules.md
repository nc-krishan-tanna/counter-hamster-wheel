# Business Rules — U12 Slack connector

Source of truth for U12's decision logic. Answers are in `functional-design-questions.md`; shapes are in `entities.md`. Inputs: `inception/units-generation/unit-of-work.md` (U12), `inception/units-generation/unit-of-work-story-map.md` (US1.3), `inception/user-stories/stories.md` (AC1.3.1 to AC1.3.3), `inception/requirements-analysis/requirements.md` (FR5.4, FR5.7, FR5.8, FR12.4, NFR5, NFR6), `inception/domain-design/components.md` (Ingestion) and `inception/contract-design/contract-summary.md` (C4). U8 owns scheduling, storage, health, de-duplication and the per-document skip-and-count; these rules only say what U12 does inside each C4 call, plus the two additive core changes it needs (BR5.7).

```yaml
rules:
  # BR1 Connecting (US1.3, FR5.4, FR5.7)
  - id: BR1.1
    statement: U12 registers one connection kind, slack, as a webhook kind set up by hand, with channel scopes and two credential fields.
    category: policy
    applies_to: SlackManifest
    trigger: api and worker start-up (U8 BR1.1)
    logic: "manifest = { kindId slack, displayName 'Slack', contractVersion 1, scopeKinds [channel], credentialFields [ {botToken, 'Bot user OAuth token', secret true}, {signingSecret, 'Signing secret', secret true} ], pushMode webhook, pushSetup manual }; the module implements describeScopes, testConnection, listChanges, fetchDocument, subscribe, renew, unsubscribe and verifyPush"
    violation: "U8 refuses the kind at start-up with its reason (U8 BR1.2)"
    source: FR5.1, FR5.4, Q1, Q5
  - id: BR1.2
    statement: Testing the connection proves the bot token works in one workspace with every permission U12 needs, and returns the workspace id.
    category: validation
    applies_to: SlackCredentials
    trigger: testConnection (Admin creates the connection or replaces its credentials)
    logic: "IF botToken does not start with 'xoxb-' THEN refuse auth-expired 'this is not a bot token (it starts with xoxb-)'; IF signingSecret is not 32 hexadecimal characters THEN refuse auth-expired 'the signing secret should be 32 letters and digits from the app's Basic Information page'; call auth.test; IF the app is installed across an Enterprise Grid organisation rather than in one workspace THEN refuse not-supported 'install the app in one workspace'; read the granted permissions Slack reports with the answer; IF any BR1.4 permission is missing THEN refuse auth-expired 'the app is missing: <permissions>; add them and reinstall it'; return externalAccountId = the workspace (team) id"
    violation: "a ConnectorError (BR1.3); U8 saves nothing (U8 BR2.2)"
    source: AC1.3.1, AC1.3.3, FR5.7, Q1
  - id: BR1.3
    statement: When Slack refuses access, the reason the Admin sees says what to fix, in plain words, and carries no content.
    category: validation
    applies_to: testConnection, and any call
    trigger: Slack answers with an error
    logic: "invalid_auth, not_authed, token_revoked, token_expired or account_inactive THEN auth-expired 'Slack refused the bot token: it was revoked, or the app was removed from the workspace' (AC1.3.3); missing_scope THEN auth-expired 'the app is missing: <permission Slack names>'; messages name Slack's error code, permissions and channel ids only, never a message, file or person"
    violation: "auth-expired; the connection fails at once and its Admins are told (U8)"
    source: AC1.3.3, FR5.7, NFR6
  - id: BR1.4
    statement: U12 asks only for what it uses - read permissions, plus joining public channels the Admin chose.
    category: constraint
    applies_to: SlackCredentials
    trigger: every check of the granted permissions
    logic: "permissions = channels:read, groups:read, channels:history, groups:history, users:read (read permissions) and channels:join (the one permission that changes anything at Slack: the app joining a chosen public channel, BR3.6); bot events in the published app manifest = message.channels, message.groups; the manifest is published with U12 (connectors/docs) and U19's setup help links to it"
    violation: none; a missing permission fails the test (BR1.2)
    source: NFR5, Q1

  # BR2 What the Admin may choose (FR12.4, AC1.3.2)
  - id: BR2.1
    statement: Channel options are public channels and the private channels the app was invited to, shared channels included and marked; direct messages are never offered.
    category: policy
    applies_to: ScopeOption
    trigger: describeScopes
    logic: "list the workspace's conversations of types public and private channel, archived ones left out; Slack lists a private channel only when the app is in it; label per entities.md, marking private and shared channels; sort by label; return at most 2,000; direct messages and group direct messages are never requested"
    violation: "none; when the 2,000 limit cuts the list, U19 says so"
    source: AC1.3.2, FR12.4, Q2
  - id: BR2.2
    statement: At most 50 channels can be chosen, so the history reads of a check use about half of Slack's allowance and leave room for extra pages, joins and retries.
    category: constraint
    applies_to: ScopeSelection
    trigger: listChanges and subscribe
    logic: "IF more than 50 channel scopes are chosen THEN throw not-supported 'choose at most 50 Slack channels'; budget: Slack limits each method separately per workspace, about 50 history reads a minute for an internal app; 50 channels read once every 2 minutes is about 25 a minute, leaving the rest for a channel's second page (more than 1,000 messages in 7 days) and repeats after a rate limit; thread reads (fetchDocument), user lookups and joins use other methods' own allowances; a pass need not finish in one listChanges call: it carries on across pages within U8's run (BR3.4), and a rate-limited call waits as BR6.1 says"
    violation: "not-supported; U8 shows the reason and the check fails until the choice is cut"
    source: FR12.4, NFR6, Q4
  - id: BR2.3
    statement: Settings warns that every message in a chosen channel is read, that a shared channel holds other companies' messages, and that the app joins a chosen public channel (Slack shows that it joined); a private channel appears only after the app is invited to it.
    category: policy
    applies_to: U19 scope picker
    trigger: the Admin picks channels
    logic: "U19 shows the four lines; U12 supplies the labels that mark private and shared channels"
    violation: none
    source: FR12.4, Q2

  # BR3 Listing changes (AC1.3.1, AC1.3.2)
  - id: BR3.1
    statement: A null, unreadable or stale cursor starts a full listing of the last 30 days of every chosen channel.
    category: policy
    applies_to: SlackCursor
    trigger: listChanges
    logic: "the cursor is stale when it does not parse, has another version, its scopesDigest differs from the chosen scopes, or its since is more than 30 days ago; IF cursor is null or stale THEN phase = full, passStartedAt = now, window start = now minus 30 days; each message in the window -> upsert its thread id (BR3.7) with scopeId channel:<channelId>; when every channel is done, phase = incremental and since = passStartedAt"
    violation: none
    source: AC1.3.1, Q4
  - id: BR3.2
    statement: Each later check reads at least the last 7 days of every chosen channel, back to the last pass after an outage, and reports each thread that is new, edited, or has replies since the last pass.
    category: policy
    applies_to: SlackCursor
    trigger: listChanges (every U8 check, every 2 minutes)
    logic: "passStartedAt = now; cutoff = since minus 10 minutes; window start = the earlier of now minus 7 days and cutoff (never more than 30 days back, BR3.1), so a check after a long outage still reads everything since the last pass; for each chosen channel, read its history from window start; for each message in it: IF its time, its edit time or its latest reply time is after cutoff THEN upsert its thread id (BR3.7); a first message Slack shows as deleted with replies left counts by its latest reply time; channels not chosen are never read (AC1.3.2); when every channel is done, since = passStartedAt"
    violation: none
    source: AC1.3.1, AC1.3.2, Q4
  - id: BR3.3
    statement: Only people's and apps' messages count; Slack's system messages do not.
    category: policy
    applies_to: listChanges and verifyPush
    trigger: a message with a subtype
    logic: "ignore subtypes channel_join, channel_leave, channel_topic, channel_purpose, channel_name, channel_archive, channel_unarchive, pinned_item, unpinned_item and other channel_* or group_* notices; count ordinary messages, bot_message, thread_broadcast, file_share and me_message"
    violation: none
    source: FR5.4
  - id: BR3.4
    statement: A listing page stops at pageSize changes or 45 seconds and resumes where it stopped.
    category: constraint
    applies_to: ChannelPosition
    trigger: listChanges
    logic: "stop when pageSize changes are gathered or 45 seconds have passed; return hasMore true and the cursor with position = { index of the channel, Slack's next_cursor in it }; the next call carries on from there; a pass that runs longer than the 2-minute interval simply continues: U8 never runs two syncs of one connection at once, and the next check resumes from position rather than starting a new pass; a rate-limited or failed call returns no page, so the stored cursor keeps the position of the last returned page and the pass resumes there"
    violation: none
    source: NFR6, C4 operation time limits
  - id: BR3.5
    statement: A chosen channel that vanished, was archived, or that the app cannot read fails the check, naming it.
    category: validation
    applies_to: ScopeSelection
    trigger: reading a chosen channel
    logic: "channel_not_found or is_archived THEN not-supported 'the Slack channel <id> no longer exists or was archived'; a private channel the app is not in THEN not-supported 'invite the app to the private channel <id>'"
    violation: "not-supported; U8 counts it as a passing failure and shows the reason"
    source: FR5.7, Q2
  - id: BR3.6
    statement: The app joins a chosen public channel by itself before reading it.
    category: policy
    applies_to: ScopeSelection
    trigger: reading a chosen public channel the app is not in
    logic: "in listChanges and fetchDocument alike: IF Slack answers not_in_channel for a public channel THEN join it (conversations.join) and read again once; IF joining fails THEN not-supported naming the channel and Slack's error; a private channel the app is not in follows BR3.5"
    violation: not-supported (BR3.5)
    source: AC1.3.1, Q2
  - id: BR3.7
    statement: Every message maps to exactly one document id, its thread's, whether found by a check or by an event.
    category: calculation
    applies_to: ThreadView.externalId
    trigger: listChanges and verifyPush
    logic: "IF the message has a thread_ts different from its own ts (a reply, including a reply also sent to the channel) THEN thread:<channelId>:<thread_ts>; ELSE thread:<channelId>:<ts>"
    violation: none
    source: AC1.3.1, Q3

  # BR4 Reading a document (Q3 A)
  - id: BR4.1
    statement: A thread document is the top-level message and all its replies, oldest first, each as '<author> (<time>):' and its plain text.
    category: calculation
    applies_to: ThreadView
    trigger: fetchDocument with a thread: id
    logic: "read the thread's replies (all pages); drop system messages (BR3.3) and Slack's 'This message was deleted.' placeholder; author = the person's display name, else real name, else the app's name, read once per person per call; time in ISO 8601 UTC; join blocks with a blank line"
    violation: none
    source: AC1.3.1, AC1.6.2, Q3
  - id: BR4.2
    statement: Slack's markup becomes plain text that keeps names and links readable.
    category: calculation
    applies_to: ThreadView.text
    trigger: building each block
    logic: "<@U..> -> @<name>; <#C..|name> -> #name; <!here>, <!channel>, <!everyone> -> @here, @channel, @everyone; <url|label> -> 'label (url)'; <url> -> url; &amp; &lt; &gt; decoded; *bold*, _italic_, ~strike~ and backticks kept as written; each attached file adds a line '[file: <name>]' and its contents are never read"
    violation: none
    source: FR5.4
  - id: BR4.3
    statement: The document's title, link, author and time come from Slack, cut to C4's limits.
    category: calculation
    applies_to: ThreadView
    trigger: fetchDocument
    logic: "title = '#<channel>: ' + first 80 characters of the top-level message's plain text; url = Slack's permalink to the top-level message; author = its author; sourceTimestamp = the latest message or edit time; kind message; text over 5,000,000 characters is cut at a block boundary"
    violation: "U8 skips a document that still breaks C4 as contract-violation"
    source: AC1.6.2, C4
  - id: BR4.4
    statement: A thread that no longer exists, or whose messages were all deleted, cannot be fetched.
    category: validation
    applies_to: fetchDocument
    trigger: thread_not_found, channel_not_found, or nothing left after BR4.1
    logic: "throw not-supported 'the conversation no longer exists'"
    violation: "U8 skips and counts it"
    source: FR5.4

  # BR5 Instant events (Q5 B)
  - id: BR5.1
    statement: Subscribing creates nothing at Slack; it hands U8 the signing secret so Slack's events can be checked.
    category: policy
    applies_to: SlackSubscription
    trigger: subscribe (the install has a public address)
    logic: "check the chosen scopes (BR2.2); call auth.test; return { subscriptionId 'slack:<teamId>', expiresAt null, secret signingSecret }; U19 then shows the Admin the push address to paste into the app's Event Subscriptions page (BR5.7)"
    violation: "a ConnectorError from auth.test (BR1.3)"
    source: Q5
  - id: BR5.2
    statement: An event is accepted only when its signature matches the signing secret and it is at most 5 minutes old.
    category: authorization
    applies_to: SlackEvent
    trigger: verifyPush
    logic: "header names are read in lower case, as U8 passes them (x-slack-signature, x-slack-request-timestamp); IF secret is empty THEN valid false; IF the timestamp header is missing or more than 300 seconds from now THEN valid false; expected = 'v0=' + hex HMAC-SHA256(secret, 'v0:' + timestamp + ':' + raw body); IF expected does not equal the signature header in a constant-time comparison THEN valid false"
    violation: "valid false; U8 refuses the request and queues nothing"
    source: NFR5, Q5
  - id: BR5.3
    statement: Slack's address check is answered with its challenge.
    category: policy
    applies_to: SlackEvent
    trigger: verifyPush with type url_verification and a valid signature
    logic: "return { valid true, challengeResponse { status 200, contentType text/plain, body challenge }, changes [] }"
    violation: "an unsigned check gets valid false, so the Admin sees Slack refuse the address until the signing secret in Settings is right"
    source: Q5
  - id: BR5.4
    statement: Each signed message event names the one thread it changed, as an upsert or a delete in its channel.
    category: calculation
    applies_to: SlackEvent
    trigger: verifyPush with type event_callback and a valid signature
    logic: "a system message (BR3.3) -> no change; message_deleted: the deleted message is previous_message (its ts is deleted_ts) - IF it was a reply THEN upsert its thread (BR3.7); IF it was a first message with replies (previous_message.reply_count above 0) THEN upsert its thread, which keeps the replies as a check does (BR3.2, BR4.1); ELSE delete thread:<channel>:<deleted_ts>; message_changed (including Slack turning a first message into its deleted placeholder) -> upsert the thread of the changed message (BR3.7); any other message -> upsert its thread (BR3.7); every change carries scopeId channel:<channel>; U8 keeps only changes whose scopeId is a chosen scope (AC1.3.2)"
    violation: none
    source: AC1.3.1, AC1.3.2, Q5
  - id: BR5.5
    statement: Renewing and unsubscribing change nothing at Slack.
    category: policy
    applies_to: SlackSubscription
    trigger: renew, unsubscribe
    logic: "renew returns { expiresAt null }; unsubscribe returns; once U8 deletes the push token, events to the old address are refused; U19's help tells the Admin to clear the address in the app's settings when they remove the connection"
    violation: none
    source: Q5
  - id: BR5.6
    statement: Checks stay every 2 minutes for Slack even when events are on, because U8 cannot tell whether the Admin pasted the address.
    category: policy
    applies_to: U8 scheduling
    trigger: a connection of a kind with pushSetup manual
    logic: "U8 keeps the 2-minute check whatever the push state; events only add speed and the deletions and late replies a check cannot see"
    violation: none
    source: Q4, Q5
  - id: BR5.7
    statement: Two additive C4 changes let a hand-set-up push work and let an event say exactly what changed.
    category: constraint
    applies_to: C4 contract, U8
    trigger: U12's Code Generation
    logic: "(1) the manifest gains optional pushSetup api or manual (absent = api); for manual, U8 shows the push address to the Admin and follows BR5.6; (2) PushVerification gains optional changes (at most 100, each a C4 Change); U8's push intake keeps those whose scopeId is chosen and saves them in a new per-connection store of pending push changes (one row per externalId, the latest change winning; at most 1,000 per connection, the oldest dropped and counted in a metric beyond that), in the same transaction that requests a sync as today; the push intake saves the rows even when no new job is queued because a sync is already requested or running; a sync run reads the pending rows received before it claimed the run, applies them in arrival order before calling listChanges (a delete marks the document deleted; an upsert is fetched), and removes exactly those rows only when the run finishes without a failure; a failed run leaves them for the next run, and rows received after the claim wait for the next run, which the sync request already queued; connectors that return no changes take today's path unchanged, with no read of the store"
    violation: none
    source: Q5, FR5.1

  # BR6 Calls
  - id: BR6.1
    statement: Slack's answers map to C4 error codes.
    category: validation
    applies_to: every call
    trigger: Slack answers ok false, or with an HTTP error
    logic: "BR1.3 errors -> auth-expired; HTTP 429 or ratelimited -> rate-limited with Slack's Retry-After, else 60 seconds; HTTP 5xx, fatal_error, internal_error, service_unavailable or request_timeout -> unavailable; the call context's signal -> timeout; BR3.5 errors -> not-supported naming the channel; any other error -> unavailable naming Slack's code"
    violation: none
    source: FR5.7, FR5.8, AC1.3.3
  - id: BR6.2
    statement: U12 calls Slack only through the call context's fetch, only at slack.com, changes nothing at Slack but joining chosen public channels, and keeps nothing.
    category: constraint
    applies_to: every call
    trigger: every call
    logic: "requests go to https://slack.com/api/ only, with the bot token in the Authorization header; follows Slack's next_cursor only; the only call that changes anything at Slack is joining a chosen public channel (BR3.6); writes nowhere else, logs nothing, keeps nothing between calls but the cursor U8 stores"
    violation: none
    source: NFR5, NFR6
  - id: BR6.3
    statement: Where the install has no public address, two limits remain, and Settings says so.
    category: policy
    applies_to: U19 setup help
    trigger: a Slack connection without instant events
    logic: "a deleted message with no replies stays stored as it was; a reply to a thread started more than 7 days earlier is not read; an edit or deletion of a reply is not seen until the thread is next read for another reason (an edited reply does not change its first message's latest reply time); with events all three are caught"
    violation: none
    source: Q4, Q5
```

## Rules summary

| Group | Rules | In short |
|---|---|---|
| Connecting | BR1.1 to BR1.4 | One `slack` kind; the organisation's own app's bot token and signing secret; six read permissions checked at the test; plain refusal reasons |
| Choosing | BR2.1 to BR2.3 | Public, invited private and shared channels, marked; never direct messages; at most 50 chosen |
| Listing | BR3.1 to BR3.7 | 30 days at first, then the last 7 days (or back to the last pass) on each 2-minute check; system messages ignored; pages resume; a vanished channel fails the check; public channels joined automatically; every message maps to its thread's one id |
| Reading | BR4.1 to BR4.4 | One document per top-level message and its thread, in plain text with names and links kept; files named, never read |
| Events | BR5.1 to BR5.7 | Set up by hand in Slack; signed and at most 5 minutes old; each event names the thread it changed; checks stay every 2 minutes; two additive C4 changes |
| Calls | BR6.1 to BR6.3 | C4 error codes; Slack only, through `ctx.fetch`; the limits without events |
