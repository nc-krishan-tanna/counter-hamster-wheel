## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-11-30T14:38:06Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | api/src/identity/services.ts > keepAnAdmin, changeRole, setPersonStatus (with api/src/identity/repo.ts > countActiveOwnAdmins) | The "last active Admin cannot be demoted or deactivated" rule (BR3.2) is a count-then-update inside one ordinary transaction with no lock. Two Admins who demote or deactivate each other at the same moment both see "another active Admin exists" and both succeed, leaving the organisation with no Admin. The setup claim already locks the organisation row for this reason, and `lockOrganisation` exists in `api/src/tenancy/repo.ts`, but the people routes do not use it. No test covers two simultaneous changes. | Take a row lock on the organisation (or on the organisation's active Admin rows) before the count in `keepAnAdmin`, and add a test that runs two opposing demotions concurrently and expects one to be refused. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/code-generation/code-summary.md > Results | Coverage was not measured ("Not run: coverage"). The team floor is 80% line coverage, so the claim that the Unit meets the testing posture has no measurement behind it. Google and Microsoft sign-in and the real Resend provider are also untested. | Record the coverage figure at Build and Test, and say plainly which provider paths are unverified. | New |
| R-03 | Minor | api/src/routes/operator.ts and api/src/access/pipeline.ts > operator class | Operator routes that change data (suspension, support sessions) run no Origin check, unlike organisation sessions. The cookie is SameSite=lax, which blocks the cross-site cases today. | Apply the same Origin check to the operator class, so safety does not rest on cookie settings alone. | New |
| R-04 | Minor | deploy/Caddyfile.hosted > operator site `@operator` matcher | Caddy forwards `/api/operator-auth/*`, but the api mounts no handler there, so the path is dead. If someone later mounts Better Auth's own handler, its password and code routes would bypass the unit's wrong-password and wrong-code limits (Better Auth's limiter is off). | Remove that path from the matcher, or add a test that nothing is served under it. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u2.test` | PASS: 39 files, 270 tests passed | Matches the code summary. It does not cover the concurrent last-Admin case. |
| `aidlc engine sensor-traceability` | pass: true, no gaps, orphans or invalid entries | Traceability is complete. |
| `npm run typecheck` | clean | No type errors. |
| `npx eslint .` | no output (clean) | No lint failures. |
| Construction Verification Command and e2e | Not run by this review (needs the containers) | The summary's e2e results are the author's own, for the person to weigh at the checkpoint. |

### Summary

The request pipeline, the operator sign-in, the support-access log and the system-role functions held up under attack, and tests, types and lint are clean. The one real defect is the unlocked last-Admin check, which a concurrent pair of requests can defeat. It is a single Major and not blocking, but it should be fixed.
