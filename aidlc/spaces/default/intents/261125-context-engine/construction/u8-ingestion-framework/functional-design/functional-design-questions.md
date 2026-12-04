# Functional Design Questions — U8 ingestion framework

U8 builds the part every source goes through: the standard connector contract (C4) and the connection lifecycle, choosing what each connection reads, file upload, storing source documents under the sensitive-content policy, publishing `content.changed` jobs, and connection health with failure isolation. Stories: US1.5, US1.8, US1.9 and U8's share of US6.5 (FR5.1, FR5.6 to FR5.8, FR12.2, FR12.4, NFR6, NFR10, NFR13). The real Google, Microsoft, Slack and ChatGPT connectors are U10 to U13; the Settings screens are U19.

Already settled and carried forward, not asked again:
- The connector contract is C4: `describeScopes`, `testConnection`, `listChanges` (incremental, with a cursor), `fetchDocument`. A connector never writes to the database or calls the API; U8 reads credentials from the secret store and passes them in; connectors never log them.
- U8 computes the content hash and publishes `content.changed` (source document id, connection id, content hash, time saved in the source) only when the hash changed. Job payloads hold ids and hashes, never content (C3, NFR6).
- Sync runs as `connection.sync` jobs in `worker`, one per connection, enqueued by a scheduler per active organisation; nothing syncs while the organisation is suspended (C3, Tenancy).
- Each connection and its credentials belong to one organisation; a Google or Microsoft tenant or Slack workspace already connected to another organisation is refused (components: Ingestion).
- Admins manage connections and choose scopes (FR12.4). Readers cannot upload (AC1.5.3); Contributors and above can.
- `POST /uploads` requires an `Idempotency-Key` (C1).
- The sensitive-content policy has two values today: `keep-raw-admin-only` (default) and `discard-raw-keep-excerpt` (U2). Excerpts behind items follow the item's visibility (FR12.2, U3 `visibleSources`).
- Logs never hold item or source content (NFR6). A failing connection never stops the others, approvals, browsing or answers (FR5.8, NFR10). Connections are not part of the readiness check (C8).

## Q1. [Product owner] How often each connection checks for new content

Extraction must raise 95% of proposals within 5 minutes of the content being saved in the source (NFR1), and U9 needs part of that time. How often should each enabled connection look for changes?

A. Every 2 minutes (leaves about 3 minutes for extraction); a connector may add instant push notifications later
B. Every minute
C. Every 5 minutes (simpler on provider rate limits, but most proposals would miss the 5-minute target)
X. Other (please specify)

[Answer]: X. can this not just be done in an event based manner? with a manual sync/fetch option (settled by the follow-up in Q9)

## Q2. [Product owner] When a connection counts as failed, and who is told

Settings must show a failed connection with its reason and last good sync (AC1.9.1), and the map shows a banner after an hour of failure (AC1.9.3). When should a connection switch to "failed"?

A. At once when access is refused or expired (the Admin must act); after 3 syncs in a row fail for passing reasons (provider down, rate limits). Admins get one notification when it fails and one when it recovers
B. At once on any failed sync; Admins notified each time
C. As A, but Admins are not notified; they see it in Settings and on the map banner only
X. Other (please specify)

[Answer]: A

## Q3. [Product owner] Which files people can upload

AC1.5.1 names PDF and Word. Which files should upload accept, and how large?

A. PDF, Word (.docx), plain text and Markdown, up to 25 MB each
B. As A, plus PowerPoint (.pptx) and Excel (.xlsx)
C. PDF and Word only, up to 10 MB each
X. Other (please specify)

[Answer]: B

## Q4. [Product owner] What the sensitive-content setting covers

FR12.2 speaks of "sensitive content from chat and transcripts". Synced documents and uploaded files also have full text. Which content should the setting (keep raw content for Admins only, or discard it and keep only excerpts and a link) apply to?

A. Everything brought in: chat messages, transcripts, synced documents and uploaded files
B. Chat messages and transcripts only; documents and uploads always keep their full text, visible to Admins and to the person who uploaded them
C. Chat messages and transcripts only; documents and uploads always keep their full text, visible to every signed-in person with Contributor role or above
X. Other (please specify)

[Answer]: A

## Q5. [Product owner] Switching to "discard raw content" when content is already stored

AC6.5.2 says that after Alex switches to discarding raw content, newly extracted content keeps only the excerpt and a link. What should happen to raw content stored before the switch?

