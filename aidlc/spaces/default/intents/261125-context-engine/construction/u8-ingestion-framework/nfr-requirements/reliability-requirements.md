# Reliability Requirements — U8 ingestion framework

Answers are in `nfr-requirements-questions.md` (summary confirmed); rules are in `../functional-design/rules.md`, workflows in `../functional-design/functional-spec.md`.

| ID | Requirement | Measure |
|---|---|---|
| NFR10.1 | A failing connection never affects others or the rest of the product | Each connection syncs in its own job with its own timeouts; failures are recorded on that connection only; connections and the object store are not part of readiness (BR4.2, C8). Test: with one test connection failing every call and one healthy, the healthy one syncs on time and approvals, browsing and answers still work (AC1.9.1) |
| NFR10.2 | No accepted content is lost or published twice when a container stops mid-sync | Documents, versions, `content.changed` jobs and the cursor are written in one transaction per page (BR3.5); objects written before a commit that never came are only orphans, removed by the daily cleanup. Test: killing the worker between object write and commit, then rerunning, stores each document once and publishes one job per changed version |
| NFR10.3 | No accepted upload is lost | The file is in the object store and the source document plus `upload.process` job are committed together before `POST /uploads` answers (W8); a crash in processing retries per C3. Test: a worker stopped during extraction finishes the upload after restart |
| NFR10.4 | Failure detection matches the agreed rule | Failed at once on access refusal or expiry; after 3 passing failures in a row; a sync where every fetched document was skipped counts as a passing failure; one success clears it (BR4.1). Tests for each path, including rate limits counting toward the 3 |
| NFR10.5 | Push trouble never fails a connection | Lost or expired subscriptions and dropped listeners fall back to the 2-minute check and are re-established by `connection.push-setup` (BR3.2) |
| NFR10.6 | Content-removal jobs complete even after crashes | Removal, purge, retention and orphan jobs delete the object, then null the reference; an object already gone counts as deleted; retries per C3, dead-lettered after 3 attempts (W10) |
| NFR10.7 | Stored files are backed up | Hosted: the object store is Supabase Storage in the same EU project, covered by its backups. Self-hosted: the MinIO data volume is backed up with the database, as documented in `deploy/README.md`. After a restore, a synced document missing from the object store is re-fetched on the next full sync; an upload missing its file is marked `damaged` and its uploader notified (Q4) |
| NFR10.8 | A missing object store degrades only ingestion | When the object store is unreachable, syncs and uploads fail with `storage-unavailable` (a passing failure for syncs, 503 for uploads); everything else keeps working |
| NFR12.1 | Containers only, no single cloud | The object store is reached through the S3 API only: MinIO in Compose, Supabase Storage when hosted, any S3-compatible service for other self-hosters (NFR12) |

## Sources

- `nfr-requirements-questions.md` Q4.
- `../functional-design/rules.md` BR3.2, BR3.5, BR4.1, BR4.2; `../functional-design/functional-spec.md` W8, W10.
- `inception/requirements-analysis/requirements.md` NFR10, NFR12.
- `inception/contract-design/contract-summary.md` C3 retry policy, C8 readiness.
