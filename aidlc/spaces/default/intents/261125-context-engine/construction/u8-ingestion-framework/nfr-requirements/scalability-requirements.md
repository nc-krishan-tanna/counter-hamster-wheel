# Scalability Requirements — U8 ingestion framework

Sized for a 100-person organisation on one host, ready for a second copy (NFR4). Sizes are measured in U20, not fixed here (Q3). Answers are in `nfr-requirements-questions.md` (summary confirmed); rules are in `../functional-design/rules.md`.

| ID | Requirement | Measure |
|---|---|---|
| NFR4.7 | `api` and `worker` keep no local U8 state | Sync position, health and documents are in PostgreSQL; files and text in the object store; a second `api` or `worker` copy runs with no code change. Test: two worker copies against one database never run the same connection's sync at once (singleton key and lease, BR3.4) |
| NFR4.8 | The scheduler runs safely in several `api` copies | The per-minute timer queues `connection.sync` with the per-connection singleton key, so two `api` copies queue one job, not two. Test: two timers ticking together leave one queued job per due connection |
| NFR4.9 | Large connections progress in steps | A first sync of a large connection runs as a chain of continuation jobs (NFR4.2) and saves its position after every page (BR3.5); it never blocks other connections, because each connection has its own job and the concurrency limit (NFR4.3) is shared fairly by job order |
| NFR4.10 | Storage grows outside the database | Text and raw files go to the object store; the database holds references, hashes and the paragraph index only. Sync runs are kept 30 days. Measured growth (documents, versions, object bytes per organisation) is exported for U20 |
| NFR4.11 | Listener connections are bounded | Listen-mode connectors (for example Slack Socket Mode) run at most one listener per connection across all worker copies, held by a lease; U20 measures how many one copy can hold |

## Sources

- `nfr-requirements-questions.md` Q3.
- `../functional-design/rules.md` BR3.4, BR3.5; `../functional-design/functional-spec.md` W5, W6.
- `inception/requirements-analysis/requirements.md` NFR4.
