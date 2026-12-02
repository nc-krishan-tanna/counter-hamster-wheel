# Functional Specification — U5 impact assessment

U5 implements stories US2.9 (blast radius and risk before approving) and US2.10 (spot contradictions) from `inception/user-stories/stories.md`, for FR4.1 to FR4.4. It is a library inside `api` behind one interface, `ImpactAssessment.assess` (contract C7), used by U6 (proposals), U14 (questions) and U17 (sandbox). U5 depends on U3 and U4 only; U6 depends on U5, never the reverse. Entities are in `entities.md`, rules in `rules.md`; answers are `Q<n>` in `functional-design-questions.md`.

## Decisions taken in this stage

| Decision | From |
|---|---|
| Risk level from fixed, readable rules; Admins set the affected-item thresholds and the item types that raise it; defaults 5 and 15, business rules, decisions and contexts | Q1 |
| A contradiction is always at least Medium, whatever the settings | AC2.10.1 |
| Contradiction check compares linked items plus up to 20 approved items found by search, same type first, in one AI call | Q2 |
| Proposals assessed when raised, edited or marked out of date; latest kept with its time; previews and sandbox never stored | Q3 |
| Model unavailable: only directly linked items and "assessment unavailable"; proposals retried in the background | Q4 |

## Additive changes to contracts

- C1 `Assessment` gains `assessedAt` (timestamp). Additive inside `/v1`.
- C1 gains `GET` and `PUT /settings/risk` (Admin only) for `RiskSettings`; U19 builds the screen.
- C3 gains the job type `proposal.reassess` (payload: proposal id and revision; organisation on the job), owned and handled by U6, which calls `assess`. U5 never reads proposals, so U6 depends on U5 and not the other way round.
- C7 `assess` input gains `subjectRevision` and `actorRole`; its result gains `subjectRevision` (BR4.1, BR2.6). Additive.
- C1 `POST /assessments`: Contributor or higher, 30 calls a minute per organisation, `429 rate-limited` with `Retry-After` beyond (BR4.4).

## Workflows

### W1 Assess a change (all subjects)

1. Take the organisation from the request (BR6.1) and load its `RiskSettings`, or the defaults.
2. Blast radius: read U3 `neighbours` at depth 1 and 2 for the changed items and the items they link to, with the request's `actorRole` (BR1.1 to BR1.3, BR2.6).
3. Candidates: the blast radius plus up to 20 approved items from U3 `search` on the changed title and the first 500 characters of content, same type first; changed items removed; at most 50 in all (BR2.1, BR2.5). If there are none, skip to step 7 with no contradictions.
4. Call U4 `complete` with task `contradiction`, the change and the candidates (each cut to 2,000 characters), and an output schema of `{ itemId, explanation }[]` (BR2.2, BR2.5).
5. If the result is `unavailable` or `invalid-output`, return the unavailable result (BR5.1) and stop.
6. Keep only contradictions that name a candidate (BR2.2).
7. Work out the risk level and reasons (BR3.1 to BR3.4).
8. Return `Assessment` with status `complete` and `assessedAt`.

### W2 A proposal is raised, edited or goes out of date (US2.9, US2.10)

1. U6 raises the proposal's revision, saves it, then calls `assess` with subject `proposal`, the revision and the proposer's role.
2. U6 stores the result only if its `subjectRevision` is still the proposal's current revision, in one compare-and-replace (BR4.1).
3. If the result is unavailable, U6 enqueues `proposal.reassess` with the proposal id and revision in the same transaction (BR5.2).

### W3 Background re-assessment

1. The worker runs U6's `proposal.reassess` handler with the job's organisation set.
2. If the proposal is decided, withdrawn, or its revision has moved on, the job ends.
3. Otherwise U6 calls `assess` (W1) with the recorded revision and proposer role. Unavailable: defer, backing off up to 5 minutes, uncounted. Invalid output: a counted attempt, dead-lettered at the retry limit (BR2.3). Complete: store as in W2.

### W4 Live preview and sandbox (FR4.4)

1. U19's drafting screen calls `POST /assessments` (Contributor or higher, 30 a minute per organisation, BR4.4); U17 calls `assess` with subject `sandbox`.
2. Run W1 and return the result; store nothing and enqueue nothing (BR4.2, BR5.3).

### W5 Admin changes the risk settings

1. An Admin saves thresholds and types (`PUT /settings/risk`).
2. Validate (BR3.5); save with who and when, and record old and new values in the audit log; last write wins.
3. New assessments use them; stored assessments are not recalculated.

