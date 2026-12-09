# Business Rules — U11 Microsoft 365 connector

Source of truth for U11's decision logic. Answers are in `functional-design-questions.md`; shapes are in `entities.md`. Inputs: `inception/units-generation/unit-of-work.md` (U11), `inception/units-generation/unit-of-work-story-map.md` (US1.2), `inception/user-stories/stories.md` (AC1.2.1 to AC1.2.3), `inception/requirements-analysis/requirements.md` (FR5.3, FR5.7, FR5.8, FR12.2, FR12.4, NFR5, NFR6), `inception/domain-design/components.md` (Ingestion) and `inception/contract-design/contract-summary.md` (C4). U8 owns scheduling, storage, health, de-duplication, the sensitive-content policy and the per-document skip-and-count; these rules only say what U11 does inside each C4 call, plus the two additive core changes it needs (BR4.1, BR5.6).

```yaml
rules:
  # BR1 Connecting (US1.2, FR5.3, FR5.7)
  - id: BR1.1
    statement: U11 registers one connection kind, microsoft-365, as a webhook kind with folder, channel and meeting scopes and three credential fields.
    category: policy
    applies_to: MicrosoftManifest
    trigger: api and worker start-up (U8 BR1.1)
    logic: "manifest = { kindId microsoft-365, displayName 'Microsoft 365', contractVersion 1, scopeKinds [folder, channel, meeting], credentialFields [ {tenantId, 'Directory (tenant) ID', secret false}, {clientId, 'Application (client) ID', secret false}, {clientSecret, 'Client secret', secret true} ], pushMode webhook }; the module implements describeScopes, testConnection, listChanges, fetchDocument, subscribe, renew, unsubscribe and verifyPush"
    violation: "U8 refuses the kind at start-up with its reason (U8 BR1.2)"
    source: FR5.1, FR5.3, Q1
  - id: BR1.2
    statement: Testing the connection proves the client secret works, admin consent covers every permission U11 needs, and returns the tenant id.
    category: validation
    applies_to: MicrosoftCredentials
    trigger: testConnection (Admin creates the connection or replaces its credentials)
    logic: "IF tenantId or clientId is not a GUID THEN refuse auth-expired naming the field; mint an app-only Graph token for the tenant (BR6.3); read the permissions the token carries; IF any BR1.4 permission is missing THEN refuse auth-expired 'admin consent is missing for: <missing permissions>'; read one page of users to prove Graph answers; return externalAccountId = tenantId"
    violation: "a ConnectorError (BR1.3); U8 saves nothing (U8 BR2.2)"
    source: AC1.2.1, AC1.2.3, FR5.7, Q1
  - id: BR1.3
    statement: When Microsoft refuses access, the reason the Admin sees says what to fix, in plain words, and carries no content.
    category: validation
    applies_to: testConnection, and any call
    trigger: Microsoft refuses a token or a request
    logic: "token answer naming an unknown tenant THEN auth-expired 'Microsoft does not know this tenant id'; unknown application THEN auth-expired 'this client id is not an app in the tenant'; invalid or expired client secret THEN auth-expired 'the client secret was refused or has expired'; a permission missing from the token THEN auth-expired 'admin consent is missing for: <list>' (consent withdrawn after connecting lands here too, AC1.2.3); every organiser's transcripts refused with 403 THEN not-supported 'the Teams application access policy does not allow this app to read meetings'; messages name permissions, codes and ids only, never a file, message or meeting name"
    violation: "auth-expired; the connection fails at once and its Admins are told (U8)"
    source: AC1.2.3, FR5.7, NFR6
  - id: BR1.4
    statement: U11 asks only for read-only application permissions, and only for what it uses.
    category: constraint
    applies_to: GraphAccessToken
    trigger: every token
    logic: "permissions = Sites.Read.All, Files.Read.All, Team.ReadBasic.All, Channel.ReadBasic.All, ChannelMessage.Read.All, Chat.Read.All, OnlineMeetings.Read.All, OnlineMeetingTranscript.Read.All, User.Read.All, GroupMember.Read.All; the same list is shown in the BR1.3 message and in the setup help U19 shows, with the two extra Microsoft steps: the Teams application access policy for meetings, and Microsoft's approval for app access to Teams messages where it applies"
    violation: none; a missing permission fails the test (BR1.2)
    source: NFR5, Q1

  # BR2 What the Admin may choose (FR12.4, AC1.2.2)
  - id: BR2.1
    statement: Folder options are SharePoint sites, their document libraries, folders inside them up to three levels down, and each active person's OneDrive and its top-level folders.
    category: policy
    applies_to: ScopeOption (kind folder)
    trigger: describeScopes
    logic: "list sites (site:<id>), each site's document libraries (library:<driveId>) and their folders up to three levels below the library root (folder:<driveId>:<itemId>, label its path); then active users' OneDrives (onedrive:<driveId>) and their top-level folders; sort by label within sites then OneDrives; return at most 2,000 folder options; a deeper folder is covered by choosing a parent (BR2.4)"
    violation: "none; when the 2,000 limit cuts the list, U19 says only the first 2,000 are shown and that choosing a site or library covers everything in it"
    source: FR12.4, Q2
  - id: BR2.2
    statement: Channel options are every channel of every team (standard, private and shared) and the group chats that have a topic or at least three members; one-to-one chats are never offered.
    category: policy
    applies_to: ScopeOption (kind channel)
    trigger: describeScopes
    logic: "list teams and their channels (channel:<teamId>:<channelId>, label '<team> / <channel>'); then, going through active users, the group chats they are in (chat:<chatId>), each once; chatType oneOnOne and meeting chats are left out; return at most 2,000 channel options, channels first; stop collecting group chats after 20 seconds"
    violation: "none; when the list is cut, U19 says only the first 2,000 are shown"
    source: FR5.3, FR12.4, AC1.2.2, Q3
  - id: BR2.3
    statement: Meeting options are groups, people, and channels whose meetings' transcripts are read.
    category: policy
    applies_to: ScopeOption (kind meeting)
    trigger: describeScopes
    logic: "list groups (group:<groupId>), active users (person:<userId>), then team channels (channelmeetings:<teamId>:<channelId>); return at most 2,000 meeting options in that order"
    violation: "none; when the list is cut, U19 says only the first 2,000 are shown and suggests a group, which covers all its members (BR3.9)"
    source: FR12.4, Q5
  - id: BR2.4
    statement: Choosing a site, library, OneDrive or folder includes everything under it at any depth.
    category: constraint
    applies_to: folder-kind scopes
    trigger: listChanges
    logic: "site and library and onedrive scopes include every file in their drives; a file belongs to folder scope F IF F is its parent or an ancestor, up to 50 levels, found by walking parentId (parents already seen in this call are remembered for the rest of the call)"
    violation: none; a file deeper than 50 levels is treated as outside the scope
    source: AC1.2.2, Q2
  - id: BR2.5
    statement: Only files under a chosen scope are listed; folders, OneNote notebooks and other packages are never listed.
    category: constraint
    applies_to: listChanges
    trigger: each drive item seen
    logic: "IF the item is a folder or a package THEN skip it; IF it belongs to no chosen scope (BR2.4) THEN do not report it as an upsert; a file under two chosen scopes is reported once, with the first chosen scope's id"
    violation: none
    source: AC1.2.2, FR12.4
  - id: BR2.6
    statement: Everything in a chosen scope is read, whoever owns it and however narrowly it is shared; the Admin's choice is the decision.
    category: policy
    applies_to: every scope
    trigger: listChanges and fetchDocument
    logic: "the app reads with tenant-wide application permissions, so no item is skipped because of its own sharing; U19 warns the Admin of this when they choose a scope, and that group chats are private conversations; excerpts that reach items then follow the item's visibility (FR12.2, U8 and U3)"
    violation: none
    source: FR12.2, Q1, carried forward from U10 Q5
  - id: BR2.7
    statement: The chosen folder scopes are read as one change feed per document library or OneDrive.
    category: policy
    applies_to: DriveFeed
    trigger: every listChanges and subscribe
    logic: "site scope: list the site's document libraries now, one feed each (a library added to the site later is picked up at the next check); library, onedrive and folder scopes: their own drive; scopes on the same drive share one feed"
    violation: as stated
    source: Q2

  # BR3 Listing changes (FR5.3, FR12.4)
  - id: BR3.1
    statement: A null cursor, or one written for a different set of scopes, starts a full listing of every chosen scope.
    category: policy
    applies_to: MicrosoftCursor
    trigger: listChanges
    logic: "IF cursor is null OR its scopesDigest differs from the chosen scopes OR it cannot be read THEN, feed by feed, page through the drive's delta from the start (Graph returns every item and then a delta token), reporting as upserts the files under a chosen scope (BR2.4, BR2.5) and keeping the feed's delta token at the end; then set chatSince and meetSince to 30 days ago and run the chat pass (BR3.6) and the transcript pass (BR3.7); phase stays full until the listing ends"
    violation: none
    source: FR5.3, C4 (4,000-character cursor)
  - id: BR3.2
    statement: After the full listing, file changes are read from each drive feed's delta.
    category: policy
    applies_to: MicrosoftCursor, DriveFeed
    trigger: listChanges with phase incremental
    logic: "for each DriveFeed, read its delta from its token; a new or changed file under a chosen scope is an upsert; then the chat pass (BR3.6) and the transcript pass (BR3.7); hasMore stays true until every feed and both passes are finished; nextCursor carries each feed's new token. A feed added since the last call (a new library or scope on a new drive) is listed in full first"
    violation: none
    source: FR5.3
  - id: BR3.3
    statement: A file deleted at the source is reported as deleted; a file moved out of the chosen scopes is no longer read but stays stored until it is deleted.
    category: policy
    applies_to: listChanges
    trigger: a drive delta item
    logic: "IF the item carries the deleted facet THEN report { type delete, externalId file:<driveId>:<itemId> } (U8 ignores a delete for a file it never stored); a file whose ancestry no longer reaches a chosen scope is simply not reported, as for Google (U10 BR3.3)"
    violation: none
    source: FR5.3, U8 deletions kept as marked
  - id: BR3.4
    statement: Each listChanges call returns at most pageSize changes, stops early enough to finish inside its time limit, and keeps the cursor within C4's 4,000 characters.
    category: constraint
    applies_to: listChanges, MicrosoftCursor
    trigger: every call
    logic: "stop and return hasMore true with the cursor at the next unread position WHEN pageSize changes are collected OR 45 seconds have passed; IF the folder scopes resolve to more than 20 DriveFeeds THEN throw not-supported 'the chosen folders span more than 20 libraries and OneDrives; choose fewer'; IF more than 200 channel-kind scopes are chosen THEN throw not-supported 'more than 200 channels and chats are chosen; choose fewer'; the cursor is compact JSON within the MicrosoftCursor budget, meetSeen being cut oldest first to fit"
    violation: "not-supported: a passing failure Settings shows with the reason"
    source: C4 (60-second limit, 4,000-character cursor)
  - id: BR3.5
    statement: A chosen scope that no longer exists, or that the app can no longer read, fails the check with a reason naming its id.
    category: validation
    applies_to: listChanges
    trigger: Graph answers 404 or 403 for a chosen site, drive, folder, team, channel, chat, user or group
    logic: "throw not-supported 'a chosen scope is no longer reachable: <scopeId>'; nothing is reported as deleted because of it; a 403 for missing consent is BR1.3 instead"
    violation: "a passing failure; after three in a row U8 fails the connection and shows the reason (U8)"
    source: FR5.7
  - id: BR3.6
    statement: Chosen channels and group chats are read for messages changed since the last check.
    category: policy
    applies_to: ChannelThreadView, ChatDayView
    trigger: every listChanges, after the drive feeds
    logic: "for each chosen channel, list the root messages and replies changed at or after chatSince minus 10 minutes; report one upsert per conversation touched (externalId thread:<teamId>:<channelId>:<rootMessageId>, scopeId the channel); a root message now deleted is reported as delete; for each chosen group chat, list messages changed in the same window and report one upsert per UTC day touched (externalId chatday:<chatId>:<day>); a message in a channel or chat that was not chosen is never read (AC1.2.2); when every conversation is done, set chatSince to the time this pass started, else keep the place in chatPosition"
    violation: none
    source: FR5.3, FR12.4, AC1.2.2, Q3
  - id: BR3.7
    statement: Transcripts of meetings organised by chosen people or groups are found by organiser, once Microsoft has saved them.
    category: policy
    applies_to: TranscriptView
    trigger: every listChanges, after the chat pass
    logic: "organisers = chosen people plus the current members of chosen groups (BR3.9), deduplicated and sorted; for each, list the transcripts of meetings they organised created at or after meetSince minus 24 hours; report an upsert (scopeId the person or group chosen, externalId meet:<organiserId>:<meetingId>:<transcriptId>) for each one whose hash is not in meetSeen, and add its hash; when every organiser is done, set meetSince to the time this pass started, else keep the place in meetPosition"
    violation: "an organiser the app cannot read (no Teams licence, or left the tenant) is skipped; when every organiser is refused, BR1.3 (access policy)"
    source: FR5.3, FR12.4, Q5
  - id: BR3.8
    statement: Transcripts of meetings held in a chosen channel are found through the channel's own record of the meeting.
    category: policy
    applies_to: TranscriptView
    trigger: every listChanges, in the transcript pass
    logic: "for each channelmeetings scope, list the channel's messages changed at or after meetSince minus 24 hours and keep only the ones recording that a meeting transcript was saved; each names the meeting and its organiser; report it as in BR3.7 (same externalId and meetSeen, scopeId the channelmeetings scope). Only those event messages are read: the channel's ordinary messages are read only when the channel is also chosen as a channel-kind scope (BR3.6)"
    violation: as BR3.7
    source: FR5.3, FR12.4, Q5
  - id: BR3.9
    statement: Groups are expanded to their members at every check, including members of nested groups.
    category: calculation
    applies_to: group scopes
    trigger: BR3.7
    logic: "list all the group's transitive members, page by page; keep only enabled users; a long organiser list pages across listChanges calls through meetPosition, so no member is dropped"
    violation: none
    source: Q5

  # BR4 Reading one document (FR5.3, Q4)
  - id: BR4.1
    statement: Word, PowerPoint, Excel and PDF files are handed to U8 as raw bytes, and U8 pulls their text out with its sandboxed upload extractor (additive change to C4 and U8, made in U11's Code Generation).
    category: policy
    applies_to: fetchDocument, U8 sync
    trigger: the file's type is PDF, or a Word, PowerPoint or Excel file in the current (OOXML) format
    logic: "IF size > 25 MB THEN not-supported 'the file is larger than 25 MB'; download the bytes; return raw = the bytes, mediaType = the type, text absent; kind document. C4 change: text may be absent when raw is present and mediaType is one U8's upload extractor reads (PDF, Word, PowerPoint, Excel); U8 then runs the same sandboxed extraction as an upload and stores its text; empty extracted text is skipped and counted as today. Older .doc, .ppt and .xls files are BR4.3"
    violation: "a document the extractor refuses or finds empty is skipped and counted (U8)"
    source: FR5.3, Q4
  - id: BR4.2
    statement: Plain-text and Markdown files are read as they are stored.
    category: policy
    applies_to: fetchDocument
    trigger: the file is text/plain or text/markdown
    logic: "IF size > 25 MB THEN not-supported 'the file is larger than 25 MB'; download the bytes; text = the bytes as UTF-8 with invalid sequences replaced; raw = the bytes, mediaType = the type; kind document"
    violation: as stated
    source: FR5.3, Q4
  - id: BR4.3
    statement: Every other file type is listed but not read.
    category: policy
    applies_to: fetchDocument
    trigger: any other type (older Office formats, images, video, OneNote, Loop and others)
    logic: "throw not-supported 'this file type is not read yet: <type>'; U8 skips and counts it and the sync goes on"
    violation: as stated
    source: Q4
  - id: BR4.4
    statement: A channel conversation is read as one document holding its root message and every reply.
    category: policy
    applies_to: fetchDocument
    trigger: externalId starts with 'thread:'
    logic: "read the root message and all its replies; IF the root is deleted THEN not-supported 'the conversation no longer exists'; text = one block per message, oldest first: '<author> (<time>):' then the body as plain text (BR4.7); deleted replies are left out; kind message; title = the root's subject, else '<team> / <channel>: ' and the first 80 characters of the root text; url = the root's link; author = the root's author; sourceTimestamp = the latest change in the conversation"
    violation: as stated
    source: FR5.3, Q3
  - id: BR4.5
    statement: A group chat is read one UTC day at a time.
    category: policy
    applies_to: fetchDocument
    trigger: externalId starts with 'chatday:'
    logic: "read the chat's messages created that UTC day; text as BR4.4; kind message; title = 'Group chat: <topic or members> <day>'; url = the chat's link; author = the first message's author; sourceTimestamp = the latest change that day; IF no message is left THEN not-supported 'the chat day has no messages'"
    violation: as stated
    source: FR5.3, Q3
  - id: BR4.6
    statement: A meeting transcript is read through its organiser, speaker by speaker.
    category: policy
    applies_to: fetchDocument
    trigger: externalId starts with 'meet:'
    logic: "read the transcript content as WebVTT through the organiser and meeting in the externalId; text = one line per cue, '<speaker>: <words>', consecutive cues of one speaker joined; kind transcript; title = the meeting's subject, else 'Teams meeting <date>'; url = the meeting's join link; author = the organiser's display name; sourceTimestamp = the transcript's created time; no raw bytes (U8's sensitive-content policy decides what is kept)"
    violation: "a transcript now deleted is not-supported 'the transcript no longer exists'"
    source: FR5.3, FR12.2, Q5
  - id: BR4.7
    statement: Message bodies are turned into plain text; attachments, cards and images are named, not read.
    category: calculation
    applies_to: BR4.4, BR4.5
    trigger: each message
    logic: "HTML bodies are converted to plain text keeping line breaks and list items; a mention becomes the person's name; an attachment, card or inline image becomes '[attachment: <name>]', '[card]' or '[image]'; system messages other than BR3.8's are left out"
    violation: none
    source: FR5.3
  - id: BR4.8
    statement: Every fetched document carries its title, link, author and time from Microsoft, cut to C4's limits.
    category: calculation
    applies_to: fetchDocument
    trigger: building a FetchedDocument
    logic: "title cut at 500 characters; url cut at 2,000; author cut at 200; sourceTimestamp in ISO 8601 with a time; a drive item that is deleted or gone is not-supported 'the file no longer exists'"
    violation: none
    source: C4

  # BR5 Instant updates (carried forward from U10 Q6)
  - id: BR5.1
    statement: Subscribing opens one Graph change subscription per drive feed, all calling U8's push address with one random secret and lasting as long as Graph allows.
    category: policy
    applies_to: MicrosoftSubscription
    trigger: subscribe (U8 calls it only when the install has a public address)
    logic: "feeds = the DriveFeeds (BR2.7); IF there are none THEN not-supported 'nothing to watch'; IF the subscription id would not fit (BR5.5) THEN refuse first; secret = 32 random bytes, base64url; for each feed, create a subscription on the drive's root for updates, with notificationUrl = callbackUrl, clientState = the secret and the longest expiry Graph allows for files; return { subscriptionId = encoded list of Graph subscription ids, expiresAt = the earliest expiry, secret }. IF any create fails THEN delete the subscriptions already made and throw its BR6.1 code"
    violation: "U8 then keeps 2-minute checks (U8 BR3.4)"
    source: carried forward from U10 Q6
  - id: BR5.2
    statement: Renewing extends every Graph subscription; one Graph no longer knows means subscribe afresh.
    category: policy
    applies_to: MicrosoftSubscription
    trigger: renew (U8 calls it within 24 hours of expiresAt)
    logic: "for each subscription id, set its expiry to the longest Graph allows; return the earliest new expiry; IF any answers 404 THEN throw not-supported, so U8 unsubscribes and subscribes afresh (U10 BR5.7)"
    violation: "any other failure keeps U8's existing behaviour (push off, 2-minute checks)"
    source: C4 renew
  - id: BR5.3
    statement: Unsubscribing deletes every Graph subscription the subscription names.
    category: policy
    applies_to: MicrosoftSubscription
    trigger: unsubscribe (U8 calls it on removal, disable, and before a fresh subscribe)
    logic: "delete each Graph subscription; one Graph no longer knows (404) counts as deleted; IF any other delete fails THEN throw its BR6.1 code (U8 goes on with removal anyway; that subscription ends at its own expiry and U8 answers its pushes for an unknown token with 202)"
    violation: as stated
    source: C4
  - id: BR5.4
    statement: A push is accepted only when every notification in it carries the secret; Graph's validation handshake is answered by echoing its token.
    category: authorization
    applies_to: verifyPush
    trigger: every call to the push address
    logic: "IF the query carries validationToken THEN valid true with challengeResponse { status 200, contentType text/plain, body = the token }, and no sync is queued; ELSE parse the body as JSON; valid = the body has a non-empty value list AND every item's clientState equals the secret, compared in constant time; any parse failure is valid false"
    violation: "valid false; U8 answers 401"
    source: NFR5, C4
  - id: BR5.5
    statement: When the subscriptions do not fit in a subscription id, push is not used.
    category: constraint
    applies_to: MicrosoftSubscription
    trigger: subscribe
    logic: "IF the encoded subscriptionId would be longer than 400 characters (more than 10 drive feeds) THEN not-supported 'too many libraries and OneDrives for instant updates', checked before any subscription is made"
    violation: "U8 keeps 2-minute checks"
    source: U8 providerSubscriptionId (400 characters)
  - id: BR5.6
    statement: U8 lets a connector answer a push handshake that arrives before its subscription is stored (additive change to C4 and U8, made in U11's Code Generation).
    category: policy
    applies_to: U8 push intake, verifyPush
    trigger: a call to the push address
    logic: "verifyPush receives the query parameters as well as the headers and body; IF the push token's subscription has no stored secret yet (subscribe is still running) THEN U8 calls verifyPush with an empty secret and returns only its challengeResponse, never queuing a sync; with no challengeResponse it answers 202 as today. Graph checks the address while the subscription is being created, before U8 holds the secret"
    violation: none
    source: C4, U8 push intake
  - id: BR5.7
    statement: Teams messages and transcripts have no push; they are found by U8's regular check.
    category: policy
    applies_to: channel and meeting scopes
    trigger: always
    logic: "no subscription is made for channel or meeting scopes; with push active, they arrive within U8's 15-minute check; without it, within the 2-minute check"
    violation: none
    source: carried forward from U10 Q6

  # BR6 Calls to Microsoft (FR5.8, NFR5, NFR6)
  - id: BR6.1
    statement: Microsoft's refusals map to C4 error codes.
    category: policy
    applies_to: every operation
    trigger: a failed call to Microsoft
    logic: "token refused, or 401, or a 403 saying the app lacks the permission (consent withdrawn, AC1.2.3), or a newly minted token missing a BR1.4 permission THEN auth-expired (BR1.3); 429 or 503 with Retry-After THEN rate-limited with retryAfterSeconds from Retry-After, else 60; other 500 to 599 or a network error THEN unavailable; the call context signal firing THEN timeout; any other 404 or 403 on a chosen scope THEN BR3.5"
    violation: as stated
    source: C4, FR5.8, AC1.2.3
  - id: BR6.2
    statement: U11 calls Microsoft only through the call context's fetch, keeps no record of content, and writes no logs.
    category: constraint
    applies_to: every operation
    trigger: always
    logic: "every request uses ctx.fetch and ctx.signal; Graph's next-page links are followed only when they point at graph.microsoft.com; error messages carry codes, permissions and ids only; nothing is written to disk, the database, the API or a log (U8 BR1.4 lint rule applies)"
    violation: CI failure (U8 BR1.4)
    source: NFR5, NFR6, C4
  - id: BR6.3
    statement: Tokens are reused while valid, so a check does not mint a token per request.
    category: calculation
    applies_to: GraphAccessToken
    trigger: before each Graph request
    logic: "reuse the in-memory token for the same tenant, client id and secret hash until 5 minutes before it expires; otherwise mint a new one"
    violation: none
    source: Microsoft token limits
```

