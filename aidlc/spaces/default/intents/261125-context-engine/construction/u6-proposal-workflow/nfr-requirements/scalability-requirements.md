# Scalability Requirements — U6 proposal workflow

Sized for the reference organisation of requirement NFR4: 100 people on one host, with the 10,000-item graph U3 is sized for.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR4.1 | U6 holds no local state: every decision, lock and rate limit lives in PostgreSQL, so a second `api` copy can run beside the first (NFR4). Concurrency between copies is handled by database row locks in a fixed order (item ids ascending, then the proposal), not by in-process locks | Test: two `api` copies decide one proposal together; one wins, the other gets "already decided" |
| NFR4.2 | The organisation can hold 2,000 open proposals and 100,000 proposals in all (history), with 10 approvals and 20 supports on the busiest proposal, without breaking the targets in `performance-requirements.md` | Load test at that size with the indexes of NFR Design |
| NFR4.3 | The inbox query uses an index on (organisation, status) and on each party's owner reference; it never scans all proposals | Query-plan test on the "mine" filter |
| NFR4.4 | Re-assess requests and support counting stay bounded: counting supporters of one proposal reads at most its own supports, and one proposal raises at most one re-assess request (BR8.5) | Test with 500 supports on one proposal |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR4).
- `../functional-design/rules.md` (BR2.9, BR5.1, BR8.3, BR8.5).
