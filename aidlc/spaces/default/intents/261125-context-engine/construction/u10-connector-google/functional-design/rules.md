# Business Rules — U10 Google Workspace connector

Source of truth for U10's decision logic. Answers are in `functional-design-questions.md`; shapes are in `entities.md`. Inputs: `inception/units-generation/unit-of-work.md` (U10), `inception/units-generation/unit-of-work-story-map.md` (US1.1), `inception/user-stories/stories.md` (AC1.1.1 to AC1.1.3), `inception/requirements-analysis/requirements.md` (FR5.2, FR5.7, FR5.8, FR12.2, FR12.4, NFR5, NFR6), `inception/domain-design/components.md` (Ingestion) and `inception/contract-design/contract-summary.md` (C4). U8 owns scheduling, storage, health, de-duplication, the sensitive-content policy and the per-document skip-and-count; these rules only say what U10 does inside each C4 call.

```yaml
rules:
  # BR1 Connecting (US1.1, FR5.2, FR5.7)
  - id: BR1.1
    statement: U10 registers one connection kind, google-workspace, as a webhook kind with folder and meeting scopes and two credential fields.
    category: policy
    applies_to: GoogleManifest
    trigger: api and worker start-up (U8 BR1.1)
    logic: "manifest = { kindId google-workspace, displayName 'Google Workspace', contractVersion 1, scopeKinds [folder, meeting], credentialFields [ {serviceAccountKey, 'Service account key (JSON)', secret true}, {adminEmail, 'Admin email the service account acts as', secret false} ], pushMode webhook }; the module implements describeScopes, testConnection, listChanges, fetchDocument, subscribe, renew, unsubscribe and verifyPush"
    violation: "U8 refuses the kind at start-up with its reason (U8 BR1.2)"
    source: FR5.1, FR5.2, Q1, Q6
  - id: BR1.2
    statement: Testing the connection proves the key works, the service account may act for the Admin with every scope U10 needs, and returns the Google customer id as the tenant id.
    category: validation
    applies_to: GoogleCredentials
    trigger: testConnection (Admin creates the connection or replaces its credentials)
    logic: "IF serviceAccountKey is not JSON, or lacks type service_account, client_email, private_key or private_key_id THEN refuse auth-expired 'the key file is not a Google service account key'; IF adminEmail is not an email THEN refuse auth-expired 'the admin email is not valid'; mint a token acting as adminEmail for all BR1.4 scopes; read the Workspace customer as that person; return externalAccountId = the customer id"
    violation: "a ConnectorError (BR1.3); U8 saves nothing (U8 BR2.2)"
    source: AC1.1.1, AC1.1.3, FR5.7, Q1
  - id: BR1.3
    statement: When Google refuses access, the reason the Admin sees says what to fix, in plain words, and carries no content.
    category: validation
    applies_to: testConnection, and any call
    trigger: Google refuses a token or a request
    logic: "token answer unauthorized_client or access_denied THEN auth-expired 'domain-wide delegation is not allowed for these scopes: <BR1.4 list>'; invalid_grant naming the subject THEN auth-expired 'Google does not know the admin email, or it is not in this Workspace'; invalid_grant for the key, or the key was deleted THEN auth-expired 'the service account key was refused or deleted'; reading the customer answers 403 THEN auth-expired 'the admin email is not a Workspace super admin'; messages name scopes, codes and ids only, never a file or meeting name"
    violation: "auth-expired; the connection fails at once and its Admins are told (U8)"
    source: AC1.1.3, FR5.7, NFR6
  - id: BR1.4
    statement: U10 asks Google only for read-only access, and only for what it uses.
    category: constraint
    applies_to: GoogleAccessToken
    trigger: every token
    logic: "scopes = drive.readonly, spreadsheets.readonly, meetings.space.readonly, admin.directory.customer.readonly, admin.directory.user.readonly, admin.directory.group.readonly, admin.directory.group.member.readonly; the same list is shown in the BR1.3 message and in the setup help U19 shows"
    violation: none; a scope Google has not allowed fails the token (BR1.3)
    source: NFR5, Q1

  # BR2 What the Admin may choose (FR12.4, AC1.1.2)
  - id: BR2.1
    statement: Folder options are every shared drive in the Workspace and the My Drive folders the Admin email can see whose owner is a person in this Workspace; a shared drive is chosen whole.
    category: policy
    applies_to: ScopeOption (kind folder)
    trigger: describeScopes
    logic: "list shared drives with domain-admin access (scopeId drive:<id>); list folders, not trashed, that the Admin email owns or that are shared with it, outside shared drives, whose owner is in this Workspace (scopeId folder:<id>, label its path); sort by label; return at most 2,000 folder options, shared drives first. A folder the Admin email cannot see is not offered, so the setup help (U19) says to share it with that account first"
    violation: "none; when the 2,000 limit cuts the list, U19 says only the first 2,000 are shown"
    source: FR12.4, Q2
  - id: BR2.2
    statement: Meeting options are the Workspace's groups and people; choosing one reads the transcripts of the meetings that person, or any member of that group, organises.
    category: policy
    applies_to: ScopeOption (kind meeting)
    trigger: describeScopes
    logic: "list groups (scopeId group:<email>) then active users (scopeId person:<email>) from the directory; return at most 2,000 meeting options, groups first"
    violation: "none; when the 2,000 limit cuts the list, U19 says only the first 2,000 are shown and suggests choosing a group, which covers all its members (BR3.7)"
    source: FR12.4, Q4
  - id: BR2.3
    statement: Choosing a folder includes everything under it at any depth.
    category: constraint
    applies_to: folder scopes
    trigger: listChanges
    logic: "a file belongs to folder scope F IF F is among its parents, or among its parents' parents, up to 50 levels; a shared-drive scope includes every file in that drive"
    violation: none; a file deeper than 50 levels is treated as outside the scope
    source: AC1.1.2, Q2
  - id: BR2.4
    statement: Only files under a chosen scope are listed; shortcuts are not followed out of it, and folders themselves are never listed.
    category: constraint
    applies_to: listChanges
    trigger: each file seen
    logic: "IF the file is a folder or a shortcut THEN skip it; IF it belongs to no chosen scope (BR2.3) THEN do not report it as an upsert; a file under two chosen scopes is reported once, with the first chosen scope's id"
    violation: none
    source: AC1.1.2, FR12.4
  - id: BR2.5
    statement: Everything in a chosen folder is read, whoever owns it and however narrowly it is shared; the choice of folder is the decision.
    category: policy
    applies_to: folder scopes
    trigger: listChanges and fetchDocument
    logic: "no file is skipped because of its own sharing settings; each folder is read as its owner and each shared drive as a member (BR2.6), who see every file placed in it; U19 warns the Admin of this when they choose a folder; excerpts that reach items then follow the item's visibility (FR12.2, U8 and U3)"
    violation: "none. The one case Google itself hides: a subfolder whose owner restricted it so that even the parent folder's owner cannot open it. Its files are not listed; Google gives no way to count them"
    source: FR12.2, Q1, Q5
  - id: BR2.6
    statement: Each chosen scope is read as a person who can see all of it, not as the Admin email.
    category: policy
    applies_to: Feed
    trigger: every listChanges and subscribe
    logic: "for a folder scope, read the folder's owner (as the Admin email) and use feed user:<owner>, read as the owner; folders with the same owner share one feed; for a shared-drive scope, list the drive's members with domain-admin access and read it as the first organiser in this Workspace, else the first member in it; IF no member in this Workspace exists THEN BR3.5"
    violation: as stated
    source: Q1, Q2, Q5

  # BR3 Listing changes (FR5.2, FR12.4)
  - id: BR3.1
    statement: A null cursor, or one written for a different set of scopes, starts a full listing of every chosen scope.
    category: policy
    applies_to: GoogleCursor
    trigger: listChanges
    logic: "IF cursor is null OR its scopesDigest differs from the chosen scopes OR it cannot be read THEN first record a fresh changes page token for each Feed (BR2.6), then, feed by feed, list every non-trashed file the feed's person can see (a user feed's own files and files shared with them; a drive feed's whole drive) with one Google page token at a time, reporting as upserts the files under a chosen scope (BR2.3, BR2.4); then set meetSince to 30 days ago and list transcripts (BR3.6); phase stays full until the listing ends. The cursor holds only the feed index and one page token, never a list of folders"
    violation: none
    source: FR5.2, C4 (4,000-character cursor)
  - id: BR3.2
    statement: After the full listing, changes are read from Google's change feeds, one per My Drive owner and one per chosen shared drive.
    category: policy
    applies_to: GoogleCursor, Feed
    trigger: listChanges with phase incremental
    logic: "for each Feed, read changes from its page token as its person; a changed file under a chosen scope (BR2.3, BR2.4) is an upsert; then read transcripts (BR3.6); hasMore stays true until every feed and the transcript pass are finished; nextCursor carries each feed's new token"
    violation: none
    source: FR5.2
  - id: BR3.3
    statement: A file deleted or trashed is reported as deleted; a file moved out of the chosen scopes is no longer read but stays stored until it is deleted or trashed.
    category: policy
    applies_to: listChanges
    trigger: a change in a feed
    logic: "IF the change says removed OR the file is trashed THEN report { type delete, externalId fileId } (Google no longer says where a removed file was, so this is reported whatever its folder; U8 ignores a delete for a file it never stored); a file whose ancestry no longer reaches a chosen scope is simply not reported, because Google's feed does not say where it was before and reporting every change elsewhere in the person's Drive as a delete would flood the check"
    violation: none
    source: FR5.2, AC1.1.2, U8 deletions kept as marked
  - id: BR3.4
    statement: Each listChanges call returns at most pageSize changes, stops early enough to finish inside its time limit, and keeps the cursor within C4's 4,000 characters.
    category: constraint
    applies_to: listChanges, GoogleCursor
    trigger: every call
    logic: "stop and return hasMore true with the cursor at the next unread position WHEN pageSize changes are collected OR 45 seconds have passed; IF the chosen scopes resolve to more than 40 Feeds THEN throw not-supported 'the chosen folders have more than 40 owners and shared drives; choose fewer'; the cursor is compact JSON within the GoogleCursor budget, meetSeen being cut oldest first to fit"
    violation: "not-supported for more than 40 feeds: a passing failure Settings shows with the reason"
    source: C4 (60-second limit, 4,000-character cursor)
  - id: BR3.5
    statement: A chosen scope that no longer exists, or that no person can read it as, fails the check with a reason naming its id.
    category: validation
    applies_to: listChanges
    trigger: Google answers 404 or 403 for a chosen folder, shared drive, person or group
    logic: "throw not-supported 'a chosen scope is no longer reachable: <scopeId>'; nothing is reported as deleted because of it"
    violation: "a passing failure; after three in a row U8 fails the connection and shows the reason (U8)"
    source: FR5.7
  - id: BR3.6
    statement: Meet transcripts are found by organiser, for meetings that ended since the last check, once Google has saved the transcript.
    category: policy
    applies_to: MeetTranscriptView
    trigger: every listChanges, after the Drive feeds
    logic: "organisers = chosen people plus the current members of chosen groups (BR3.7), deduplicated and sorted; for each, acting as that person, list conference records that ended at or after meetSince minus 24 hours (Google saves a transcript some time after the meeting ends, so the window looks back a day), and their transcripts; report an upsert (scopeId the person or group chosen, externalId 'meet:<organiser>:<documentId>') for each transcript in state FILE_GENERATED whose hash is not in meetSeen, and add its hash to meetSeen; when every organiser is done, set meetSince to the time this pass started"
    violation: "an organiser who is suspended or has no Meet licence is skipped; their meetings are found again once they can be read"
    source: FR5.2, FR12.4, Q4, Q6
  - id: BR3.7
    statement: Groups are expanded to their members at every check, including members of nested groups.
    category: calculation
    applies_to: group scopes
    trigger: BR3.6
    logic: "list all the group's members, page by page, with nested membership included; keep only active users; a long organiser list pages across listChanges calls through meetPosition (BR3.6), so no member is dropped"
    violation: none
    source: Q4

  # BR4 Reading one document (FR5.2, Q3)
  - id: BR4.1
    statement: Google Docs and Slides are read as Google's own plain-text export.
    category: policy
    applies_to: fetchDocument
    trigger: mimeType is a Google Doc or Google Slides
    logic: "export as text/plain; kind document; no raw bytes"
    violation: "an export Google refuses as too large is not-supported 'the file is too large for Google to export'; U8 skips and counts it"
    source: FR5.2, Q3
  - id: BR4.2
    statement: Google Sheets are read tab by tab, every tab included.
    category: policy
    applies_to: fetchDocument
    trigger: mimeType is a Google Sheet
    logic: "read every tab's values; text = for each tab, a line '## <tab name>' followed by its rows, cells joined by tabs; kind document; no raw bytes"
    violation: "a sheet whose text would pass 5,000,000 characters is not-supported 'the spreadsheet is too large'"
    source: FR5.2, Q3
  - id: BR4.3
    statement: Plain-text and Markdown files are read as they are stored.
    category: policy
    applies_to: fetchDocument
    trigger: mimeType is text/plain or text/markdown
    logic: "IF size > 25 MB THEN not-supported 'the file is larger than 25 MB'; download the bytes; text = the bytes as UTF-8 with invalid sequences replaced; raw = the bytes, mediaType = the mimeType; kind document"
    violation: as stated
    source: FR5.2, Q3
  - id: BR4.4
    statement: Every other file type is listed but not read in this unit; reading PDFs and Office files through U8's extractor is a follow-up change to U8.
    category: policy
    applies_to: fetchDocument
    trigger: any other mimeType
    logic: "throw not-supported 'this file type is not read yet: <mimeType>'; U8 skips and counts it and the sync goes on"
    violation: as stated
    source: Q3
  - id: BR4.5
    statement: A Meet transcript is read as its organiser from the Google Doc it was saved to.
    category: policy
    applies_to: fetchDocument
    trigger: externalId starts with 'meet:'
    logic: "acting as the organiser in the externalId, export the document as text/plain; kind transcript; title = the document's name; url = its link; author = the organiser; sourceTimestamp = the document's modified time; no raw bytes (U8's sensitive-content policy decides what is kept)"
    violation: "a document now deleted is not-supported 'the transcript document no longer exists'"
    source: FR5.2, FR12.2
  - id: BR4.6
    statement: Every fetched document carries its title, link, author and time from Google, cut to C4's limits.
    category: calculation
    applies_to: fetchDocument
    trigger: building a FetchedDocument
    logic: "externalId = fileId (or the meet: id); title = name cut at 500 characters; url = webViewLink cut at 2,000; author = lastModifyingUser display name cut at 200; sourceTimestamp = modifiedTime; IF the file is trashed or gone THEN not-supported 'the file no longer exists'"
    violation: none
    source: C4

  # BR5 Instant updates (Q6)
  - id: BR5.1
    statement: Subscribing opens one Drive change channel per Feed, all calling U8's push address with one random secret and lasting as long as Google allows (up to one week).
    category: policy
    applies_to: GoogleSubscription
    trigger: subscribe (U8 calls it only when the install has a public address)
    logic: "feeds = the folder and shared-drive Feeds (BR2.6); IF there are none THEN not-supported 'nothing to watch'; secret = 32 random bytes, base64url; baseId = 10 random characters; for each feed n, as its person, get a fresh changes start-page token and watch the changes from it with channel id '<baseId>-<n>', callbackUrl, the secret as the channel token and the longest expiry Google allows; keep the resourceId Google returns; return { subscriptionId = encoded {baseId, channels, actAs}, expiresAt = the earliest channel expiry, secret }. The watch's page token only decides which changes trigger a push; the cursor's own feed tokens decide what a check reads (BR3.2). IF any watch fails THEN stop the channels already opened and throw its BR6.1 code"
    violation: "U8 then keeps 2-minute checks (U8 BR3.4)"
    source: Q6
  - id: BR5.2
    statement: Drive channels cannot be extended, so renew always asks U8 to subscribe afresh.
    category: policy
    applies_to: GoogleSubscription
    trigger: renew (U8 calls it within 24 hours of expiresAt)
    logic: "throw not-supported 'Google Drive channels cannot be extended; subscribe again'; U8 then unsubscribes the old subscription and subscribes afresh with a new push token and secret (BR5.7). With one-week channels this happens about once every six days"
    violation: as stated
    source: Q6, C4 renew receives no callbackUrl
  - id: BR5.3
    statement: Unsubscribing stops every channel the subscription names.
    category: policy
    applies_to: GoogleSubscription
    trigger: unsubscribe (U8 calls it on removal, disable, and before a fresh subscribe)
    logic: "decode subscriptionId; for each channel, as its person, stop channel '<baseId>-<n>' with its resourceId; a channel Google no longer knows (404) counts as stopped; IF any other stop fails THEN throw its BR6.1 code (U8 goes on with removal anyway; that channel ends at its own expiry and U8 answers its pushes for an unknown token with 202)"
    violation: as stated
    source: Q6
  - id: BR5.7
    statement: U8 subscribes afresh when a connector's renew answers not-supported (additive change to U8, made in U10's Code Generation).
    category: policy
    applies_to: U8 push setup
    trigger: renew throws not-supported
    logic: "IF renew throws not-supported THEN U8 calls unsubscribe(old subscriptionId), deletes the stored subscription and secret, then plans a subscribe with a new push token exactly as for a first subscribe; any other renew failure keeps U8's existing behaviour (push off, 2-minute checks). Additive to C4: the meaning of not-supported from renew is added to the contract documentation"
    violation: none
    source: Q6, C4, U8 push-service (renew today has no fallback)
  - id: BR5.4
    statement: A push is accepted only when Google repeats the push token; Google's handshake message is accepted the same way.
    category: authorization
    applies_to: verifyPush
    trigger: every call to the push address
    logic: "valid = the X-Goog-Channel-Token header equals the stored secret (the random secret from subscribe, so replacing the service-account key does not break it), compared in constant time; a resource state of 'sync' (the handshake) needs no challengeResponse; the body is not read"
    violation: "valid false; U8 answers 401"
    source: Q6, NFR5
  - id: BR5.5
    statement: Meet transcripts have no push; they are found by U8's regular check.
    category: policy
    applies_to: meeting scopes
    trigger: always
    logic: "no channel is opened for meeting scopes; with push active, transcripts arrive within U8's 15-minute check; without it, within the 2-minute check"
    violation: none
    source: Q6
  - id: BR5.6
    statement: When the channels do not fit in a subscription id, push is not used.
    category: constraint
    applies_to: GoogleSubscription
    trigger: subscribe
    logic: "IF the encoded subscriptionId would be longer than 400 characters (roughly more than 6 feeds) THEN not-supported 'too many folder owners and shared drives for instant updates', checked before any channel is opened"
    violation: "U8 keeps 2-minute checks"
    source: U8 providerSubscriptionId (400 characters)

  # BR6 Calls to Google (FR5.8, NFR5, NFR6)
  - id: BR6.1
    statement: Google's refusals map to C4 error codes.
    category: policy
    applies_to: every operation
    trigger: a failed call to Google
    logic: "token refused, or 401 THEN auth-expired (BR1.3); 429, or 403 with reason rateLimitExceeded or userRateLimitExceeded THEN rate-limited with retryAfterSeconds from Retry-After, else 60; 500 to 599 or a network error THEN unavailable; the call context signal firing THEN timeout; 404 or 403 on a chosen scope THEN BR3.5"
    violation: as stated
    source: C4, FR5.8
  - id: BR6.2
    statement: U10 calls Google only through the call context's fetch, keeps no record of content, and writes no logs.
    category: constraint
    applies_to: every operation
    trigger: always
    logic: "every request uses ctx.fetch and ctx.signal; error messages carry codes, scopes and ids only; nothing is written to disk, the database, the API or a log (U8 BR1.4 lint rule applies)"
    violation: CI failure (U8 BR1.4)
    source: NFR5, NFR6, C4
  - id: BR6.3
    statement: Tokens are reused while valid, so a check does not mint a token per request.
    category: calculation
    applies_to: GoogleAccessToken
    trigger: before each Google request
    logic: "reuse the in-memory token for the same key id, subject and scopes until 5 minutes before it expires; otherwise mint a new one"
    violation: none
    source: Google token limits
```

