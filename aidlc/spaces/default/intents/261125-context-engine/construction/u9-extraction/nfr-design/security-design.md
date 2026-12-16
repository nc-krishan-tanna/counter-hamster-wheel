# Security Design — u9-extraction

Upstream: `../nfr-requirements/security-requirements.md` (NFR5.1 to NFR5.4, NFR6.1 to NFR6.6, NFR14.1, NFR15.1), functional design BR6.7, BR7.1.

## Trust boundaries

```
connected tool --(U8)--> source text (untrusted) --> worker (system credential) --> api internal routes (RLS per organisation)
                                                   \--> U4 gateway --> organisation's chosen model
api public routes --> readers (role checks, BR7.1 visibility)
```

Source text and model output are untrusted. The worker is trusted only as far as its system credential allows, and every internal route re-checks.

## Controls

| ID | Control | Meets |
|---|---|---|
| SC1 | Internal routes registered with `routeClass: 'internal'`; the access pipeline answers 404 on any other host and requires the worker credential and `X-Organisation-Id` (same as U8). Route tests: wrong host 404, no credential 401, chatbot credential 403 | NFR5.1 |
| SC2 | Each route body is a strict zod schema (unknown fields 422). Ownership checks in the service layer, inside the organisation's RLS transaction: run belongs to document; statement to run; sighting subject equals the subject WF2 recorded on the statement; `finish` only from `reading` (or `waiting` for `superseded`); lease condition (reliability-design.md). Errors: 404 not-found, 409 conflict / lease-lost, 422 validation-failed, 403 forbidden | NFR5.2 |
| SC3 | `POST /proposals`: `unsure` and `reRaisedFrom` accepted only when the principal is the organisation's extraction service account (403 otherwise); `reRaisedFrom` must be a `rejected` proposal with origin `extraction` (409 otherwise) | NFR5.2, NFR5.3 |
| SC4 | Model calls only through `worker/src/ai-gateway-client.ts`; no provider key or address in U9. Test with a self-run configuration and a stub that fails on any outbound call to a hosted provider address | NFR5.4, NFR6.1 |
| SC5 | Prompts built with `promptWithData` for all three calls; passages, candidate item text and nearby proposal text are data blocks. Output shapes: statements (kind, confidence enum, passage index within the batch, wording max 500); match (decision enum, target id, related ids max 5). Ids not in the list given are dropped; a passage index out of range drops the statement. Hostile-passage test as NFR6.6 | NFR6.6 |
| SC6 | Candidate search runs as the extraction service account through U3's own read rules, so restricted items never reach the model | NFR6.2 |
| SC7 | Visibility: proposal sources follow U8 BR6.2 in U6's read; item reads add `placesSeen` for all readers and `sightings` only when the reader is an Admin or an owner of the item (U3's owner check); tests for Contributor, owner, Approver and Admin | NFR6.3 |
| SC8 | Stored text: excerpts cut to 1,000 characters at a word boundary; nothing else from the source kept; `release` called on every run end | NFR6.4 |
| SC9 | Logging: U9 errors are `ExtractionError(code, ids)` whose `message` is the code alone, so the runner's `fail()` (which stores `e.message` in the dead-letter row) stores no content; errors from the gateway client or fetches are wrapped into an `ExtractionError` before they leave the handler. The worker writes through `console.log`, so redaction there cannot be relied on: the handler logs only through one `logExtraction(event)` function whose argument type allows only ids, codes, states and counts (no free-text field), and api routes log the same shape. Test scans the worker's and api's log output, the metrics output and the dead-letter row after a failing run | NFR6.5 |
| SC10 | RLS on every new table (`extraction_documents`, `extraction_runs`, `read_passages`, `extraction_statements`, `sightings`, `item_strength`, `extraction_usage`) with the standard organisation policy; added to the isolation check list for routes, both jobs and the item and proposal reads | NFR14.1 |
| SC11 | No new external service; all data in the organisation's database | NFR15.1 |
