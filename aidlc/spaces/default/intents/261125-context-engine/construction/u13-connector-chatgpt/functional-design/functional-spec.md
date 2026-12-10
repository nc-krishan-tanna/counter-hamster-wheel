# Functional Specification — U13 ChatGPT projects connector

Source of truth for U13's workflows and the export import's lifecycle. Data shapes are in `entities.md` and decision logic in `rules.md`; the two views at the end are derived from them. Answers are in `functional-design-questions.md`.

This Unit implements **US1.4 Bring in ChatGPT projects** (`inception/user-stories/stories.md`): AC1.4.1, AC1.4.2 and AC1.4.3. U19 builds the Settings screens for it (shared story).

It settles requirements assumption **A6** and the C4 open question. Checked 2026-12-09:
- Automated access exists only as OpenAI's Compliance API, for ChatGPT Enterprise.
- Every plan can export a person's data.

U13 builds both ways in (Q1 B).

## Where U13 sits

```mermaid
flowchart LR
  Admin -- "connection: Compliance key + workspace, or none" --> API[api: U8 connections]
  Person -- "export .zip (up to 200 MB)" --> API
  API -- "zip" --> Store[(object store)]
  API -- "connection.sync / export.scan / export.import" --> Worker[worker: U8 jobs]
  Worker -- "C4 calls" --> U13[U13 connector]
  U13 -- "GET (read only)" --> OpenAI[OpenAI Compliance API]
  Worker -- "random-access reader over the zip" --> U13
  Worker -- "pages of documents" --> API
  API -- "content.changed" --> U9[U9 extraction]
```

Text fallback:
- An Admin creates the connection in U8, with Compliance API credentials or none.
- People upload export zips through U8's api, which stores them.
- U8's worker jobs call U13:
  - the regular sync for the API;
  - `readExport` with a random-access reader over the zip for exports.
- Documents go back through U8's page-check and page-commit path, and U9 extracts from them.

## Workflows

### W1 Connect (AC1.4.1, AC1.4.2)
1. An Admin adds a "ChatGPT projects" connection in Settings (U19).
2. They either:
   - fill in the Compliance API key and workspace id (Enterprise), or
   - leave both empty (export-only) (BR1.2).
3. U8 calls `testConnection`:
   - export-only passes with no account (BR6.2);
   - API credentials are proven against the workspace's logs (BR1.3).
4. A refusal is shown in plain words and nothing is saved (BR1.4).

### W2 Choose projects: API connection (AC1.4.1)
1. U8 calls `describeScopes`, which lists the workspace's projects (BR2.1).
2. If the API cannot show projects, the connection says so (not-supported) and stays usable for exports (Q7 A).
3. The Admin chooses up to 100 projects (BR2.3).

### W3 API sync (AC1.4.1)
1. U8 queues `connection.sync` on its fixed 2-minute interval for a kind without push, or on Sync now. The cursor keeps each check to the events since the last one (BR3.1).
2. `listChanges` reads the conversation-message log events after the cursor. On the first run, or after a scope change, it reads from the start of the UTC day 29 days ago, never the oldest, partly kept day (BR3.1, BR4.4).
3. It keeps only conversations in chosen projects. A conversation whose project cannot be found is skipped: fail closed (BR3.2, BR3.4).
4. It emits one upsert per conversation day.
5. U8 calls `fetchDocument` for each upsert. U13 rebuilds that day from the events the API still holds (BR4.3, BR4.1, BR4.2).
6. U8 de-duplicates by content hash, stores, and publishes `content.changed`.
7. No deletion is ever reported (BR3.3).

### W4 Export upload and scan (AC1.4.2, AC1.4.3)
1. A Contributor or above uploads a zip to the connection, within the open-import caps (BR5.1). U8 stores it and records an ExportImport with status `scanning`.
2. The `export.scan` job hands `readExport`, in `scan` mode, a random-access reader over the stored zip. It opens no sync run (BR5.2, BR6.1, BR7.2):
   - **Not an export:** status `refused`, with the reason.
   - **An export with no project conversations:** `refused` (BR2.2).
   - **Otherwise:** `projectsFound` (each with its conversation count) and status `choosing`.
