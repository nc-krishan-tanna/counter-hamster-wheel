# Functional Specification — u9-extraction

**Unit:** U9 `u9-extraction` (service). **Stories** (`inception/user-stories/stories.md`): US1.6 Turn new content into proposals, US1.7 Avoid duplicate proposals. **Requirements:** FR6.1 to FR6.4, NFR1 (95% of proposals within 5 minutes). **Contracts:** C1 (REST `/v1`), C3 (job `content.changed`), C5 (AI gateway). Data shape: `entities.md`. Decision logic: `rules.md`. This file is the source of truth for the workflows and state machines.

## Scope

U9 builds:
- the `content.changed` handler in `worker`: read the new passages, ask the model, match, then raise, join or record;
- the records it needs in `api` (runs, read passages, statements, sightings, item strength) and the internal routes the worker uses to reach them;
- the additions to U6 proposals (an excerpt on each source, the unsure mark, the re-raised link) and to U3 item reads and search ("Seen in N places" and the ranking boost);
- the waiting-content warning to Admins, and the hold that stops U8 purging text that is still waiting;
- showing the excerpt, the unsure mark and "Seen in N places" on U19's review screen and proposal detail (small additions to screens that already exist).

U9 does not build: the connectors (U10 to U13); U8's text storage and passage index; U6's review and routing; the item page's full source list (U18).

## Decisions from the questions

| Question | Answer | Where it lands |
|---|---|---|
| Q1 Owner of a new item | The source's author when they are a member; otherwise the Approvers and Admins pool (U6's existing pool for unowned items, which includes Admins) | BR6.5 |
| Q2 What becomes a proposal | High raises; medium raises marked "unsure"; low is dropped | BR3.1, BR6.6 |
| Q3 Repeats | The person's GitHub model: a repeat of what is already approved is already "in main", so it adds strength instead of a proposal | BR5.1, BR5.2 |
| Follow-up 1 Strength | "Seen in N places" shown, and a small ranking boost | BR7.1, BR7.2 |
| Follow-up 2 Rejected repeats | Raised again after 2 new sightings | BR5.3 |
| Q4 Model down for long | Keep the text and wait however long; warn Admins after a day | BR2.2, BR2.3 |

Settled without a question: only changed passages are re-read, using U8's passage hashes (BR1.2); the idempotency key per statement per version (BR6.3).

## Workflows

### WF1 Read a new version (`content.changed`)

1. The worker takes `content.changed { sourceDocumentId, connectionId, contentHash, changedAt }` (C3).
2. It asks `api` to open a run for (document, hash) (BR1.1). `done`, `gone` or `superseded`: the job ends. `failed`: a retry created after the run ended resets it (BR1.5), otherwise the job ends. `waiting` or new: carry on.
3. Another run of this document is reading: defer 30 seconds (BR1.4). A newer version has been announced: the run ends `superseded`, go to step 11.
4. It fetches the version through U8's `GET /internal/ingestion/source-documents/{id}/versions/{contentHash}`. `gone`: the run ends `gone` (BR1.3), go to step 11.
5. It asks `api` which passage hashes of this document are already read, and keeps the rest (BR1.2), starting after the run's last completed batch. None left: go to step 10.
6. It reads the text from the object store by the version's text key and cuts out the unread passages, each with one neighbour either side as context.
7. For each batch of up to 50 passages (BR8.1), holding the document lock (BR1.4):
   1. The gateway task `extract` gets the batch and a strict output shape: a list of statements, each with its kind (rule, decision or process step), confidence (high, medium, low), the passage it came from and a one-line normalised wording. `unavailable`: the run goes back to `waiting` and the job defers (WF3). `invalid-output`: WF4.
   2. Low-confidence statements are counted and dropped (BR3.1). Statements with the same fingerprint merge (BR5.4).
   3. WF2 handles the rest, up to 4 at a time.
   4. In one transaction: the statements are recorded (upsert on run and fingerprint), the batch's passages are marked read and `batchesDone` moves on (BR1.2).
   5. After 4 minutes of work the job queues itself to carry on and ends (BR8.1).
8. Before each batch the run re-checks for a newer version; if one has been announced, it ends `superseded` after the current batch.
9. The run records its counts.
10. The run ends `done`.
11. The worker releases the version's text through U8's `.../release` route (BR2.5).

### WF2 Decide what one statement does

