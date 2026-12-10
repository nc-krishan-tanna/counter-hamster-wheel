# Entities — U17 simulation

The data U17 owns, from the unit definition in `unit-of-work.md`, the requirements in `requirements.md` (FR9.6, FR4.4) and the Simulation building block in `components.md`: the sandbox a person tries a change in, the scenario runs inside it, and the inputs and results of a scenario. U17 is a library inside `api` (component Simulation). It stores only sandboxes and their scenario runs; it never writes items, versions, links or proposals except through the one "turn into a proposal" call (BR4). Answers are `Q<n>` in `functional-design-questions.md`. Items, links, item types and roles are U3's and U2's; the assessment shape is U5's (`../../u5-impact-assessment/functional-design/entities.md`).

```yaml
entities:
  - name: SandboxSession
    description: One person's hypothetical change with the assessment it produced and the scenario runs made against it. Never real knowledge (FR9.6). Kept 24 hours from last use, then deleted (Q2).
    kind: entity (aggregate root)
    identifier: sandboxId
    attributes:
      - { name: sandboxId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation, description: "Taken from the request, never from the caller's input (NFR14)" }
      - { name: userId, type: uuid, required: true, references: User, description: "The creator; the only person who can open it (Q2)" }
      - { name: actorRole, type: enum, required: true, allowed: [contributor, approver, admin], description: "The creator's role when the sandbox was made; every U3 read and the U5 assessment use it (Q1, BR1.1)" }
      - { name: changes, type: list<SandboxChange>, required: true, min: 1, max: 20 }
      - { name: assessment, type: Assessment, required: true, description: "U5's result for the changes, stored as returned, including a contradiction-check-unavailable result (Q3)" }
      - { name: createdAt, type: timestamp, required: true }
      - { name: lastUsedAt, type: timestamp, required: true, description: "Moved by create, open, scenario run and turn-into-proposal attempts" }
      - { name: expiresAt, type: timestamp, required: true, constraints: "always lastUsedAt plus 24 hours (BR2.5)" }
    constraints:
      - "Belongs to exactly one organisation and is only read for that organisation, with row-level security (NFR14)"
      - "The changes and the assessment never change after creation; trying another change means a new sandbox (BR2.3)"
    relationships:
      - { to: Organisation, cardinality: "many to 1", direction: "SandboxSession -> Organisation" }
      - { to: User, cardinality: "many to 1", direction: "SandboxSession -> User" }
      - { to: ScenarioRun, cardinality: "1 to 0..n", direction: "SandboxSession -> ScenarioRun" }

  - name: SandboxChange
    description: One hypothetical change to one item, in U5's ProposedChange shape, plus the version of the item it was made against.
    kind: value object
    attributes:
      - { name: action, type: enum, required: true, allowed: [create, update, archive, link, unlink] }
      - { name: itemId, type: identifier, required: false, description: "Empty when creating" }
      - { name: typeKey, type: text, required: true }
      - { name: title, type: text, required: false, max: 200 }
      - { name: content, type: text, required: false, max: 20000 }
      - { name: links, type: list<identifier>, required: false }
      - { name: owners, type: list<identifier>, required: false, description: "Required when creating, as today's proposal path requires" }
      - { name: newItemId, type: identifier, required: false, description: "Given by the sandbox to each create when it is made; scenarios cite it and conversion keeps it (BR2.1)" }
      - { name: baseVersionId, type: identifier, required: false, description: "The item's approved version when the sandbox was made; empty when creating. Used to refuse a stale conversion (BR4.4)" }

  - name: ScenarioRun
    description: One AI walkthrough of a process under the sandbox's rules, kept with the sandbox until it expires (Q2).
    kind: entity
    identifier: scenarioRunId
    attributes:
      - { name: scenarioRunId, type: uuid, required: true, unique: true }
      - { name: sandboxId, type: uuid, required: true, references: SandboxSession }
      - { name: processItemId, type: identifier, required: true, description: "The approved item the scenario is run through" }
      - { name: prompt, type: text, required: true, max: 2000 }
      - { name: status, type: enum, required: true, allowed: [complete, unavailable] }
      - { name: walkthrough, type: text, required: false, description: "Empty when unavailable" }
      - { name: citations, type: list<Citation>, required: true, description: "Empty when unavailable" }
      - { name: citationsDropped, type: integer, required: true, default: 0, description: "Citations naming an item outside the set sent to the model (BR3.5)" }
      - { name: ranAt, type: timestamp, required: true }
    constraints:
      - "Removed with its sandbox"

  - name: Citation
    description: One rule or item the walkthrough says it used (AC3.9.1).
    kind: value object
    attributes:
      - { name: itemId, type: identifier, required: true, constraints: "an item that was in the set sent to the model" }
      - { name: usedVersion, type: enum, required: true, allowed: [approved, sandbox], description: "sandbox when the item is one the sandbox changed or created; the walkthrough used the changed text (AC3.9.2)" }
      - { name: note, type: text, required: false, max: 500, description: "Why the model used it" }

  - name: ScenarioRequest
    description: What a caller sends to run a scenario (contract C1 runScenario).
    kind: value object
    attributes:
      - { name: processItemId, type: identifier, required: true }
      - { name: prompt, type: text, required: true, max: 2000 }

  - name: SandboxToProposalRequest
    description: What a caller sends to turn a sandbox into a proposal (contract C1 sandboxToDraft).
    kind: value object
    attributes:
      - { name: reason, type: text, required: true, description: "Needed by today's proposal path" }
```

## Summary

- **SandboxSession** is what U17 stores: the creator, role, hypothetical changes, U5's assessment as returned, and a 24-hour life from last use. It is private to its creator.
- **ScenarioRun** with its **Citation** values is the AI walkthrough kept with the sandbox; an unavailable model is a stored, normal result.
- **SandboxChange**, **ScenarioRequest** and **SandboxToProposalRequest** are inputs. Items, links, proposals and the assessment shape stay with U3, U6 and U5.
