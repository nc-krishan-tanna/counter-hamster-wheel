# Entities — U13 ChatGPT projects connector

Source of truth for the shapes U13 handles. U13 is a library inside `worker` that follows the C4 connector contract (`connectors/docs/connector-contract.md`, `inception/contract-design/contract-summary.md` C4). It has two ways in:

- **Compliance API** (ChatGPT Enterprise only; Q1 B);
- **export file** an Admin or Contributor uploads to the connection (every plan; Q2 A).

Both produce the same documents. U8 keeps the connection, its scopes, the cursor, the stored export files and the documents. The only new store is U8's `ExportImport` record (an additive U8 change, BR6.1).

Inputs:
- `inception/units-generation/unit-of-work.md` (U13)
- `inception/units-generation/unit-of-work-story-map.md` (US1.4, shared with U19)
- `inception/user-stories/stories.md` (AC1.4.1 to AC1.4.3)
- `inception/requirements-analysis/requirements.md` (FR5.5, FR5.7, FR5.8, NFR5, NFR6, assumption A6)
- `inception/domain-design/components.md` (Ingestion)
- `inception/contract-design/contract-summary.md` (C4)

Answers are in `functional-design-questions.md` (Q1 to Q8).

```yaml
entities:
  - name: ChatGptManifest
    description: The registry entry U8 checks at start-up.
    attributes:
      - { name: kindId, type: string, required: true, allowed: [chatgpt-projects] }
      - { name: displayName, type: string, required: true, allowed: ["ChatGPT projects"] }
      - { name: contractVersion, type: integer, required: true, allowed: [1] }
      - { name: scopeKinds, type: "list of enum", required: true, allowed: [[project]] }
      - { name: credentialFields, type: "list of {name, label, secret}", required: true, constraints: "the two ComplianceCredentials fields; both may be left empty for an export-only connection (BR1.2)" }
      - { name: pushMode, type: enum, required: true, allowed: [none] }
      - { name: exportImport, type: "ExportImportSpec", required: true, constraints: "new optional C4 manifest field (BR6.1)" }
    relationships:
      - { to: ComplianceCredentials, cardinality: "1 to 0..1", direction: "manifest declares the credential fields" }
      - { to: ExportImportSpec, cardinality: "1 to 1", direction: "manifest declares that the kind takes export files" }

  - name: ExportImportSpec
    description: What the manifest says about export files (new optional C4 field; Q2 A, Q4 A).
    attributes:
      - { name: label, type: string, required: true, allowed: ["ChatGPT data export (.zip)"] }
      - { name: mediaTypes, type: "list of string", required: true, allowed: [[application/zip]] }
      - { name: maxBytes, type: integer, required: true, allowed: [209715200], constraints: "200 MB (Q4 A); U8 refuses a larger file with 413" }

  - name: ComplianceCredentials
    description: An Enterprise workspace's Compliance API access (Q1 B). Absent for an export-only connection. U8 stores it sealed; U13 never keeps it.
    attributes:
      - { name: apiKey, type: string, required: false, constraints: "secret: true; an Enterprise Compliance API key a workspace owner created; 20 to 300 characters" }
      - { name: workspaceId, type: string, required: false, constraints: "secret: false; the ChatGPT Enterprise workspace id, 1 to 100 characters" }
    constraints:
      - "both set, or both empty (BR1.2)"

  - name: ChatGptProject
    description: A project the Admin or uploader may choose, read from the API or from an export (Q3 A, Q7 A).
    attributes:
      - { name: scopeId, type: string, required: true, constraints: "'project:' + ChatGPT's project id; at most 400 characters" }
      - { name: label, type: string, required: true, constraints: "the project's name where the source gives one, else 'Project ' + its id's last 8 characters; at most 200 characters" }
      - { name: kind, type: enum, required: true, allowed: [project] }
    constraints:
      - "conversations outside every project have no ChatGptProject and are never stored (BR3.2)"
      - "a project chosen for an export joins the connection's scopes (BR6.3)"

  - name: ExportImport
    description: One uploaded export file and what became of it. A new U8 record, owned by U8 (BR6.1).
    attributes:
      - { name: id, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: connectionId, type: uuid, required: true, references: "Connection (kind chatgpt-projects)" }
      - { name: uploadedBy, type: uuid, required: true, references: Person }
      - { name: objectKey, type: string, required: false, constraints: "where the zip is held; cleared when the zip is deleted (BR5.4)" }
      - { name: sizeBytes, type: integer, required: true, min: 1, max: 209715200 }
      - { name: status, type: enum, required: true, allowed: [scanning, choosing, importing, done, refused, failed], default: scanning }
      - { name: projectsFound, type: "list of ChatGptProject", required: false, constraints: "set by the scan; at most 500" }
      - { name: projectsChosen, type: "list of scopeId", required: false, constraints: "a subset of projectsFound; at least one before importing" }
      - { name: counts, type: "{conversations, imported, unchanged, skipped, outsideProjects}", required: false }
      - { name: problems, type: "list of ImportProblem", required: false, constraints: "at most 1,000 kept; the count says how many more" }
      - { name: syncRunId, type: uuid, required: false, references: "SyncRun (trigger export)", constraints: "the run the import commits through (BR6.4)" }
      - { name: refusedReason, type: string, required: false, constraints: "set only when status is refused" }
      - { name: createdAt, type: timestamp, required: true }
      - { name: finishedAt, type: timestamp, required: false }
    relationships:
      - { to: Connection, cardinality: "many to 1", direction: "imports belong to one ChatGPT connection" }
      - { to: ImportProblem, cardinality: "1 to 0..1000", direction: "the import report lists what was skipped" }

  - name: ImportProblem
    description: One conversation that was not imported, and why (AC1.4.3, Q5 A).
    attributes:
      - { name: conversationId, type: string, required: false, constraints: "absent when the entry has no readable id" }
      - { name: title, type: string, required: false, constraints: "at most 200 characters" }
      - { name: reason, type: enum, required: true, allowed: [missing-id, missing-messages, unreadable-message, bad-time, too-large, empty] }

  - name: ConversationDay
    description: The unit of content U13 hands to U8. It holds one conversation's messages from one UTC day, so a day's text never shrinks when the Compliance API forgets older messages, and both ways in produce the same id (Q6 A, Q8 A).
    attributes:
      - { name: externalId, type: string, required: true, unique: "per connection", constraints: "'conv:' + conversation id + ':' + YYYY-MM-DD; at most 400 characters" }
      - { name: kind, type: enum, required: true, allowed: [transcript], constraints: "a conversation record, the same from both ways in (BR4.1)" }
      - { name: title, type: string, required: true, constraints: "conversation title + ' (' + YYYY-MM-DD + ')'; at most 500 characters" }
      - { name: url, type: string, required: true, constraints: "https://chatgpt.com/c/<conversation id>" }
      - { name: author, type: string, required: false, constraints: "the uploader's name for an export; absent for the API" }
      - { name: sourceTimestamp, type: timestamp, required: true, constraints: "the latest message time in that day" }
      - { name: text, type: string, required: true, constraints: "the day's user and assistant messages on the current branch, in time order, built canonically (BR4.2); at most 5,000,000 characters" }
      - { name: scopeId, type: string, required: true, constraints: "the conversation's ChatGptProject scopeId" }
    relationships:
      - { to: ChatGptProject, cardinality: "many to 1", direction: "a conversation day belongs to one project" }

  - name: ChatGptCursor
    description: U13's position in the Compliance API listing, kept by U8 as the opaque cursor (at most 4,000 characters). Exports need none, because each is read in one pass by its own job (BR6.1).
    attributes:
      - { name: version, type: integer, required: true, allowed: [1] }
      - { name: apiSince, type: timestamp, required: true, constraints: "the newest Compliance API log time already listed" }
```

## Summary

| Entity | What it is | Kept by |
|---|---|---|
| ChatGptManifest, ExportImportSpec | The kind's registry entry, including the new "takes export files" field | code (`connectors/src/chatgpt/`) |
| ComplianceCredentials | Enterprise API key and workspace id, or nothing for export-only | U8, sealed |
| ChatGptProject | A choosable project, from the API or an export | U8 scopes, and ExportImport.projectsFound |
| ExportImport, ImportProblem | One uploaded zip, its chosen projects and its report | U8 (new table) |
| ConversationDay | One conversation's messages on one UTC day: the document U8 stores | U8 source documents |
| ChatGptCursor | Where the API listing got to | U8 cursor |
