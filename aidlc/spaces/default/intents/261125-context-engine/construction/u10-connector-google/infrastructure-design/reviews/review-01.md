## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-07T11:43:53Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/infrastructure-design/cicd-pipeline.md > Tests in CI, row `npm run check:connector-docs` | The row says the contract page is regenerated "if it lists registered kinds". `connectors/src/docs.ts` imports only `contract.ts` and never reads the registry, so adding `google` does not change the page. The page does change for another reason the row omits: the BR5.7 change gives `not-supported` from `renew` a new meaning, and the functional spec (Contract changes) says the contract documentation gains it. | Replace the condition with the real trigger: the BR5.7 edit to `contract.ts` (and any `CONTRACT_VERSION` bump) means `node connectors/src/docs.ts --write` must be run and the page committed in the same pull request. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/infrastructure-design/cicd-pipeline.md > Tests in CI, row `npm test` gate "coverage below 80% blocks the merge" | `vitest.config.ts` sets the 80% floor overall and for `api/src/**`, `worker/src/**` and `web/src/**` only. `connectors/src/**` is measured but has no floor of its own, so `connectors/src/google/` could sit below 80% and CI would still pass. The row presents the floor as a gate on U10's code. | Either add a `connectors/src/**` line threshold of 80 to `vitest.config.ts` and list it under "what changes", or state that the floor is aggregate and that U10's own coverage is checked in Code Generation. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/infrastructure-design/cicd-pipeline.md > Build | Three points are loose. (1) The Dockerfiles only `COPY connectors/src`; nothing is built there, so "copy and build" is wrong. (2) The text does not say `jose` goes under `dependencies`. The images run `npm ci --omit=dev`, so a `devDependencies` entry would leave it missing. (3) `registry.ts` imports the Google module statically, so a missing `jose` crashes `api` and `worker` at module load. It is not "the kind refused at start-up" as `logical-components.md` describes, which covers only a failed contract check. | Say `jose` is added under `dependencies`. Name the end-to-end Compose step (`docker compose up -d --wait`) and the deploy `up --wait` health check as the gates that catch a missing runtime dependency. Fix the "build" wording. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u10-connector-google/infrastructure-design/cicd-pipeline.md > Rollback, second bullet | With old images, `worker/src/ingestion/listen-handler.ts` (line 65) throws `unavailable` when the connector is not in the registry, so a push for a leftover Drive channel fails in the worker. It does not "only queue checks". The cited NFR5.6 is about the push route's 202, 401 and 429 answers, not this. Scheduled checks on that connection also stop with `connector-unavailable` (`sync-handler.ts` lines 129 to 134), as the first bullet says. | Reword: leftover channels' pushes are accepted by the route, fail harmlessly in the worker as `unavailable`, and the connection syncs again after roll-forward. Drop the NFR5.6 citation. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Read of `.github/workflows/ci.yml` and `deploy.yml` | Steps match the doc (lint, typecheck, gitleaks, `npm test`, `check:connector-docs`, `check:isolation`, end-to-end with test fixture kind). Deploy publishes images and checks `/healthz`, sign-in and W7. Rollback redeploys the previous tag. | The "unchanged" deploy and release text and the "previous image tag" rollback are accurate. "Existing health check" understates a check that also runs W7. |
| Read of `eslint.config.*` | An existing `connectors/src/**` block bans the global `fetch` and the forbidden imports. A later block for `google/**` replaces those rule options in flat config. | The doc's "U8's ban kept" note is needed and correct. The Google block must restate the full list. |
| Read of `api` and `worker` Dockerfiles | `npm ci --omit=dev --workspace <name>` installs the `@ce/connectors` dependencies. | `jose` reaches both images if it is under `dependencies`. |
| `npm`, `vitest`, `eslint` commands | Not run: this stage produces only prose, and U10 code does not exist yet. | No claim here rests on a test run. |

### Summary

The pipeline text matches the existing workflows and images, and the NFR mapping is sound: each OK names a real gate, and each N/A is application code tested in `npm test` or U8 infrastructure that does not change. No Critical or Major issues. The four Minor points are a wrong trigger for the contract-docs check, a coverage floor that is aggregate rather than per-package, a loose dependency and start-up description, and an imprecise rollback claim about pushes.
