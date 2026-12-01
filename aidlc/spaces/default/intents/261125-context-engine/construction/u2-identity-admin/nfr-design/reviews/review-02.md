## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-11-30T11:23:54Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/security-design.md > Accountability and isolation > Support reads (NFR14.4) | The design opens the support read as a read-only transaction and also says the support access entry is written "there before returning data". An INSERT cannot run in a read-only transaction, so as written either the read-only guarantee (NFR14.4) or the record-before-data guarantee (NFR9.2) fails. A developer must guess which one gives way. | Specify two steps: first, in a normal transaction, insert the support access entry and commit it. Second, open the read-only transaction for the data and return it only after the first commit. Also state what happens if the second step fails after the entry was written (an entry with no data returned is acceptable and should be said). | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/security-design.md > Sign-in > Lockout and limits (and Refusal timing) | The lockout is keyed on the account and answers `429` with `Retry-After`, while an unknown or uninvited email has no account to count against and answers with the ordinary refusal. After 5 wrong attempts a known email therefore returns a different body than an unknown one, which lets anyone test whether an email has an account anywhere on the service. This breaks NFR5.2 (same message and timing whether or not the email exists) and undoes the 300 ms padding. The design does not say what key the counter uses for emails with no account. | Count attempts against the normalised email string whether or not an account exists, so unknown emails also reach `429` after 5 attempts, with an identical body and `Retry-After`. Add the test "sixth attempt on a known and on an unknown email give the same body". | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/security-design.md > Request pipeline (every request, W3), Operators, First run | The pipeline requires a credential at step 3 and a same-organisation match at step 4 for every request. Several U2 routes have no credential by nature: sign-in, sign-up, password reset, invitation acceptance, the first-run claim, and the Better Auth endpoints. Operator requests at the operator address have no organisation (step 2) and no step that checks the operator session or authorises operator actions (suspend, reactivate, open a support session). The design never says which routes skip which steps or how operator routes are guarded, so a developer cannot build the hook chain without guessing, and a wrong guess either blocks sign-in or leaves routes open. | Add a table of route classes (public pre-auth, authenticated organisation, system/internal, operator) with the pipeline steps each runs and the check that replaces the rest. For operators, name the session check and the rule that only operator sessions may call the suspension and support-session routes. | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/security-design.md > Sign-in > Lockout and limits | The table attributes every limit to "Better Auth's rate limiter with database storage". Better Auth's built-in limiter keys on address and path; per-account lockout, per-organisation invitation caps and per-account reset limits are custom keys. The design does not say whether they use a plugin hook or our own counter table. | State how each custom key is implemented (library setting, hook, or own counter table) and confirm the database storage supports it. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/reliability-design.md > NFR10.1 | "Where the library allows" and "retried on the next sign-in" leave open what a Better Auth user row looks like between account creation and the follow-up write (organisation, role, status). A step 5 principal query on such a row has no defined result. | Define the state of an account created but not yet completed, and that step 5 refuses it, so it can never hold a role by default. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/security-design.md > Sign-in (Refusal timing) | The confirmed summary says every sign-in and invitation refusal is padded to 300 ms. The design pads only sign-in refusals; the invitation clash (Q1 answer B) is not covered. | Either extend the padding to invitation refusals or record that the Q1 answer B makes it unnecessary. | Resolved (reviewer) |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/nfr-design/traceability.json > upstream_ids | NFR13.1 to NFR13.5 (observability) are designed in observability-design.md but are absent from `upstream_ids` and `coverage`, so the traceability check passes without covering them. | Add NFR13.1 to NFR13.5 with targets in observability-design.md. | Resolved (reviewer) |

> R-01 Reviewer note: Support reads now run in three steps. The entry is inserted and committed in a normal transaction, then a read-only transaction reads the data. If the insert fails nothing is read, and a failed read leaves its entry in place (over-records, never under-records).

> R-02 Reviewer note: Lockout now counts against the hashed lower-cased email as typed, whether or not an account exists. An unknown email reaches the same 429. The timing test is stated.

> R-03 Reviewer note: A route-class table gives the steps each class runs and what replaces the rest, including the operator session and second-factor check, the first-run claim, and the bare service address. A route with no class fails start-up.

> R-04 Reviewer note: The limiter is now our own `rate_limit_counters` table with an atomic upsert, called from Better Auth `before` hooks and Fastify `preHandler` hooks. Better Auth's built-in limiter is switched off.

> R-05 Reviewer note: A half-made account is defined as a Better Auth user with an empty `organisation_id`. Step 5 refuses it with 401, and the next sign-in completes it.

> R-06 Reviewer note: The 300 ms hold now covers every invitation refusal as well as sign-in refusals.

> R-07 Reviewer note: NFR13.1 to NFR13.5 are in `upstream_ids` and in the coverage table with targets.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| sensor-traceability (nfr-design) | pass: true; no gaps, orphans, missing_from_table, missing_from_upstream_ids, invalid_entries or invalid_targets | Every upstream NFR is covered with a target. |

### Summary

All seven prior findings are fixed in `security-design.md`, `reliability-design.md` and `traceability.json`, and I found no new architectural concern. A developer can build the pipeline, route classes, lockout, support reads and first-run claim from these documents without further guidance. I did not read `performance-design.md`, `scalability-design.md`, `observability-design.md` or `logical-components.md` in this pass; the traceability sensor passes against them.