1. Search terms for the statement come from the gateway task `search-terms` (U14); U3's search runs them as the extraction account and keeps up to 8 candidate items (BR4.1).
2. The gateway task `extract` (a second, short call) compares the statement with the candidates and answers `already-says`, `changes-item` (with the item) or `new-item`, plus related candidates for links.
3. The fingerprint is worked out (BR4.2).
4. Then, in order:
   - `already-says`: add a Sighting to that item (BR5.1). Done.
   - Same-statement check (BR4.2): an equal fingerprint, or else the model's pick among the 10 nearest extracted proposals (same target item, or creating an item; open, changes-requested, out-of-date or rejected).
   - It matches a waiting proposal: lock it, check it is still waiting, add a Sighting (BR5.2). If it was approved meanwhile, act as `already-says` on its item; if withdrawn, carry on to WF5. Done.
   - It matches a rejected proposal (and no waiting one): add a Sighting marked `afterRejection`; if that makes 2 from different sources, raise a new proposal with `reRaisedFrom` (BR5.3). Done.
   - Otherwise raise a new proposal (WF5).

### WF3 Model unavailable

1. The gateway answers `unavailable` with a reason, `not-configured` included.
2. The run stays `waiting` and records the reason; the job is deferred without using an attempt (C3 `DeferError`), after 1, 2, 5, then every 15 minutes.
3. While the run waits, U8's text purge skips this version (BR2.2).
4. Every hour `api` looks at each organisation's oldest waiting run; older than 24 hours means Admins get one notice a day and the Settings AI section shows a banner (BR2.3).
5. When the model answers again, the waiting runs carry on from WF1 step 3, oldest first.

### WF4 Model reply that does not fit

1. The reply fails the output shape: the run uses an attempt and retries the same batch after 1 minute.
2. After 3 attempts the run ends `failed`, the job is dead-lettered and nothing more is raised; earlier batches keep their proposals (BR2.4).
3. An Admin retries it from the failed-jobs screen (U19). That re-sends the same `content.changed` payload as a new job; the handler sees a `failed` run and a job created after it ended, resets the run to `waiting` with attempts 0, and carries on from its last completed batch (BR1.5).

### WF7 An extracted proposal is approved

In U6's apply transaction, U9's hook turns the proposal's own sources and its Sightings into Sightings on the resulting item and recomputes "Seen in N places" (BR7.4).

### WF5 Raise a proposal

1. Build the change: for `changes-item`, the item's new content as the model rewrote it; for `new-item`, title, type (the closest existing item type) and content.
2. Owner of a new item: the author if they match an active member's verified email; otherwise none, which gives the Approvers and Admins pool (BR6.5).
3. Sources: the document's title, url and the passage as excerpt (BR6.2), plus, for a re-raise, every sighting's source.
4. Up to 5 suggested links (BR6.4); `unsure` when the statement was medium (BR6.6).
5. `POST /proposals` on the internal address as the extraction account, origin `extraction`, idempotency key `sourceDocumentId:contentHash:fingerprint` (BR6.1, BR6.3).
6. U6 routes it to its reviewers and U7 notifies them.

### WF6 A source is removed

When U8 removes a source document's content, its ReadPassages and Sightings go, and the counts drop (BR7.3).

## State machines

### ExtractionRun

| From | Event | To |
|---|---|---|
| (none) | `content.changed` for a new (document, hash) | waiting |
| waiting | job runs and takes the document lock | reading |
| waiting | a newer version is announced | superseded |
| reading | model unavailable | waiting |
| reading | invalid reply, attempts left | waiting |
| reading | 3rd invalid reply | failed |
| reading | text gone | gone |
| reading | a newer version is announced (checked before each batch) | superseded |
| reading | all statements handled | done |
| failed | Admin retries the dead-lettered job | waiting (attempts reset) |

`done`, `gone` and `superseded` release the text. `waiting` and `reading` hold it against U8's purge and retention sweeps. A `failed` run does not hold it.

### A statement's outcome

`dropped-low-confidence`, `sighted-item`, `sighted-open-proposal`, `sighted-rejected-proposal`, `re-raised` or `proposed`, set once by WF2 and never changed.

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    SourceDocumentVersion ||--o| ExtractionRun : "read by"
    SourceDocument ||--o| ExtractionDocument : "locked through"
    ExtractionDocument ||--o{ ExtractionRun : "orders"
    ExtractionRun ||--o{ Statement : finds
    SourceDocument ||--o{ ReadPassage : "has read"
    Statement }o--o| Proposal : "raises or joins"
    Statement ||--o{ Sighting : "recorded as"
    Sighting }o--|| SourceDocument : "points at"
    Sighting }o--o| Item : supports
    Sighting }o--o| Proposal : supports
    Item ||--o| ItemStrength : "seen in N places"