3. The uploader, or an Admin, chooses projects (BR2.2, BR2.3). The chosen projects join the connection's scopes (BR6.3), the status becomes `importing`, and `export.import` is queued.

### W5 Export import (AC1.4.2, AC1.4.3)
1. `export.import` starts a sync run with trigger `export` and takes the connection's run claim (BR6.4).
   - While an API check holds the claim, the job is deferred, not failed.
   - The claim is renewed at every page commit.
2. It hands `readExport`, in `import` mode, the reader and the chosen projects.
3. For each conversation in a chosen project:
   - valid days come out as documents (BR4.1, BR4.2);
   - unreadable or oversized parts come out as problems (BR5.3);
   - conversations outside the chosen projects are only counted (BR3.2).
4. U8 batches the documents into pages and commits them through the run's page-check and page-commit. The project scopes added in W4 let them through U8's scope filter, and the content hash decides `unchanged` or a new version (BR5.6).
5. The run's finish records counts and problems on the ExportImport and leaves connection health alone (BR6.4). The status becomes `done`, and the zip is deleted (BR5.4).
6. If the job fails part-way, U8 retries it from the start, safely (BR5.7).

**Departure from Q2 A's wording (for your approval).** Q2 A said the connection's next regular sync reads the stored export. This design keeps everything else Q2 A chose: the connection, one document per conversation, and the normal de-duplication and commit path. But the export is read by its own `export.import` job, through a new optional `readExport` operation, rather than by `listChanges` in the regular sync. The reasons:
- `listChanges` works page by page from a cursor, so it would re-read a 200 MB zip for every page.
- A separate job can be retried on its own.
- A bad file then fails only its import, never the connection.

### W6 Older history for an Enterprise workspace (Q8 A)
1. The Admin, or a person, uploads an export to the same API connection (W4, W5).
2. Conversation days match by `externalId`, so a day the API sync already stored comes back `unchanged`, and only older days are new.

### W7 Import report (AC1.4.3)
1. The uploader and Admins see each import:
   - status;
   - projects found and chosen;
   - counts: conversations, imported, unchanged, skipped and outside projects;
   - the problem list (up to 1,000 entries) with each skipped conversation's title and reason;
   - a refused reason, where there is one.
2. The report never shows conversation text (BR5.5).

### Errors in every workflow
- **API calls:** each failure maps to a C4 code (BR1.4). U8 isolates the failing connection from the others (FR5.8).
- **Export jobs:** an export run does not update connection health, so it fails only its own import. An API failure never fails an import (BR6.4).
- **Export-only connections:** never scheduled, and Sync now answers 409 (BR6.5).
- **Credentials switch:** a switch between API and export-only follows BR6.2.

## ExportImport lifecycle

```mermaid
stateDiagram-v2
  [*] --> scanning: upload accepted (BR5.1)
  scanning --> refused: not an export, too large, or no project conversations (BR5.2, BR2.2)
  scanning --> choosing: projects found
  choosing --> importing: projects chosen (BR2.2)
  choosing --> failed: nothing chosen in 7 days (BR5.4)
  importing --> done: all conversations read (BR5.3)
  importing --> failed: 3 tries failed (BR5.7)
  refused --> [*]
  done --> [*]
  failed --> [*]
```

Text fallback:
- scanning → refused, or scanning → choosing;
- choosing → importing, or choosing → failed (after 7 days);
- importing → done, or importing → failed (after 3 tries).

The zip is deleted on entering `refused`, `done` or `failed`.

## Cursor lifecycle (API connections)