## Errors and edge cases

| Case | Behaviour |
|---|---|
| Model not configured, timeout, rate-limited, provider error | Unavailable result (BR5.1); proposals retried (BR5.2) |
| Model names an item it was not sent | Entry dropped and counted (BR2.2) |
| Changed item has no links | Both lists empty; type and contradiction rules still apply |
| More than 20 search results | First 20, same type first (BR2.1) |
| An affected item is archived between read and result | It stays listed for this assessment; the next one drops it |
| Two assessments for one proposal overlap | Only the one for the current revision is stored (BR4.1) |
| The change is an update; search finds the item's own current version | Changed items are removed from the candidates (BR2.1) |
| Archive, link or unlink with no title or content | No search; linked items only (BR2.1) |
| More than 50 candidates | First 50 by group order; reasons say how many were not checked (BR2.5) |
| Model keeps returning invalid output | Counted retries, then dead letter and the dead-letter alert (BR2.3) |
| Reader calls `POST /assessments`, or more than 30 a minute | `403 forbidden`; `429 rate-limited` with `Retry-After` (BR4.4) |
| Risk settings name a type that was later retired | That type is ignored |
| Non-Admin saves risk settings | `403 forbidden` (BR3.5) |
| `highAffectedCount` not above `mediumAffectedCount` | `422 validation-failed` naming the field |
| An item id from another organisation in the input | Treated as not found (BR6.1) |

## State machine: a proposal's assessment (held by U6)

```mermaid
stateDiagram-v2
    [*] --> Assessing: raised, edited or out of date
    Assessing --> Complete: model ok
    Assessing --> Unavailable: model unavailable or invalid output
    Unavailable --> Assessing: background retry
    Complete --> Assessing: edited or out of date
    Unavailable --> [*]: proposal decided or withdrawn
    Complete --> [*]: proposal decided or withdrawn
```

<!-- Text fallback: A proposal's assessment starts as Assessing when the proposal is raised, edited or marked out of date. It becomes Complete when the model answers, or Unavailable when the model is unavailable or gives invalid output. Unavailable goes back to Assessing on each background retry. Complete goes back to Assessing when the proposal is edited or goes out of date. Both end when the proposal is decided or withdrawn. -->

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    Organisation ||--o| RiskSettings : "has"
    AssessmentRequest ||--|{ ProposedChange : "contains"
    Assessment ||--o{ Contradiction : "lists"
```

<!-- Text fallback: An organisation has at most one RiskSettings. An AssessmentRequest contains one or more ProposedChanges. An Assessment lists zero or more Contradictions. -->

## Rules summary (derived from `rules.md`)

| Group | Rules |
|---|---|
| Blast radius | BR1.1 to BR1.3 |
| Contradiction check | BR2.1 to BR2.6 |
| Risk level | BR3.1 to BR3.5 |
| When | BR4.1 to BR4.4 |
| AI unavailable | BR5.1 to BR5.3 |
| Organisations | BR6.1 |

## Acceptance criteria covered

| Criterion | Rules |
|---|---|
| AC2.9.1 four linked items listed, plus one further | BR1.1, BR1.2 |
| AC2.9.2 risk level and reasons | BR3.1 to BR3.4 |
| AC2.9.3 "assessment unavailable" with directly linked items | BR5.1, BR5.2 |
| AC2.10.1 15% vs 20% discount flagged, at least Medium | BR2.1, BR2.2, BR3.4 |
| AC2.10.2 no conflict, none shown | BR2.2 |
| AC2.10.3 open the conflicting item | BR2.2 (the item id is returned; U19 links it) |

## Not in U5

- Storing the proposal's assessment, its revision, and the `proposal.reassess` job: U6. Showing it: U19.
- The risk settings screen: U19.
- Using the assessment in answers and the sandbox: U14 and U17.

## Sources
- `inception/requirements-analysis/requirements.md` (FR1.5, FR4.1 to FR4.4, FR12, FR14.1, NFR6, NFR14).
- `inception/user-stories/stories.md` (US2.9, US2.10).
- `inception/units-generation/unit-of-work.md` (U5), `inception/domain-design/components.md`.
- `inception/contract-design/contract-summary.md` (C1 Assessment, C3, C5, C7).
- `../../u3-knowledge-graph/functional-design/` (neighbours, search, item types, contexts), `../../u4-ai-gateway/functional-design/` (results).
- `functional-design-questions.md` Q1 to Q4.
