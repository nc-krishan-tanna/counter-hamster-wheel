**Verdict:** NOT-READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Iteration:** 1
**Verdict Dictated:** no

### Review

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | web/src/screens/editor/ItemEditor.tsx > "Leave confirmation while a change is not saved" effect (deviation 12); functional-spec.md WF4 step 6 and frontend-components.md "Unsaved changes" | The leave confirmation is only a `beforeunload` prompt, so it fires on tab close or reload but not when the person clicks any in-app link or the browser Back button. A draft save is also not retried after it fails until the next keystroke (the effect re-runs only when `version` changes). So a person whose last save failed ("Not saved yet"), or who navigates inside the 2-second window, silently loses typed text on the normal in-app route. The design requires the confirmation "while a save is pending or failed". | Block in-app navigation while `version !== savedVersion`, for example by moving to a data router (`createBrowserRouter`) and using `useBlocker`, or by intercepting link clicks. Add a test that navigating away with an unsaved or failed save asks first. Also retry a failed save without needing another keystroke, or make the blocker cover it. | New |
| R-02 | Minor | deploy/caddy-routes.caddy > `(page)` snippet | `/assets/*` gets `Cache-Control: immutable, max-age=31536000`, but `try_files {path} /index.html` also answers a missing asset path with `index.html`. A stale tab asking for an old hashed chunk after a deploy caches HTML under that URL for a year. The team's rollback is to redeploy the previous image tag, so those clients then keep the bad copy of a file that exists again. | Serve `/assets/*` with no `index.html` fallback (404 when missing), or set `immutable` only on responses that found a file. | New |
| R-03 | Minor | api/src/routes/u2.ts `PUT /settings/organisation` and drafts bodies (deviation 8); functional-spec.md "Every route refuses unknown body fields with 422" | The U19 spec says every route refuses unknown body fields, but the two existing bodies U19 extended (settings with `setupStep`, `setupCompleted`, `logoRef`, and drafts with `proposalId`) still drop unknown fields silently. A misspelled `setupStep` or `proposalId` is ignored, and a revise draft would then be saved as an ordinary draft and raise a new proposal on submit. | Make these two bodies strict, or record the exception in the contract summary and the spec. At minimum, test that a draft with an invalid `proposalId` is refused (the code already does this) and that a misspelled field is handled as the spec says. | New |
| R-04 | Minor | web/src/screens/settings/ConnectionsTab.tsx (deviation 11) and PeopleTab (groups) | Import-only connections are inferred from "kind has no credential fields" (a `shortcut:` comment), choosing projects for an export is not offered, and groups are listed but cannot be created, edited or deleted. The spec lists these under Connections and People and roles. | Log these as follow-up work in the unit notes, or add `takesExports` to `GET /connector-kinds` and the group actions. | New |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/code-generation/code-generation-plan.md > steps 17c and the final step | Step 17c (Uploads) is still unticked though `UploadDialog` and its test exist, and the last step (`code-summary`, `source-manifest.json`, `traceability.json`) is open. Those two files now exist. | Tick 17c and the final step when the files are accepted. | New |
| R-06 | Minor | e2e/w-web-change-admin.u19.test.ts; construction/u19-web-change-admin/accessibility-check.md (code-summary "Not done") | The end-to-end test has not run anywhere (it is only type-checked), and the accessibility pass is blank. The browser's CSP enforcement and the real Caddy page fallback are therefore unverified. This is stated openly and CI will run the test, but the CSP is a security control with no run behind it. | Run the end-to-end file in CI before the checkpoint is approved and quote the result. Fill in the accessibility check at the checkpoint. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u19.test` | PASS: 16 files, 184 tests | Matches code-summary. The suite covers the role matrix, cross-organisation 404s, the logo limits and the CC13 revise path. |
| `npm run typecheck` | PASS | Clean. |
| `eslint web/src api/src/web-admin` | PASS (no output) | Includes the `no-console` rule. |
| SVG probe (style `url()` escapes, `feImage`, MathML) | Not run | A scratch test file inside the repo was refused by the permission classifier, so only the fixtures and code were read. The `href` and `url()` hook, entity refusal and `on*` refusal are covered by fixtures; the exotic cases above are unprobed. |

### Summary

The server side is sound: every new route goes through the role pipeline, runs under row-level security, has an isolation test, and the logo is type-checked from its bytes, cleaned, stored per organisation and served sandboxed. The CC13 revise path locks the proposal and keeps the draft on refusal. The migration backfills organisations that already have an Admin. The one blocking gap is the editor's leave protection, which does not cover in-app navigation and can lose unsaved text after a failed save. The other deviations are acceptable as recorded, with the minor items above to log or fix.