| Situation | Cursor |
|---|---|
| First sync, the projects chosen changed, or a switch from export-only to API | null, so the listing reads from the start of the UTC day 29 days ago |
| After each page | `apiSince` = the newest event time read |
| Export-only connection | none: not scheduled (BR6.5), and `listChanges` returns no changes |

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
  ChatGptManifest ||--o| ComplianceCredentials : declares
  ChatGptManifest ||--|| ExportImportSpec : declares
  Connection ||--o{ ExportImport : "receives exports"
  ExportImport ||--o{ ImportProblem : reports
  ChatGptProject ||--o{ ConversationDay : groups
  Connection ||--o{ ConversationDay : "stores (U8 source documents)"
```

## Rules summary (derived from `rules.md`)

| Rule | In short |
|---|---|
| BR1.1 to BR1.4 | One kind. An Enterprise key with its workspace, or export-only. Refusals in plain words. |
| BR2.1 to BR2.3 | Projects come from the API or per export. When the API can't show projects, it says so. At most 100. |
| BR3.1 to BR3.4 | The 2-minute API check reads from 29 days back. Nothing outside the chosen projects; fail closed when a conversation's project is unknown. No deletions. |
| BR4.1 to BR4.4 | One conversation day per document, built canonically (current branch, whole-second UTC times) from both sources. A day never shrinks. |
| BR5.1 to BR5.7 | A zip of up to 200 MB, with caps on open imports. A file that isn't an export is refused whole; otherwise each conversation is checked on its own. Report, zip deletion and sweep, updates and retries. |
| BR6.1 to BR6.5 | C4 `exportImport` and `readExport` (random-access reader). `externalAccountId` may be null, including on a credentials switch. Chosen projects become scopes. An export run shares the claim but not health. Export-only connections are not scheduled. |
| BR7.1, BR7.2 | Read-only, one host, no content in logs. Zip limits are counted on actual bytes; strict entry names; no encryption. |

## Hand-offs and follow-ups
- **U19:**
  - the connection form's "leave both empty for export-only" hint;
  - the export upload button and project picker on the connection;
  - the import report;
  - help on where ChatGPT's export lives (Settings > Data controls > Export).
- **U8:** owns the new ExportImport table, routes and jobs (BR6.1). Each new route and job type needs an isolation test (NFR14). U8 also owns these changes:
  - the `export` sync-run trigger and its no-health finish (BR6.4);
  - adding scopes from an export (BR6.3);
  - skipping export-only connections in the scheduler (BR6.5);
  - the nullable account in `connections-service` (BR6.2);
  - export objects in `source.orphan-cleanup` (BR5.4).
- **U9:** nothing new. ConversationDay documents are ordinary sources.

## Contract changes (additive, made in U13's Code Generation)
- **C4:**
  - optional manifest field `exportImport`;
  - optional operation `readExport`, required when `exportImport` is set; its file input is a random-access reader;
  - the `testConnection` return type becomes `{ externalAccountId: string | null }`.
- **C1:**
  - `POST /connections/{connectionId}/exports` (multipart, `Idempotency-Key`; `202`, or `403`, `409`, `413`, `422`);
  - `GET /connections/{connectionId}/exports`;
  - `GET /exports/{exportImportId}` (`404` to anyone but the uploader or an Admin);
  - `PUT /exports/{exportImportId}/projects` (`404` the same way);
  - Sync now on an export-only connection answers `409`.
- **C3:**
  - job types `export.scan { exportImportId }` and `export.import { exportImportId }`;
  - `connection.sync`'s trigger list gains `export` (the sync run that `export.import` opens).

## Assumptions to confirm in Code Generation
- **[assumption] Compliance API shape.** The current Compliance API lists conversation-message log events per workspace, after a given time, with each event carrying its conversation id, author role, text parts and creation time. Whether an event, or another endpoint, names the conversation's **project** is unconfirmed: BR2.1 and Q7 A cover the case where it does not. Confirm against OpenAI's current reference before building BR1.3, BR2.1, BR3.1 and BR4.3.
- **[assumption] Export shape.** `conversations.json` is a list of conversations, each with an id, a title, creation and update times, and a `mapping` tree of messages (author role, content parts, create time).
  - A conversation in a project carries the project's id. Today the field is `gizmo_id` with a `g-p-` prefix.
  - The project's name may not be in the export, which is why a label can fall back to the id (entities ChatGptProject).
  - Confirm with a real export and a checked-in synthetic fixture. Never commit a real export.
- **[assumption] Sharded exports.** Large exports may split their conversations into `conversations-NNN.json` files. BR5.2 accepts both layouts, so this needs only a fixture once a real sharded export is seen.
- **[assumption] Regenerated answers.** The Compliance API may log a regenerated answer that the export's current branch drops. BR4.4 accepts at most one extra version for such a day.