## Rules summary

| ID | Category | Rule in short |
|---|---|---|
| BR1.1 | policy | One kind, `google-workspace`: webhook push, folder and meeting scopes, key plus admin email |
| BR1.2 | validation | Test proves key, delegation and scopes; returns the Google customer id |
| BR1.3 | validation | Refusals say what to fix, with no content |
| BR1.4 | constraint | Read-only Google scopes only |
| BR2.1 | policy | Folder options: shared drives (whole) and folders the Admin email sees |
| BR2.2 | policy | Meeting options: groups and people (organisers) |
| BR2.3 | constraint | A folder includes everything under it, up to 50 levels |
| BR2.4 | constraint | Only files under chosen scopes; no shortcuts, no folders |
| BR2.5 | policy | No per-file sharing filter; the folder choice decides (Q5) |
| BR2.6 | policy | Folders read as their owner, shared drives as a member |
| BR3.1 | policy | Null or stale cursor: full listing feed by feed, one page token at a time |
| BR3.2 | policy | Incremental: one feed per owner and per shared drive |
| BR3.3 | policy | Deleted or trashed: reported as deleted; moved out: no longer read |
| BR3.4 | constraint | Page size, 45-second stop, at most 40 feeds, 4,000-character cursor |
| BR3.5 | validation | A vanished scope fails the check, naming its id |
| BR3.6 | policy | Transcripts by organiser since the last check, once saved |
| BR3.7 | calculation | Groups expanded to current members each check |
| BR4.1 | policy | Docs and Slides: plain-text export |
| BR4.2 | policy | Sheets: every tab |
| BR4.3 | policy | Text and Markdown: as stored, with raw bytes |
| BR4.4 | policy | Other types: not read yet, skipped and counted |
| BR4.5 | policy | Transcript: read as its organiser |
| BR4.6 | calculation | Title, link, author, time from Google |
| BR5.1 | policy | Subscribe: one channel per feed, random secret, up to a week |
| BR5.2 | policy | Renew: not-supported, so U8 subscribes afresh |
| BR5.3 | policy | Unsubscribe: stop every named channel |
| BR5.4 | authorization | Push valid only with the secret |
| BR5.5 | policy | No push for transcripts |
| BR5.6 | constraint | Too many feeds for 400 characters: no push |
| BR5.7 | policy | U8 change: on renew not-supported, unsubscribe and subscribe afresh |
| BR6.1 | policy | Google refusals mapped to C4 codes |
| BR6.2 | constraint | Only ctx.fetch; no logs, no content in messages |
| BR6.3 | calculation | Tokens reused until near expiry |
