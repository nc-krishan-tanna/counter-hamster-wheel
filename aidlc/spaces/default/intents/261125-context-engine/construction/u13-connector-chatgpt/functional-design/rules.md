# Business Rules — U13 ChatGPT projects connector

Source of truth for U13's decision logic. Answers are in `functional-design-questions.md` (Q1 to Q8). Shapes are in `entities.md`.

Inputs:
- `inception/units-generation/unit-of-work.md` (U13)
- `inception/units-generation/unit-of-work-story-map.md` (US1.4)
- `inception/user-stories/stories.md` (AC1.4.1 to AC1.4.3)
- `inception/requirements-analysis/requirements.md` (FR5.5, FR5.7, FR5.8, NFR5, NFR6, A6)
- `inception/domain-design/components.md` (Ingestion)
- `inception/contract-design/contract-summary.md` (C4)

U8 owns scheduling, storage, health, de-duplication and the per-document skip-and-count. These rules say:
- what U13 does inside each C4 call;
- what the new export-reading operation does;
- the additive core changes U13 needs (BR6).

```yaml
rules:
  # BR1 Connecting (AC1.4.1, AC1.4.2, FR5.5, FR5.7)
  - id: BR1.1
    statement: U13 registers one connection kind, chatgpt-projects, with project scopes, no push, two optional credential fields and export files accepted.
    category: policy
    applies_to: ChatGptManifest
    trigger: api and worker start-up (U8 BR1.1)
    logic: "manifest = { kindId chatgpt-projects, displayName 'ChatGPT projects', contractVersion 1, scopeKinds [project], credentialFields [ {apiKey, 'Compliance API key (ChatGPT Enterprise only)', secret true}, {workspaceId, 'Enterprise workspace id', secret false} ], pushMode none, exportImport { label 'ChatGPT data export (.zip)', mediaTypes [application/zip], maxBytes 200 MB } }; the module implements describeScopes, testConnection, listChanges, fetchDocument and readExport"
    violation: "U8 refuses the kind at start-up with its reason (U8 BR1.2)"
    source: FR5.1, FR5.5, Q1, Q2, Q4
  - id: BR1.2
    statement: A connection either uses the Compliance API (both fields filled) or is export-only (both empty).
    category: validation
    applies_to: ComplianceCredentials
    trigger: testConnection
    logic: "IF exactly one of apiKey and workspaceId is filled THEN refuse auth-expired 'fill in both the Compliance API key and the workspace id, or leave both empty to import export files only'; IF both are empty THEN pass with no account (externalAccountId null, BR6.2) and no API calls"
    violation: "a ConnectorError; U8 saves nothing (U8 BR2.2)"
    source: AC1.4.1, AC1.4.2, Q1
  - id: BR1.3
    statement: Testing an API connection proves the key reads the named workspace's conversation logs, and returns the workspace id.
    category: validation
    applies_to: ComplianceCredentials
    trigger: testConnection with both fields filled
    logic: "ask the Compliance API for the workspace's conversation-log listing with the smallest page; IF it answers THEN return externalAccountId = 'workspace:' + workspaceId; 401 or 403 THEN refuse auth-expired 'OpenAI refused the Compliance API key, or the key cannot read this workspace; check the key and the workspace id, or leave both empty to import export files'; 404 THEN refuse auth-expired 'OpenAI found no workspace with this id'"
    violation: "a ConnectorError (BR1.4)"
    source: AC1.4.1, FR5.7, Q1
  - id: BR1.4
    statement: When OpenAI refuses or fails, the reason the Admin sees says what to fix, in plain words, and carries no content.
    category: validation
    applies_to: every Compliance API call
    trigger: an error answer
    logic: "401, 403 THEN auth-expired (BR1.3 wording); 429 THEN rate-limited with Retry-After seconds (default 60); 5xx or no answer THEN unavailable; over the C4 time limit THEN timeout; messages name the HTTP status and OpenAI's error code only, never a message, title or person"
    violation: "U8 handles each code as C4 says (passing failure or failed connection)"
    source: FR5.7, FR5.8, NFR6

  # BR2 Choosing projects (Q3 A, Q7 A)
  - id: BR2.1
    statement: An API connection lists the workspace's projects to choose from, and says plainly when the API cannot show them.
    category: policy
    applies_to: describeScopes
    trigger: the Admin opens scope selection on an API connection
    logic: "IF the connection is export-only THEN return no options (projects are chosen per export, BR2.2); ELSE read the projects the Compliance API shows for the workspace; IF it shows none because it does not expose projects THEN throw not-supported 'this workspace's Compliance API does not show projects, so nothing can be synced automatically; upload ChatGPT exports to this connection instead'; ELSE return each as a ChatGptProject"
    violation: "not-supported shown on the connection (FR5.7); the connection stays usable for exports (Q7 A)"
    source: AC1.4.1, Q3, Q7
  - id: BR2.2
    statement: For each uploaded export, the uploader chooses which of its projects to import, from the projects the scan found.
    category: authorization
    applies_to: ExportImport
    trigger: the scan finishes (status choosing)
    logic: "show projectsFound with each project's conversation count; IF the export has no conversation in any project THEN status refused 'this export has no ChatGPT project conversations'; the uploader (still a Contributor or above when choosing) or an Admin chooses one or more; IF the person is neither, or the uploader is now a Reader THEN 404; IF a chosen scopeId is not in projectsFound THEN 422; on choosing THEN each chosen project joins the connection's scopes (BR6.3) and status becomes importing"
    violation: "422 validation-failed; 404 for anyone else (the same answer as the report, so an id's existence never leaks)"
    source: AC1.4.2, Q3
  - id: BR2.3
    statement: At most 100 projects per connection and per export may be chosen.
    category: constraint
    applies_to: "connection scopes, ExportImport.projectsChosen"
    trigger: saving a choice
    logic: "IF more than 100 THEN 422 'choose at most 100 projects'"
    violation: 422 validation-failed
    source: FR5.5

  # BR3 Listing (API path; AC1.4.1)
  - id: BR3.1
    statement: The API check lists the conversation days of the chosen projects that changed since the cursor.
    category: policy
    applies_to: listChanges
    trigger: U8's scheduled check (every 2 minutes, U8's fixed interval for a kind without push) or Sync now
    logic: "IF export-only or no scopes THEN return no changes without any API call; since = cursor.apiSince, or on a full listing the start of the UTC day 29 days ago (never the oldest, partly kept day: BR4.4); read conversation-message log events after since, page by page; resolve each event's conversation to its project (BR3.4); for each message whose conversation is in a chosen project, add upsert { externalId 'conv:<id>:<UTC day of the message>', scopeId 'project:<project id>' } once; nextCursor.apiSince = the newest event time read; hasMore while the API has more. The cursor keeps each 2-minute check to the events since the last one"
    violation: "BR1.4 codes"
    source: AC1.4.1, Q7, Q8
  - id: BR3.4
    statement: When the API path cannot tell which project a conversation is in, it stores nothing for that conversation.
    category: constraint
    applies_to: listChanges
    trigger: an event whose conversation's project is not on the event
    logic: "U13 looks the conversation up once per run through the Compliance API (cached for the run); IF the lookup fails, or answers with no project THEN skip the conversation (fail closed) and count it in the run's skipped total with reason 'project unknown'; a conversation moved out of a chosen project keeps the days already stored (accepted; removing the project scope removes them)"
    violation: none; nothing is stored
    source: Q3, Q7, NFR5
  - id: BR3.2
    statement: Content outside the chosen projects is never fetched, stored or counted as content.
    category: constraint
    applies_to: listChanges, readExport
    trigger: every conversation read
    logic: "IF a conversation has no project, or its project is not chosen THEN drop it before any document is made; only the outsideProjects count records it (exports)"
    violation: none
    source: Q3, NFR5
  - id: BR3.3
    statement: U13 never reports a deletion.
    category: policy
    applies_to: listChanges, readExport
    trigger: a conversation is missing from the API window or from a newer export
    logic: "never emit a delete change; content stays until the connection or the project scope is removed (U8's removal rules)"
    violation: none
    source: Q6, Q8

  # BR4 Documents (AC1.4.1, AC1.4.2, AC1.6.2, AC1.7.2)
  - id: BR4.1
    statement: Every document is one conversation's messages on one UTC day, with the same id and the same text whichever way it came in.
    category: calculation
    applies_to: ConversationDay
    trigger: fetchDocument (API) or readExport (export)
    logic: "externalId 'conv:<conversation id>:<YYYY-MM-DD>'; title '<conversation title> (<YYYY-MM-DD>)', or 'Untitled conversation (<date>)'; url 'https://chatgpt.com/c/<conversation id>'; sourceTimestamp = that day's latest message time; text per BR4.2; kind transcript (a conversation record, the same kind from both ways in; C4's 'export' kind describes how a file arrives, not what it holds)"
    violation: "a document that breaks C4 is skipped as contract-violation by U8"
    source: AC1.4.1, AC1.4.2, AC1.6.2, AC1.7.2, Q6, Q8
  - id: BR4.2
    statement: A day's text is built the same canonical way from both sources.
    category: calculation
    applies_to: ConversationDay.text
    trigger: making a document
    logic: "messages: for an export, only the conversation's current branch (walk from current_node up through parents to the root, then reverse), never abandoned or regenerated branches; for the API, the logged user and assistant messages; time: a message's creation time in whole seconds (fractions dropped), its day the UTC date of that time; nodes with no message, or with a null time that are not user or assistant messages (the root, system nodes), are skipped silently; a user or assistant message with no readable time is dropped and recorded as a bad-time problem (exports) or a skipped message (API), and the conversation goes on; keep user and assistant messages only, ordered by time then by id; each is a line 'User:' or 'ChatGPT:' followed by its text parts joined with a newline; an image or file part becomes '[image]' or '[file: <name>]'; line endings become LF, trailing spaces are trimmed, Unicode is NFC; IF the day has no text left THEN skip it as empty; IF over 5,000,000 characters THEN cut at that limit and end with '[cut]'. Design test: the same conversation through both paths gives the same text and the same content hash"
    violation: "empty days are skipped (U8 counts them)"
    source: FR5.5, NFR6, AC1.7.2
  - id: BR4.3
    statement: The API fetch builds a conversation day from the log events the API still holds.
    category: policy
    applies_to: fetchDocument
    trigger: U8 fetches an API change
    logic: "IF the day started more than 29 days ago THEN throw not-supported 'the Compliance API may hold only part of this day; import an export for older history' (BR4.4); ELSE read the conversation's message events for that UTC day and build per BR4.1 and BR4.2"
    violation: "U8 skips the document with that reason; the stored version stays"
    source: AC1.4.1, Q8
  - id: BR4.4
    statement: A stored day never shrinks because the API has forgotten part of it.
    category: constraint
    applies_to: listChanges, fetchDocument
    trigger: the API window moves past a day
    logic: "the API path only lists and fetches days that started within the last 29 days, so it never rebuilds the oldest, partly kept day; a day only grows while it is inside that window. Where the API and an export see the same day differently (for example ChatGPT logged a regenerated answer the export's current branch dropped), the later one becomes one new version; extraction then sees only the changed part (AC1.7.2), and the version changes again only when that day gets new messages"
    violation: none
    source: Q6, Q8, AC1.7.2

  # BR5 Export files (AC1.4.2, AC1.4.3)
  - id: BR5.1
    statement: Contributors and above may upload an export to an active ChatGPT connection; it must be a zip of at most 200 MB.
    category: authorization
    applies_to: ExportImport
    trigger: POST /connections/{connectionId}/exports
    logic: "IF the person is a Reader THEN 403; IF the connection is not chatgpt-projects or not active THEN 409; IF over 200 MB THEN 413; IF not a zip THEN 422 'upload the .zip file of your ChatGPT data export'; IF the connection already has 3 open imports (scanning, choosing or importing), or the person already has 1 THEN 409 'finish or wait for the open import first'; ELSE store it, record status scanning, queue the scan; 202 { exportImportId, status }"
    violation: "403, 409, 413 or 422 with the reason"
    source: AC1.4.2, Q2, Q4
  - id: BR5.2
    statement: A file that is not a ChatGPT export is refused whole, with a reason; anything else is read conversation by conversation.
    category: validation
    applies_to: readExport (scan)
    trigger: the export.scan job
    logic: "the conversation files are the top-level entries named exactly conversations.json, or conversations-NNN.json (three or more digits, read in name order) when ChatGPT splits a large export; IF the zip cannot be opened, holds no conversation file, or a conversation file is not a JSON array THEN status refused with the matching reason ('not a zip', 'no conversations.json: this is not a ChatGPT export', '<file> is not a list of conversations'); IF any BR7.2 limit is broken THEN refused with that limit's reason; ELSE record projectsFound and counts, status choosing"
    violation: "refused, with the reason on the import report"
    source: AC1.4.3, Q5, NFR5
  - id: BR5.3
    statement: Each conversation is checked on its own; valid ones are imported and each skipped one is reported with its reason.
    category: validation
    applies_to: readExport (import)
    trigger: the export.import job
    logic: "for each conversation in a chosen project: IF its JSON is over 20 MB THEN problem too-large and the parser skips past it without holding it; IF it has no id THEN missing-id; IF it has no message tree or no current branch THEN missing-messages; IF a message cannot be read THEN unreadable-message (the rest of that conversation is still used); IF a user or assistant message has no readable time THEN bad-time and that message is dropped (BR4.2); IF the whole conversation yields no text THEN empty; otherwise hand over one document per UTC day (BR4.1); counts record conversations, imported, unchanged (U8 found the same hash), skipped and outsideProjects"
    violation: "skipped conversations are listed in problems (at most 1,000 listed, the rest counted)"
    source: AC1.4.3, Q5
  - id: BR5.4
    statement: The zip is deleted as soon as it is no longer needed.
    category: policy
    applies_to: ExportImport.objectKey
    trigger: status becomes done, refused or failed, or stays choosing for 7 days
    logic: "delete the stored zip and clear objectKey; a choosing import untouched for 7 days becomes failed 'no projects were chosen within 7 days'; U8's daily source.orphan-cleanup also deletes any export object with no open ExportImport, so a failed delete is retried; the documents themselves follow the sensitive-content policy like any source"
    violation: none
    source: Q4, NFR5
  - id: BR5.5
    statement: The uploader and the organisation's Admins can see each import's report.
    category: authorization
    applies_to: ExportImport
    trigger: GET /connections/{connectionId}/exports and GET /exports/{exportImportId}
    logic: "show status, projectsFound, projectsChosen, counts, problems and refusedReason; never conversation text; IF the person is neither the uploader nor an Admin THEN 404"
    violation: 404 not-found
    source: AC1.4.3, Q5
  - id: BR5.6
    statement: A newer export updates what an earlier one brought in, and never removes anything.
    category: policy
    applies_to: readExport (import)
    trigger: an export of the same account is imported again
    logic: "documents match on externalId (BR4.1); U8's content hash decides unchanged, or a new version whose changed part alone goes to extraction (AC1.7.2); a conversation missing from the newer export stays (BR3.3)"
    violation: none
    source: AC1.7.2, Q6
  - id: BR5.7
    statement: An import that stops part-way can run again safely from the start.
    category: policy
    applies_to: export.import job
    trigger: a failed or interrupted import
    logic: "the job is retried by U8's runner (3 tries); already-stored days come back unchanged by hash; after the last try status failed with a reason that names no content"
    violation: "status failed; the uploader can upload the file again"
    source: FR5.8

  # BR6 Contract and core changes (additive)
  - id: BR6.1
    statement: C4 gains an optional way for a kind to take export files, and U8 gains the export upload, its record, its two jobs and its report.
    category: policy
    applies_to: "C4, U8"
    trigger: U13's Code Generation
    logic: "C4: optional manifest field exportImport { label, mediaTypes, maxBytes }; optional operation readExport({ file, mode: scan | import, projectsChosen? }, ctx) yielding, in one pass, ProjectFound, Document (a FetchedDocument plus its scopeId) and Problem entries; file is a random-access reader { size, read(offset, length) } over the stored object (range reads), because a zip's directory is at its end and cannot be trusted from a forward stream; a kind with exportImport must implement readExport (start-up check). U8: ExportImport table with row-level security; POST /connections/{id}/exports, GET /connections/{id}/exports, GET /exports/{id}, PUT /exports/{id}/projects; job export.scan (no sync run: it reads only, and stores nothing but ExportImport fields) and job export.import (BR6.4)"
    violation: "the start-up check refuses a kind that declares exportImport without readExport"
    source: FR5.1, FR5.5, Q2
  - id: BR6.2
    statement: testConnection may report no external account, so an export-only connection is never mistaken for another organisation's.
    category: policy
    applies_to: "C4 testConnection, U8 connections-service"
    trigger: creating, retesting or changing a connection's credentials
    logic: "the C4 return type becomes { externalAccountId: string | null }; IF null THEN U8 skips the one-account-one-organisation check for that connection; switching an API connection to export-only (both fields emptied) sets the account to null and stops the API listing, keeping stored documents; switching export-only to API runs the conflict check on the new account as on create (409 connection-conflict when another organisation has it) and the next check starts a full listing; a retest that returns a different non-null account is refused as today"
    violation: "409 connection-conflict"
    source: FR5.1, Q1
  - id: BR6.3
    statement: An export's chosen projects become the connection's scopes, so U8's scope rules cover export documents too.
    category: policy
    applies_to: "U8 connection scopes"
    trigger: choosing projects for an export (BR2.2)
    logic: "each chosen ChatGptProject not already a scope is added to the connection's scopes with its label (the one way a scope joins without coming from describeScopes); the scope filter in the sync path then accepts the export's documents; removing a project scope in Settings removes its documents, as for any scope; on an API connection an added project is also synced by the API from the next check, if the API shows it"
    violation: "422 when the connection would pass 100 scopes (BR2.3)"
    source: Q2, Q3, Q8
  - id: BR6.4
    statement: An export import runs as its own sync run that shares the connection's run claim but never its health.
    category: policy
    applies_to: "export.import job, U8 sync runs"
    trigger: export.import starts
    logic: "start a sync run with the new trigger 'export' through the same start route; it takes the connection's run claim, so it waits while an API check holds it (the job is deferred, not failed) and an API check waits for it; the claim is renewed at every page-commit, so a long import keeps it; documents go through the same page-check and page-commit as any run; the run's finish records counts on the ExportImport and does NOT update connection health, lastSyncAt or lastError: a bad export fails only its import, and an API failure never fails an import"
    violation: none
    source: FR5.8, Q2
  - id: BR6.5
    statement: An export-only connection is not scheduled.
    category: policy
    applies_to: U8 scheduler
    trigger: the 1-minute scheduler pass
    logic: "IF the connection's kind declares exportImport and its stored credentials are empty THEN never queue connection.sync for it (no empty runs every 2 minutes); Sync now answers 409 'this connection imports export files only'"
    violation: 409 for Sync now
    source: FR5.5

  # BR7 Safety (NFR5, NFR6)
  - id: BR7.1
    statement: U13 only reads, only from OpenAI's Compliance API, and logs no content.
    category: constraint
    applies_to: every call
    trigger: always
    logic: "every network call is a GET to the Compliance API's host through ctx.fetch; the API key goes only in the Authorization header; no message, title or name is logged or put in an error"
    violation: "a lint rule and a test refuse any other way out (as U12)"
    source: NFR5, NFR6
  - id: BR7.2
    statement: An export is read as data only.
    category: constraint
    applies_to: readExport
    trigger: always
    logic: "only the BR5.2 conversation files are read, inflated in memory as a stream and parsed with a streaming JSON parser; entry names are matched exactly (case-sensitive, top level, no './', '..' or '/' prefixes); IF two entries share a conversation file name THEN refused 'the zip holds the same file twice'; IF a conversation file is encrypted, or uses a method other than stored or deflate THEN refused 'the zip uses encryption or compression we do not read'; actual inflated bytes are counted while reading (sizes the zip claims are not trusted): IF the conversation files together pass 2 GB, or any one inflates to more than 100 times its stored size THEN stop and refuse 'the export is too large to read safely'; IF the zip lists more than 100,000 entries THEN refused the same way; nested zips and every other entry are ignored; no entry is written to disk or followed as a path; HTML, links and code in messages stay plain text"
    violation: "refused, with the reason on the import report"
    source: NFR5
```

## Summary

| Group | Rules | What they settle |
|---|---|---|
| BR1 Connecting | BR1.1 to BR1.4 | One kind; API (Enterprise key and workspace) or export-only; plain-word refusals |
| BR2 Choosing projects | BR2.1 to BR2.3 | API projects, or per-export choice; "API can't show projects" says so; at most 100 |
| BR3 Listing | BR3.1 to BR3.4 | API check every 2 minutes from 29 days back; nothing outside chosen projects (fail closed when the project is unknown); no deletions |
| BR4 Documents | BR4.1 to BR4.4 | One conversation day per document, built the same canonical way from both sources; a day never shrinks |
| BR5 Export files | BR5.1 to BR5.7 | Upload rules and open-import caps; refuse whole vs per-conversation problems; report; zip deleted and swept; updates; safe retries |
| BR6 Core changes | BR6.1 to BR6.5 | C4 `exportImport` and `readExport` (random-access file); `externalAccountId` may be null; chosen projects become scopes; export runs share the claim but not health; export-only connections not scheduled |
| BR7 Safety | BR7.1, BR7.2 | Read-only, one host, no content in logs; zip limits counted on actual bytes |