## Rules summary

| ID | Category | Rule in short |
|---|---|---|
| BR1.1 | policy | One kind, `microsoft-365`: webhook push, folder, channel and meeting scopes, tenant id, client id and secret |
| BR1.2 | validation | Test proves the secret and admin consent; returns the tenant id |
| BR1.3 | validation | Refusals say what to fix, with no content |
| BR1.4 | constraint | Read-only application permissions only |
| BR2.1 | policy | Folder options: sites, libraries, folders three levels down, OneDrives |
| BR2.2 | policy | Channel options: all team channels and group chats; never one-to-one |
| BR2.3 | policy | Meeting options: groups, people, channels |
| BR2.4 | constraint | A choice includes everything under it, up to 50 levels |
| BR2.5 | constraint | Only files under chosen scopes; no folders or notebooks |
| BR2.6 | policy | No per-item sharing filter; the Admin's choice decides |
| BR2.7 | policy | One change feed per library or OneDrive |
| BR3.1 | policy | Null or stale cursor: full listing, then 30 days of chat and transcripts |
| BR3.2 | policy | Incremental: each feed's delta |
| BR3.3 | policy | Deleted: reported as deleted; moved out: no longer read |
| BR3.4 | constraint | Page size, 45-second stop, at most 20 feeds and 200 conversations, 4,000-character cursor |
| BR3.5 | validation | A vanished scope fails the check, naming its id |
| BR3.6 | policy | Chosen channels and group chats read for changes since the last check |
| BR3.7 | policy | Transcripts by organiser, once saved |
| BR3.8 | policy | Transcripts of meetings in chosen channels |
| BR3.9 | calculation | Groups expanded to current members each check |
| BR4.1 | policy | Office and PDF: raw bytes to U8's extractor (C4 and U8 change) |
| BR4.2 | policy | Text and Markdown: as stored, with raw bytes |
| BR4.3 | policy | Other types: not read, skipped and counted |
| BR4.4 | policy | Channel conversation: root and replies as one document |
| BR4.5 | policy | Group chat: one document per UTC day |
| BR4.6 | policy | Transcript: speaker by speaker, through its organiser |
| BR4.7 | calculation | Message HTML to plain text; attachments named only |
| BR4.8 | calculation | Title, link, author, time from Microsoft |
| BR5.1 | policy | Subscribe: one Graph subscription per drive feed, random secret |
| BR5.2 | policy | Renew: extend each; a lost one means subscribe afresh |
| BR5.3 | policy | Unsubscribe: delete every named subscription |
| BR5.4 | authorization | Push valid only with the secret; handshake echoed |
| BR5.5 | constraint | More than 10 feeds: no push |
| BR5.6 | policy | U8 change: query to verifyPush, handshake before the secret is stored |
| BR5.7 | policy | No push for Teams messages or transcripts |
| BR6.1 | policy | Microsoft refusals mapped to C4 codes |
| BR6.2 | constraint | Only ctx.fetch; no logs, no content in messages |
| BR6.3 | calculation | Tokens reused until near expiry |
