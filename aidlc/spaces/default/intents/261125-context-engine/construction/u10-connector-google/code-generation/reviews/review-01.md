## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-07T14:19:53Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | connectors/src/google/listing.ts > scopeFinder (parents lookup) and the full-listing and changes loops | The ancestry walk makes one sequential Drive call per distinct unknown parent folder, cached only inside one listChanges call. The 45-second check runs only between Google pages, never inside a page's walk. A page of up to 1,000 files in many different folder trees can therefore run past the 60-second listChanges timeout. The cursor is not advanced when a call throws, so the next call repeats the same page with an empty cache, which can stall a large user Drive forever. | Check budget.late() inside the walk and stop mid-page, or keep the folder-parent answers in a bounded structure that survives the call (for example only the chosen-folder ancestry), or cap the page size for user feeds. Add a test with many distinct parents on one page. | New |
| R-02 | Minor | connectors/src/google/listing.ts > budget.report (the `reported` set) | Reports are deduplicated by externalId across the whole call. An upsert followed by a delete of the same file in one call (possible across pages) drops the delete, so the file stays in the index until the next change. | Let a later delete replace an earlier upsert in `changes`, and add a test. | New |
| R-03 | Minor | connectors/src/google/listing.ts > listChanges (cursor reuse) | A cursor is reused when scopesDigest matches. If the feed set changes while the digest stays the same (a folder's owner changes, which changes the `user:<owner>` key), the new feed gets a fresh change token but is never fully listed, so its existing files are missed. | Put the feed keys into the digest, or restart the full listing when a feed has no token in the cursor. | New |
| R-04 | Minor | connectors/src/google/fetch-document.ts > parseId and fetchDocument (deviation 1) | The person to read as comes from the externalId and is checked only against the Directory, not against the subjects the connection's scopes allow (NFR5.18). The risk is low because only U8 writes externalIds, and fetchDocument gets no scopes. | Accept the deviation and record the reasoning in connectors/docs/connector-contract.md. Keep the externalId shape fixed as part of the contract. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Conductor-run: `npx vitest run --coverage.enabled=false u10.test`, lint, typecheck, check:connector-docs | PASS (16 files, 126 tests) | Taken from the conductor's run; I did not re-run it. |
| Static read of connectors/src/google/**, the U8 diffs, and the BR5.7 path | Done | ctx.fetch is used only in client.ts. Scopes are read-only. The push check uses timingSafeEqual. Error messages contain no content or key. |

### Summary

Judgement on the deviations: (1) acceptable, with a Minor note. (2) acceptable, because the fixture is picked by kind. (3) acceptable, since subscribe checks that the subscription id fits before opening any channel. (4) acceptable. (5) The page-token mismatch risk is not real, because Drive change tokens do not depend on pageSize, but the per-page time budget is a real gap (the Major above). (6) acceptable, because the one-day lookback plus meetSeen covers it. (7) acceptable. (8) acceptable, since lint and tests pass. BR5.7 in U8 is correct: renew is attempted first and only `not-supported` leads to unsubscribe, then subscribe with the new push token and a sealed secret. Other errors still report `failed`, and a failed unsubscribe is logged and does not stop the new subscribe. The upsert replaces the old token hash. There is one Major, which is within the allowed limit, so the verdict is READY.
