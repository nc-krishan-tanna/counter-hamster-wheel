# Reliability Requirements — U6 proposal workflow

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR10.1 | No approved change is lost or half applied: the last approval, the decision row, the new version, the links and the "out of date" marks of other proposals are written in one transaction; if any step fails, the proposal stays as it was | Fault test: fail each step in turn; the proposal is unchanged and can be decided again |
| NFR10.2 | A failing AI model never stops approvals: an assessment that cannot run is stored as "unavailable" with the directly linked items, the proposal can be decided without it, and the `proposal.reassess` job retries it with limited retries and no effect on the proposal's status (BR4.2) | Test with the stub provider down: raise, decide and apply all work |
| NFR10.3 | A resubmission or rebase replaces the changes, the parties and the approvals together; a failure in the middle leaves the earlier revision untouched (BR2.7) | Fault test |
| NFR10.4 | The reroute after a person leaves (BR6.1) is idempotent: a retried deactivation job produces the same parties, no duplicate rows and no second approval removed | Test: run the reroute twice |
| NFR10.5 | A decision, a request for changes and a withdrawal arriving at once for the same proposal produce exactly one outcome (BR2.9), and the loser receives the "already decided" or "precondition failed" answer, never a server error | Concurrency test with ten parallel actions |
| NFR10.6 | A re-assess request is raised at most once even when two supports arrive together (BR8.5) | Concurrency test with two parallel supports at the threshold |
| NFR10.7 | A migration that widens the proposal and decision checks and adds the new tables runs forward on a database holding existing proposals and decisions without changing or losing them, and the existing proposal tests pass before and after | Migration test on seeded data |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR10).
- `../functional-design/rules.md` (BR2.7, BR2.9, BR4.2, BR6.1, BR8.5).
