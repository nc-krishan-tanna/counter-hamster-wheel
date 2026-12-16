# Entities — u9-extraction

Upstream: `inception/units-generation/unit-of-work.md` (U9), `inception/user-stories/stories.md` (US1.6, US1.7), `inception/requirements-analysis/requirements.md` (FR6.1 to FR6.4, NFR1), `inception/domain-design/components.md`, `inception/contract-design/contract-summary.md` (C1, C3, C5). Answers: `functional-design-questions.md`.

U9 owns the extraction records below. It reuses, and does not own: U8's `SourceDocument` and `SourceDocumentVersion` (text, `excerptIndex` of passages with offsets and hashes, title, url, author); U6's `Proposal` (origin `extraction`, sources, idempotency key); U3's `Item`; U4's gateway `extract` task. Every entity is per organisation and protected by the organisation's row-level security, like every other table.

```yaml
entities:
  - name: ExtractionRun
    description: One reading of one new version of a source document, created by a content.changed event. It is the queue's memory of what is waiting, so nothing is lost while the model is down.
    attributes:
      - { name: organisationId, type: id, required: true }
      - { name: sourceDocumentId, type: id, required: true, references: SourceDocument }
      - { name: contentHash, type: string, required: true }
      - { name: status, type: enum, required: true, allowed: [waiting, reading, done, gone, failed, superseded], default: waiting }
      - { name: changedAt, type: timestamp, required: true, description: when the content was saved at its source (from content.changed), the start of the NFR1 clock }
      - { name: waitingSince, type: timestamp, required: true, description: when the content.changed event arrived }
      - { name: lastDeferReason, type: enum, required: false, allowed: [not-configured, timeout, connection, rate-limited, provider-error, busy], default: null }
      - { name: attempts, type: integer, required: true, default: 0, min: 0, max: 3, description: counts only invalid model replies; a model that is down never uses an attempt }
      - { name: batchesDone, type: integer, required: true, default: 0, min: 0, description: checkpoint; a resumed run starts after the last completed batch }
      - { name: passagesRead, type: integer, required: true, default: 0, min: 0 }
      - { name: statementsFound, type: integer, required: true, default: 0, min: 0 }
      - { name: finishedAt, type: timestamp, required: false, default: null }
    constraints:
      - unique (organisationId, sourceDocumentId, contentHash)
      - while status is waiting or reading, U8 keeps the version's text (BR2.2)
      - at most one run per source document is reading at a time (BR1.4)
    relationships:
      - { to: SourceDocumentVersion, cardinality: "many-to-one", direction: "run reads one version" }
      - { to: ExtractionDocument, cardinality: "many-to-one", direction: "run belongs to one document's extraction record" }

  - name: ExtractionDocument
    description: One row per source document that extraction has seen. A run locks this row while it reads, so the runs of one document go one at a time and in version order.
    attributes:
      - { name: organisationId, type: id, required: true }
      - { name: sourceDocumentId, type: id, required: true, unique: true, references: SourceDocument }
      - { name: newestContentHash, type: string, required: true, description: the newest version content.changed has announced }
      - { name: newestChangedAt, type: timestamp, required: true }
    constraints:
      - removed with its source document
    relationships:
      - { to: SourceDocument, cardinality: "one-to-one", direction: "extraction record of one document" }

  - name: ReadPassage
    description: The fingerprint of a passage of a source document that extraction has already read. Holds a hash only, never text. It is how an edited document has only its changed part read again.
    attributes:
      - { name: organisationId, type: id, required: true }
      - { name: sourceDocumentId, type: id, required: true, references: SourceDocument }
      - { name: passageHash, type: string, required: true, description: the hash U8 gives each passage in excerptIndex }
      - { name: firstReadAt, type: timestamp, required: true }
    constraints:
      - unique (organisationId, sourceDocumentId, passageHash)
      - removed with its source document (U8 BR2.7 removal)
    relationships:
      - { to: SourceDocument, cardinality: "many-to-one", direction: "passage belongs to one document" }

  - name: Statement
    description: One rule, decision or process step the model found in a passage, with what it was matched to and what U9 did with it. Its fingerprint identifies the same statement wherever it turns up.
    attributes:
      - { name: organisationId, type: id, required: true }
      - { name: statementId, type: id, required: true, unique: true }
      - { name: runId, type: id, required: true, references: ExtractionRun }
      - { name: fingerprint, type: string, required: true, description: SHA-256 (hex) of the normalised statement text (BR4.2); the target is held separately so a different target choice does not change it }
      - { name: confidence, type: enum, required: true, allowed: [high, medium, low] }
      - { name: match, type: enum, required: false, allowed: [already-says, changes-item, new-item], default: null, description: null for a low-confidence statement, which is never matched }
      - { name: targetItemId, type: id, required: false, references: Item, default: null }
      - { name: outcome, type: enum, required: true, allowed: [proposed, sighted-item, sighted-open-proposal, sighted-rejected-proposal, re-raised, dropped-low-confidence] }
      - { name: proposalId, type: id, required: false, references: Proposal, default: null }
      - { name: excerpt, type: string, required: false, max: 1000, default: null, description: the passage text the statement came from, cut to 1000 characters; null for low confidence }
      - { name: passageStart, type: integer, required: true, min: 0 }
      - { name: passageEnd, type: integer, required: true, min: 0 }
    constraints:
      - unique (organisationId, runId, fingerprint) — recording a statement is an upsert, so a retried batch never records it twice (BR5.4)
      - excerpt is the only source text U9 keeps; it stays under the discard policy (U2 sensitive_content_policy discard-raw-keep-excerpt), like U8's excerpt rule
      - low-confidence statements keep no excerpt and exist only to be counted
    relationships:
      - { to: ExtractionRun, cardinality: "many-to-one", direction: "statement found in one run" }
      - { to: Proposal, cardinality: "many-to-one", direction: "statement raised or joined one proposal" }
      - { to: Sighting, cardinality: "one-to-many", direction: "statement recorded as sightings (one when it joins, and more when an approval moves them to the item)" }

  - name: Sighting
    description: One place a statement was seen, attached to an approved item ("already in main") or to a proposal (open or rejected). Sightings are the item's or proposal's "strength".
    attributes:
      - { name: organisationId, type: id, required: true }
      - { name: sightingId, type: id, required: true, unique: true }
      - { name: subjectKind, type: enum, required: true, allowed: [item, proposal] }
      - { name: subjectId, type: id, required: true, description: an item id or a proposal id }
      - { name: sourceDocumentId, type: id, required: true, references: SourceDocument }
      - { name: statementId, type: id, required: false, references: Statement, default: null, description: null for a sighting made from a proposal's original source at approval (BR7.4) }
      - { name: excerpt, type: string, required: false, max: 1000, default: null }
      - { name: seenAt, type: timestamp, required: true }
      - { name: afterRejection, type: boolean, required: true, default: false, description: true when added to a proposal that was already rejected }
    constraints:
      - unique (organisationId, subjectKind, subjectId, sourceDocumentId) — one source counts once per subject, however often it repeats; a second sighting of the same source is an upsert
      - removed with its source document; the counts drop with it
      - title, link and excerpt are shown only to Admins and to the subject's owners (or a proposal's reviewers); everyone else who can see the subject sees only the count (BR7.1)
    relationships:
      - { to: Item, cardinality: "many-to-one", direction: "sighting supports one item (subjectKind item)" }
      - { to: Proposal, cardinality: "many-to-one", direction: "sighting supports one proposal (subjectKind proposal)" }
      - { to: SourceDocument, cardinality: "many-to-one", direction: "sighting points at one source" }

  - name: ItemStrength
    description: The count of distinct places an approved item has been seen ("Seen in N places"), kept beside the item for search ranking. Derived from Sighting; recomputed when a sighting is added or removed.
    attributes:
      - { name: organisationId, type: id, required: true }
      - { name: itemId, type: id, required: true, unique: true, references: Item }
      - { name: placesSeen, type: integer, required: true, default: 0, min: 0 }
    relationships:
      - { to: Item, cardinality: "one-to-one", direction: "strength of one item" }

  - name: ProposalSourceExcerpt
    description: The excerpt added to each source of an extracted proposal (extends U6's proposal sources, which hold title and url).
    attributes:
      - { name: title, type: string, required: true, max: 200 }
      - { name: url, type: string, required: true, max: 2000 }
      - { name: excerpt, type: string, required: false, max: 1000, default: null }
    relationships:
      - { to: Proposal, cardinality: "many-to-one", direction: "part of a proposal's changes.sources" }

  - name: ExtractionMark
    description: Fields U9 adds to an extracted proposal so reviewers know how sure the model was and what it repeats.
    attributes:
      - { name: unsure, type: boolean, required: true, default: false, description: true when raised from a medium-confidence statement }
      - { name: reRaisedFrom, type: id, required: false, references: Proposal, default: null, description: the rejected proposal this one re-raises }
    relationships:
      - { to: Proposal, cardinality: "one-to-one", direction: "marks one extracted proposal" }
```

## Summary

- **ExtractionRun** is one reading of one new version of a source document. It stays `waiting` while the model is down, for as long as it takes, and U8 keeps the text until it is read.
- **ExtractionDocument** is locked by a run while it reads, so one document's versions are read one at a time and in order; an older waiting version is superseded by a newer one.
- **ReadPassage** remembers, as hashes only, which passages of a document have been read, so an edited document has only its changed passages read again.
- **Statement** is one rule, decision or process step the model found, its confidence, what it matched and what U9 did with it. Its fingerprint recognises the same statement wherever it appears.
- **Sighting** records each extra place a statement was seen, attached to an approved item or a proposal. That is the "strength" the person asked for.
- **ItemStrength** holds "Seen in N places" per item for search ranking.
- **ProposalSourceExcerpt** and **ExtractionMark** are the additions to U6's proposals: an excerpt beside each source, an "unsure" mark, and a pointer to the rejected proposal a re-raise repeats.
