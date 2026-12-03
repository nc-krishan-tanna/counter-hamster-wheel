# NFR Requirements — U7 notifications and freshness — Questions

Context: U7 is a service split across `api` (inbox, preferences, confirmations, the stale-and-due list, the daily check's work) and `worker` (the daily scheduler and email sending). Functional design is in `../functional-design/`.

Already settled and carried in without a question:
- TypeScript in `api` and `worker`, like U1 to U5. No Rust.
- Tests first, 80% line coverage, CI blocks the merge (NFR11).
- No speed targets before the MVP (U1 Q8 and Q10), so U7 measures the daily check's duration and the email results, and sets only the bounds the design already has: a 50-second cap per daily-check request, a 10-second email send timeout (U2), and at most 200 rows in the stale-and-due list.
- Row-level security on all three new tables, plus an isolation test for every new route and job kind (NFR14).
- Logs, metrics and job payloads carry ids and counts, never item content (NFR6).
- Email retries: 3 attempts, then the dead-letter queue, whose alert already exists (C3, NFR13).
- Sized for 100 people per organisation (NFR4).

Three points are open. The first option in each is my recommendation.

## Q1. [Reliability] When does the daily check run?

A. 06:00 UTC every day, so reminders arrive before the working day in the UK and Europe
B. 00:00 UTC every day
C. At 06:00 in each organisation's own time zone, which adds a time-zone setting to each organisation
X. Other (please specify)

[Answer]: A

## Q2. [Reliability] With no digest, someone who owns many stale items gets one email per item. Should U7 cap reminder emails?

A. At most 10 reminder emails per person per daily run; the rest still land in the web inbox, and the last email says how many more are waiting there
B. No cap
C. Cap at 10 and send nothing more for the rest, not even a mention
X. Other (please specify)

[Answer]: A

## Q3. [Observability] How should a missed daily check be noticed?

A. A metric records the time of each organisation's last finished daily check; an alert fires when any active organisation has none in the last 26 hours
B. Rely on the existing dead-letter alert only (a run that never starts would go unnoticed)
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation
Does this all look correct before I generate the artifact?

- Q1 Run time: the daily check runs at 06:00 UTC every day.
- Q2 Email cap: at most 10 reminder emails per person per daily run; the rest still land in the web inbox, and the last email says how many more are waiting there.
- Q3 Missed run: a metric records each organisation's last finished daily check; an alert fires when any active organisation has none in the last 26 hours.
- Carried in without a question: TypeScript in `api` and `worker`; tests first with 80% coverage; no speed targets before the MVP, with the daily check's duration and email results measured; bounds of 50 seconds per daily-check request, 10 seconds per email send and 200 rows in the stale-and-due list; row-level security on all new tables and isolation tests for every new route and job kind; ids and counts only in logs, metrics and jobs; 3 email attempts then the dead-letter queue and its existing alert; sized for 100 people per organisation.

- Looks correct
- Request changes

[Answer]: Looks correct
