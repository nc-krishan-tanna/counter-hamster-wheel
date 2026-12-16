# Performance Requirements — u9-extraction

Upstream: NFR1 (`inception/requirements-analysis/requirements.md`), functional design BR8.1, WF1, WF2 (`../functional-design/`), C3 and C5 (`inception/contract-design/contract-summary.md`). Answers: `nfr-requirements-questions.md` Q1 to Q3.

NFR1 is end to end: from the content being saved at its source to the proposal. Two units share that time: U8 notices the change (a push arrives within seconds; a scheduled check within its interval) and publishes `content.changed`; U9 reads it. U9 owns NFR1.2 and reports NFR1.1.

| ID | Requirement | Target | Source |
|---|---|---|---|
| NFR1.1 | End to end, from `changedAt` (saved at source) to the outcome being recorded (proposal raised, sighting added or proposal joined) | 95% under 5 minutes over **everyday, never-deferred** runs (definitions below). U9's share is NFR1.2; the rest is U8's detection, which must stay under 3 minutes for scheduled connections for NFR1.1 to hold | NFR1 |
| NFR1.2 | U9's own part, from the job being queued to the outcome being recorded | 95% under 90 seconds for a change of up to 5 statements, over everyday, never-deferred runs | NFR1 |
| NFR1.3 | Job start | within 5 seconds of being queued when an extraction slot is free (the worker checks the queue every second) | NFR1 |
| NFR1.4 | Work per batch | one `extract` call per batch of up to 50 passages; per statement one `search-terms` call and, only when there are candidates or nearby proposals and no exact fingerprint match, one comparison call; each call within U4's per-call limit of 30 seconds (`MAX_TIMEOUT_MS`); up to 2 statements at once, matching the 2 extraction slots (NFR4.2) | BR8.1, Q2 |
| NFR1.5 | Backfill (content from a connection's first sync) | read after every everyday change waiting in the queue, newest `changedAt` first; no time target | Q3 |
| NFR1.6 | Job length | a job yields after 4 minutes of work and queues its continuation with the same priority | BR8.1 |
| NFR1.7 | Candidate search (U3 search as the extraction account) | 95% within 500 ms for an organisation with 10,000 items | NFR4 |
| NFR1.8 | Effect on others | extraction never uses Ask's 6 slots and never more than 2 of the 4 general slots, so impact checks and summaries always have 2 | Q2 |

## Definitions

- **Everyday**: `content.changed` with `backfill` false.
- **Deferred**: the run was, at any point, put back to `waiting` because the model was unavailable, the daily cap was reached, or another run held the document's lease. Such runs are measured and reported as `deferred` (NFR13.1) but are outside the NFR1.1 and NFR1.2 targets, because content cannot be read then. Their share is itself watched: more than 5% of runs deferred in an hour raises an alert (NFR13.2), so the exclusion cannot quietly hide a slow service.

## Budget

Model time per statement is about 11 seconds (search terms about 2 s, comparison about 4 s, plus its share of the batch `extract` call, about 5 s). With 2 statements at once, one organisation reads about 11 statements a minute, 55 in 5 minutes.

- A Slack message (1 statement): about 15 seconds in U9, well inside NFR1.2.
- A 40-page document edit (about 10 statements): about 1 minute.
- Everyday average for 100 people (NFR4.1): well under capacity.
- A burst above 55 statements in 5 minutes queues; the excess is read within the following minutes and those runs count against NFR1.1 (they are not deferred). That is how NFR1.1 is honest: the target holds for the expected rate, and a rare burst shows up as misses, not as exclusions.

## Daily cap (Q1)

The cap counts passages sent to the model. When an organisation reaches it, further runs wait (deferred) and resume at midnight UTC (NFR4.3).
