# Observability Requirements — u9-extraction

Upstream: NFR13 (health check per service; error rate, sync status and proposal latency measurable), NFR6 (no content in logs), functional design BR2.3, BR8.1.

| ID | Requirement | Target | Source |
|---|---|---|---|
| NFR13.1 | Latency (the NFR1 SLIs) | two histograms, each labelled by outcome, by `everyday` or `backfill`, and by `deferred` or `direct` (definitions in performance-requirements.md): `extraction_end_to_end_seconds` from `changedAt` to the outcome (NFR1.1), and `extraction_in_unit_seconds` from the job being queued to the outcome (NFR1.2) | NFR13, NFR1.1, NFR1.2 |
| NFR13.2 | SLOs and alerts | over everyday, direct outcomes on a rolling 7 days: 95% under 300 s end to end and 95% under 90 s in U9. Alerts: end to end under 90% over 1 hour; in U9 under 90% over 1 hour; more than 5% of runs deferred over 1 hour (so the deferred exclusion cannot hide a problem) | NFR1 |
| NFR13.3 | Backlog | gauges `extraction_waiting_runs` and `extraction_oldest_waiting_seconds` per install, labelled by reason (model unavailable, cap reached, backfill); Admin notice after 24 hours (BR2.3) | BR2.3 |
| NFR13.4 | Outcomes | counter `extraction_statements_total` by confidence and outcome (proposed, sighted-item, sighted-open-proposal, sighted-rejected-proposal, re-raised, dropped-low-confidence) | FR6.1 |
| NFR13.5 | Errors | counter `extraction_runs_total` by end state (done, gone, superseded, failed); alert when `failed` exceeds 5 in an hour for one install | NFR13 |
| NFR13.6 | Model use | counters `extraction_model_calls_total` by call kind and result, and `extraction_passages_read_total`, so cost per organisation and the daily cap can be checked | Q1 |
| NFR13.7 | Stuck runs | gauge `extraction_stuck_runs` (NFR10.8) | NFR10.8 |
| NFR13.8 | Logs | one structured line per run state change with organisation id, run id, document id, state, counts and reason; never content (NFR6.5) | NFR6 |
| NFR13.9 | Health | no new service: the worker's existing health check covers the handler; the worker's readiness fails only if it cannot reach the queue, not when the model is down | NFR13 |
| NFR13.10 | Visible to Admins | the Settings AI section shows the backlog, the reason, backfill left and today's use against the cap | Q1, Q3 |

Metrics carry no organisation label on the hosted service (it would expose customer names and grow without bound); per-organisation figures are in the Settings view.