A. Delete it too, in the background, once the switch is saved; Settings says so before Alex confirms
B. Keep it; only new content is affected
C. Ask Alex at the moment of switching whether to delete what is already stored
X. Other (please specify)

[Answer]: C

## Q6. [Product owner] Turning a connection off, narrowing its scope, and content deleted at the source

Approved items cite source documents as evidence (US1.6), so stored sources are not just a cache. What happens to already stored content in these cases?

A. Turning a connection off, or removing a folder or channel from its scope, stops further syncing and keeps what is stored. A document deleted at the source is marked "deleted at source" and kept. A separate "remove connection" deletes its credentials and raw content but keeps the excerpts and links behind items
B. As A, but without a "remove connection" action: connections can only be turned off
C. Turning a connection off or narrowing its scope deletes the stored content from that connection or scope; items keep their excerpts only
X. Other (please specify)

[Answer]: A

## Q7. [Developer] How a new kind of connection is added

US1.8 asks that a new connection be added with no core change, and that one breaking the contract be refused with a clear reason. How should a new connection kind be added?

A. As a code module in `worker` (or an npm package) listed in one connector registry file; at start-up U8 checks each against the contract and refuses a broken one with its reason, which Settings shows. The contract documentation is generated from the same definition
B. As a package dropped into a folder and loaded at run time without rebuilding the image
C. As a separate service that speaks the contract over HTTP
X. Other (please specify)

[Answer]: A

## Q8. [Developer] Where raw files and transcripts are stored

The domain design names an object store for raw files and transcripts, but there is none in the containers yet (today there is PostgreSQL only). Where should U8 keep raw content?

A. In an S3-compatible object store behind a small storage interface: MinIO as a new container in the local and self-hosted setup, any S3-compatible service when hosted
B. In PostgreSQL, behind the same small storage interface, so self-hosters run nothing new; an object store can be added later by writing a second adapter
C. On a disk volume mounted into `worker` and `api`
X. Other (please specify)

[Answer]: A

## Q9. [Product owner] Event-based syncing with a manual "Sync now" (follow-up to Q1)

You asked for event-based syncing with a manual sync option. Google Drive, Microsoft Graph and Slack can all push change notifications, but only to a web address the provider can reach from the internet; they also drop or expire notifications from time to time (Drive and Graph subscriptions must be renewed every few days). A self-hosted copy behind a firewall has no such address. Uploads and ChatGPT export imports are already events. How should syncing work?

A. Events first: where the copy has a public address, each connector subscribes to its provider's change notifications and a notification starts a sync of that connection at once; a safety sync every 15 minutes catches anything missed. Without a public address, the connection checks every 2 minutes instead. Every connection also has a "Sync now" button for Admins
B. Events only, plus "Sync now": no scheduled checks at all. A copy without a public address syncs only when an Admin presses "Sync now", and a missed notification is only caught by the next one
C. Scheduled checks every 2 minutes, plus "Sync now"; provider notifications can be added later per connector
X. Other (please specify)

[Answer]: A (as refined in chat: connectors push where they can, including Slack through Socket Mode without a public address; safety check every 15 minutes, every 2 minutes where push is impossible; push itself is added per connector in U10 to U13)

## Consolidated Summary Confirmation

- Syncing is event-first: a connector that can push changes starts a sync of its connection at once; a safety check runs every 15 minutes, or every 2 minutes where push is impossible; Admins have "Sync now". U8 builds the contract and plumbing for both; each connector unit adds its provider's push (Q1, Q9).
- A connection becomes failed at once when access is refused or expired, or after 3 syncs in a row fail for passing reasons; Admins get one notification on failure and one on recovery (Q2).
- Upload accepts PDF, Word, PowerPoint, Excel, plain text and Markdown, up to 25 MB each (Q3).
- The sensitive-content setting applies to everything brought in: chat, transcripts, synced documents and uploads (Q4).
- When an Admin switches to "discard raw content", they choose at that moment whether raw content already stored is deleted too (Q5).
- Turning a connection off or narrowing its scope stops syncing and keeps what is stored; a document deleted at the source is marked and kept; a separate "remove connection" deletes credentials and raw content but keeps excerpts and links behind items (Q6).
- New connection kinds are code in the worker's connector registry, checked against the contract at start-up; a broken one is refused with its reason shown in Settings (Q7).
- Raw files and transcripts go to an S3-compatible object store behind a small storage interface: MinIO in the local and self-hosted setup, any S3-compatible service when hosted (Q8).

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
