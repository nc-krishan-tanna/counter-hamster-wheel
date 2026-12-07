## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-07T11:35:30Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/tech-stack-decisions.md > NFR1.2 (and traceability.json NFR1 row) | NFR1.2 says it keeps U10 inside NFR1's budget (95% of proposals within 5 minutes of the content being saved), but the same row says Meet transcripts are offered within 15 minutes when push is active (Q6 answer A, BR5.5). Transcripts therefore miss the 5-minute budget by 3x whenever push is on, and the traceability row marks NFR1 as OK. The "about a minute" and "2 minutes" figures also lean on U8's NFR1.1, which is not in the U8 files this unit points to. | State plainly that transcripts are outside the NFR1 budget (or bring them inside it), record the gap as a decided exception or a risk, and change the traceability status for NFR1 to match. Quote the U8 check intervals this relies on from a U8 file that actually holds them. | Unresolved |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/security-requirements.md > NFR5.14 and NFR5.14's interaction with BR1.2 testConnection | The token cache is keyed by key id, subject and scopes and is reused for about 55 minutes. testConnection (BR1.2) must prove the supplied key works, but no requirement says it bypasses the cache. If an Admin replaces credentials with a key that has the same private_key_id and a wrong or revoked private_key, or a deleted key, testConnection can pass from a cached token and U8 saves a broken connection. NFR14.2 also describes the key differently ("keyed by key id and subject", no hash, no scopes). | Add a requirement that testConnection never reads the cache (or that the cache key includes a hash of the private key), with a test that a wrong key under a cached key id fails. Make NFR14.2 and NFR5.14 describe the same cache key. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/security-requirements.md > NFR5.15 (Measure) | NFR5.15 says the ctx.fetch-only rule is enforced by "a lint rule (U8 BR1.4)". U8's security requirements (NFR5.9) describe that rule as a ban on importing the database, API client, keyring and logger. It does not say it blocks a global `fetch`, `node:http(s)` or a library making its own requests, which matters here because `jose` is a new dependency. The proposed unit test only records URLs sent through the fake `ctx.fetch`, so a direct network call would be invisible to it. The ctx.fetch-only rule has no check that would catch a breach. | Add a measurable control: a lint or CI check in U10 that forbids global `fetch`, `node:http`, `node:https`, `undici` and any `jose` remote key-set or fetch helper in `connectors/src/google/`, and a test that fails if the fake `ctx.fetch` is not the only path (for example by stubbing global `fetch` to throw). Or confirm and quote that U8's rule already does this. | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/tech-stack-decisions.md > NFR11.2 | Fixtures are described as "recorded Google answers". Recording from a real Workspace risks real file names, people and customer ids in the repository, against the project rule never to commit real organisation content. | Say the fixtures are hand-built or scrubbed synthetic data, with no real ids or emails, and add a check that fixtures hold only the planted markers. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/security-requirements.md > NFR5.18 | The requirement says U10 "never acts outside the customer id testConnection returned", but U10 holds no state between calls (NFR14.2) and no C4 call hands it the customer id. Nothing in the design says how this is enforced or tested. | Name the mechanism (for example, the Directory customer is re-read on listChanges and compared, or the id is checked through the Admin's own domain), or drop that clause and keep the subject-limit test. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/security-requirements.md > NFR5.17 | A bad cursor or subscription id is "treated as null (BR3.1) or refused with not-supported" with no rule for which. Treating a tampered cursor as null forces a full relisting of every chosen scope, so the choice has real cost and affects the test. | Fix one outcome for each of cursor and subscription id, and say what the test expects. | Resolved (reviewer) |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/tech-stack-decisions.md > NFR4.12 and NFR10.9 | Time and size limits are measured only for listChanges. describeScopes (2,000 options each of folders and people, with folder path labels that need parent lookups) is "within 30 seconds" with no test. testConnection, subscribe, fetchDocument (a 25 MB file or a 5,000,000-character sheet) have no stated time or memory measure. NFR10.9 cites "BR4.x", which is not a rule ID. | Add a test per C4 operation that it finishes inside its C4 limit on a large fixture, add a memory ceiling for fetchDocument, and cite the exact BR IDs (BR4.1 to BR4.6). | Resolved (reviewer) |
| R-08 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/tech-stack-decisions.md > NFR12.9 | `jose` is chosen but no version is given, and `connectors/package.json` pins every dependency exactly (it holds only `zod` 4.6.7). The documentation lookup was unavailable, so jose's API, the Meet delegation and the channel lifetime (Q6 wording says about a day, BR5.1 assumes a week) are all unchecked. | Name the pinned `jose` version to add to `connectors/package.json`, and make the Code Generation check of the Risks list a gate before building BR3.6 and BR5.1. | Resolved (reviewer) |
| R-09 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/nfr-requirements/traceability.json > coverage row NFR1 | The NFR1 row says `OK`, but NFR1.2 records a decided-pending exception: transcripts take up to 15 minutes while push is active, against NFR1's 5-minute target. A reader of the trace alone would think the target is met. | Change the row to a partial or exception status, or add a note pointing to the NFR1.2 exception and the open decision at the checkpoint. | New |

> R-01 Reviewer note: tech-stack-decisions.md NFR1.2 now states the 15-minute transcript exception plainly, names the fix, flags it for the person's decision, and quotes U8 BR3.1 (checked against U8 functional-design/rules.md line 108: 15 min with push, 2 min without). Remaining gap: traceability.json still marks NFR1 as `OK` with target NFR1.2 and no mention of the exception. No longer blocking.

> R-02 Reviewer note: NFR5.14 keys the cache on a hash of the private key, subject and scopes, and `testConnection` never reads the cache. Tests cover both cases. NFR14.2 now matches.

> R-03 Reviewer note: NFR5.15 adds an ESLint rule scoped to `connectors/src/google/**` that bans global fetch, node network modules, undici and jose remote helpers. It also adds a test with `globalThis.fetch` stubbed to throw.

> R-04 Reviewer note: NFR11.2 states fixtures are hand-written and synthetic, never captured.

> R-05 Reviewer note: NFR5.18 names the mechanism: directory reads use `customer=my_customer` as the Admin, plus skipping subjects outside the Workspace, with a test.

> R-06 Reviewer note: NFR5.17 fixes one outcome for each case: a bad cursor is treated as null, a bad subscription id makes `unsubscribe` a no-op and `renew` answer not-supported.

> R-07 Reviewer note: NFR4.12 and NFR11.2 give per-operation limit tests, a 30 MB memory ceiling for `fetchDocument`, and exact BR ranges.

> R-08 Reviewer note: NFR12.9 pins `jose` exactly. Its pin matches how `zod` is pinned in connectors/package.json ("4.6.7"). Risks makes the documentation check, with the exact version named, a gate before BR3.6 and BR5.1 are built.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| sensor-traceability (nfr-requirements) | pass: true, no gaps, orphans, missing or invalid entries | Structure is sound. The tool does not check whether the status text matches the content, which is what the one new finding is about. |

### Summary

The three prior Major findings are resolved with testable controls. The single remaining item is that the traceability row should mention the already-documented NFR1 transcript exception, so there are no Critical or Major findings.