```

Text fallback: a source document version is read by at most one run; a document has one extraction record that orders its runs; a run finds statements; a document has read passages; a statement raises or joins at most one proposal and is recorded as zero or more sightings; a sighting points at one source document and supports one item or one proposal; an item has one strength count.

## Rules summary (derived from `rules.md`)

Intake: each version once, only unread passages, one document at a time with the newest version winning, Admin retry restarts a failed run (BR1). Model: the organisation's own, wait however long when it is down with the text held, warn after a day, 3 tries on bad replies (BR2). Confidence: high raises, medium raises "unsure", low dropped (BR3). Matching against up to 8 readable items, and the same statement found by exact wording or by the model among the 10 nearest extracted proposals (BR4). Repeats: approved means a sighting, waiting means join, rejected means raise again after 2 new sightings (BR5). Proposals: through U6 as the extraction account, excerpt and link per source, author or pool as owner, up to 5 links, internal routes checked (BR6). Strength: "Seen in N places" for everyone, sources and excerpts for Admins and owners, a capped ranking boost, carried over on approval (BR7). Timing: read at once, 4 statements at a time, yield after 4 minutes, measured from the source's save (BR8).

## Contract changes (additive)

- **C1 proposals (U6's tag):** each item of `changes.sources` gains `excerpt` (string, max 1000, optional). Proposal reads gain `unsure` (boolean), `reRaisedFrom` (proposal id or null) and `sightings` (`{ count, sources: [{ title, url, excerpt, seenAt }] }`). `POST /proposals` accepts `unsure` and `reRaisedFrom` only from the extraction service account (`403` otherwise).
- **C1 items (U3's tag):** item reads gain `placesSeen` (integer, everyone who can see the item) and `sightings` (title, link, excerpt; Admins and the item's owners only, BR7.1). Search results gain `placesSeen`.
- **C1 internal (new tag `extraction`, owner U9), worker credential and `X-Organisation-Id`, checks and errors per BR6.7:** `POST /internal/extraction/runs` (open, resume or reset a run; answers its state, `batchesDone` and whether a newer version exists), `POST /internal/extraction/runs/{runId}/claim` (take the document lock or answer `busy`), `GET /internal/extraction/source-documents/{id}/read-passages`, `POST /internal/extraction/runs/{runId}/batches` (record a batch's statements and outcomes, mark its passages read, move `batchesDone`, one transaction), `POST /internal/extraction/sightings`, `GET /internal/extraction/proposals/nearby?targetItemId=<id>|new` (the 10 most recent extracted proposals for that target in open, changes-requested, out-of-date or rejected states, for BR4.2), `POST /internal/extraction/runs/{runId}/finish` (end as done, gone, superseded or failed; only from `reading`, or `waiting` for superseded).
- **C3:** `content.changed` gains its consumer in `worker`. U8's `source.purge-raw` and `source.retention` sweep queries skip versions with a `waiting` or `reading` run (a change to U8's code, made in U9); `source.remove-content` is unchanged and its runs end `gone`. A dead-lettered `content.changed` retried by an Admin resets its run (BR1.5). New `api` job `extraction.backlog-check {}` every hour (BR2.3).
- **U6 apply hook:** U6's apply transaction calls U9 to move an approved extracted proposal's sources and sightings to the item (BR7.4). In-process, no new contract.
- **C5:** the `extract` task gains its two output shapes (statements; match). No new task.

## Acceptance criteria

| AC | How U9 meets it |
|---|---|
| AC1.6.1 | WF1 and WF5: read at once, raised through U6 to the owner's inbox (BR8.1, BR6.1, BR6.5) |
| AC1.6.2 | Excerpt and link on each source (BR6.2) |
| AC1.6.3 | Gateway `extract` with the organisation's chosen model (BR2.1) |
| AC1.6.4 | Wait and keep the text while the model is down (BR2.2, BR2.3) |
| AC1.7.1 | One run per version, one document at a time, idempotency key, merge within a run (BR1.1, BR1.4, BR6.3, BR5.4) |
| AC1.7.2 | Only unread passages read, marked per batch (BR1.2, BR1.4) |
| AC1.7.3 | Same statement recognised in any wording and joined across sources (BR4.2, BR5.2, BR7.4) |
