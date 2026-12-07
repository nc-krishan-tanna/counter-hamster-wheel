# Performance Requirements — U8 ingestion framework

U8 carries no latency or size target of its own (Q3, Q5): NFR1 (95% of proposals within 5 minutes) is measured end to end once U9 exists, and document counts, first-sync time and syncs at once are measured and tuned in U20's load check. U8 keeps the bounds below so no single call or job can run away, and exports its timings (`observability-requirements.md`). Answers are in `nfr-requirements-questions.md` (summary confirmed); rules are in `../functional-design/rules.md`.

| ID | Requirement | Measure |
|---|---|---|
| NFR1.1 | U8 does not add avoidable delay to NFR1 | A verified push queues `connection.sync` at once (BR3.3); without push the safety check is every 2 minutes (BR3.1). U8 exports push-to-job and save-to-job timings so U9 and U20 can see U8's share. No pass/fail target in U8 (Q5). Test: with the test connector, a push leads to a queued sync without waiting for the scheduler |
| NFR4.1 | Every connector call is time-limited | testConnection and describeScopes 30 s; listChanges and fetchDocument 60 s per call (BR3.9). Test: a test connector that hangs is cut off at the limit and the sync records `timeout` |
| NFR4.2 | Each sync job is bounded | A sync stops taking new documents after 500 documents or 8 minutes and queues a continuation (BR3.5). Test: with a small injected limit, a large listing is split across runs with no document missing or stored twice |
| NFR4.3 | Syncs at once are limited per worker copy | The `connection.sync` handler takes at most 4 jobs at once per worker copy, set by `INGESTION_SYNC_CONCURRENCY` (default 4); U20 tunes it (Q3) |
| NFR4.4 | The push address answers quickly | It answers within 2 seconds, doing only token lookup, verification and queueing (BR3.3); no provider or object-store call on that path |
| NFR4.5 | Uploads are bounded | 25 MB per file (BR5.2); text extraction 60 s and 512 MB per file (security NFR5.8); `POST /uploads` streams to the object store and never holds the whole file in memory |
| NFR4.6 | Lists are paged | `GET /connections` returns every connection of the organisation (expected at most tens) in one answer; scope options and any list of source documents use C1 cursor pagination, default 50, at most 200 |

## Sources

- `nfr-requirements-questions.md` Q3, Q5.
- `../functional-design/rules.md` BR3.1, BR3.3, BR3.5, BR3.9, BR5.2, BR5.3.
- `inception/requirements-analysis/requirements.md` NFR1, NFR4.
- `inception/contract-design/contract-summary.md` C1 pagination.
