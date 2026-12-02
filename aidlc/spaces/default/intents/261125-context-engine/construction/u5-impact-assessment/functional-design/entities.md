# Entities — U5 impact assessment

The data U5 owns: each organisation's risk settings, the assessment it returns, and the input it takes. U5 is a library (contract C7 `ImpactAssessment`); it stores only the risk settings. U6 stores a proposal's assessment for its current revision; the sandbox (U17) and the live preview (`POST /assessments`) never store one. Answers are `Q<n>` in `functional-design-questions.md`; `summary` is its confirmed summary. Items, links and item types are U3's (`../../u3-knowledge-graph/functional-design/entities.md`).

```yaml
entities:
  - name: RiskSettings
    description: One organisation's thresholds and item types that raise the risk level (Q1). None stored means the defaults apply.
    kind: entity (aggregate root)
    identifier: organisationId
    attributes:
      - { name: organisationId, type: uuid, required: true, unique: true, references: Organisation }
      - { name: mediumAffectedCount, type: integer, required: true, default: 5, min: 1, description: "Affected items (direct plus one further) at or above which the level is at least Medium" }
      - { name: highAffectedCount, type: integer, required: true, default: 15, min: 2, constraints: "greater than mediumAffectedCount" }
      - { name: mediumTypes, type: list<typeKey>, required: true, default: [business-rule-or-policy, decision, context], description: "Changing an item of one of these types makes the level at least Medium" }
      - { name: highContradictionTypes, type: list<typeKey>, required: true, default: [business-rule-or-policy, decision], description: "A contradiction with an item of one of these types makes the level High" }
      - { name: updatedBy, type: uuid, required: false, references: User }
      - { name: updatedAt, type: timestamp, required: false }
    constraints:
      - "Belongs to exactly one organisation and is only ever read for that organisation (NFR14)"
      - "Every typeKey must name an active item type of the organisation at save time; a type retired later is ignored"
    relationships:
      - { to: Organisation, cardinality: "1 to 0..1", direction: "RiskSettings -> Organisation" }

  - name: AssessmentRequest
    description: What a caller asks U5 to assess (contract C7 assess).
    kind: value object
    attributes:
      - { name: organisationId, type: uuid, required: true, description: "The current request's organisation; never taken from the caller's input" }
      - { name: subject, type: enum, required: true, allowed: [proposal, draft, sandbox] }
      - { name: subjectId, type: identifier, required: false, description: "Proposal or sandbox id; empty for a draft" }
      - { name: subjectRevision, type: integer, required: false, description: "The proposal's revision, owned by U6 (BR4.1); empty for drafts and sandboxes" }
      - { name: actorRole, type: enum, required: true, allowed: [reader, contributor, approver, admin], description: "Role of the person or agent who made the change; every U3 read uses it (BR2.6)" }
      - { name: changes, type: list<ProposedChange>, required: true, min: 1 }

  - name: ProposedChange
    description: One change to one item, in the shape U3 applies (create, update, archive, link, unlink).
    kind: value object
    attributes:
      - { name: action, type: enum, required: true, allowed: [create, update, archive, link, unlink] }
      - { name: itemId, type: identifier, required: false, description: "Empty when creating" }
      - { name: typeKey, type: text, required: true }
      - { name: title, type: text, required: false }
      - { name: content, type: text, required: false }
      - { name: links, type: list<identifier>, required: false, description: "Items the change links to or unlinks from" }

  - name: Assessment
    description: The result U5 returns (contract C1 schema Assessment, extended additively with assessedAt).
    kind: value object
    attributes:
      - { name: status, type: enum, required: true, allowed: [complete, contradiction-check-unavailable] }
      - { name: riskLevel, type: enum, required: false, allowed: [low, medium, high], description: "Empty when status is contradiction-check-unavailable (Q4)" }
      - { name: reasons, type: list<text>, required: true, description: "One plain-language reason per rule that raised the level; empty when unavailable" }
      - { name: directlyAffected, type: list<identifier>, required: true }
      - { name: oneLinkFurther, type: list<identifier>, required: true, description: "Empty when unavailable (Q4)" }
      - { name: contradictions, type: list<Contradiction>, required: true }
      - { name: assessedAt, type: timestamp, required: true }
      - { name: subjectRevision, type: integer, required: false, description: "Copied from the request; U6 stores the result only for the current revision (BR4.1)" }

  - name: Contradiction
    description: One approved item the change appears to contradict (FR4.3).
    kind: value object
    attributes:
      - { name: itemId, type: identifier, required: true, constraints: "an approved, unarchived item of the same organisation that was sent to the model" }
      - { name: explanation, type: text, required: true, max: 500 }
```

## Summary

- **RiskSettings** (defaults use U3's built-in type keys) is the only thing U5 stores: one row per organisation, Admin-set, with defaults when absent.
- **AssessmentRequest** and **ProposedChange** are the input; **Assessment** and **Contradiction** are the output. They are values, not stored by U5.
- Items, links, item types and proposals are read from U3 and U6, never written by U5.
