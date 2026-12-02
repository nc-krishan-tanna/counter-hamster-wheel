## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-01T11:53:11Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Critical | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/infrastructure-design/cicd-pipeline.md > The new secret table, rows "Deploy preflight (`migrate --check`)" and "`compose.yaml` and `compose.hosted.yaml`" | The preflight runs `migrate --check` inside the `migrate` container, and it checks the variables that container can see (`checkMigrate` reads the container's environment). In `compose.yaml` the `migrate` service lists only its own variables, and the design gives `AI_KEY_ENCRYPTION_KEYS` to `api` only. So the check would never see the name: it reports it missing on every deploy (blocking every deploy, including self-hosters), or the name is left out of the check and the "stops before anything changes" claim is false. | Choose one and write it down: either pass `AI_KEY_ENCRYPTION_KEYS` to the `migrate` service (and update the "api only" claim and the hosted file's override lists), or make the preflight check the `.env` file by name another way. Name the file that changes (`db/src/config.ts` `deployMissingKeys`, `compose.yaml`). | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/infrastructure-design/cicd-pipeline.md > "Our hosted copy (Q1)" row and "Deploy job change" step 3 | The design stores the secret in a GitHub environment called `production`. The real `deploy.yml` (and `uptime.yml`) use `environment: live`, and the other deploy secrets (SSH key, seed passwords) live there with its main-only branch rule. A secret set in `production` is invisible to the job, so step 3 fails every deploy with "not set". | Say the secret goes in the `live` environment, and that the deploy step reads `secrets.AI_KEY_ENCRYPTION_KEYS` from it. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/infrastructure-design/cicd-pipeline.md > "Deploy job change" step 1 and 2 | The design does not say how the value gets to the SSH standard input without appearing in the job script. In this repo's deploy job, secrets reach scripts through `env:` blocks; the existing "SSH setup" step puts secrets in the command text instead. The remote script is also unwritten (no path, no handling of `+`, `/`, `=` in base64 values, no check that the file keeps its owner and `600`), and the VM-side script has no named file or test. A developer has to guess. | Specify the step: pass the secret as a step `env:` variable, pipe it with `printf '%s'` into `ssh "$HOST" 'cat > ...'`, name the script file (and where it is copied from), and describe how it is tested (for example against a temporary `.env`). | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/infrastructure-design/cicd-pipeline.md > "Rotation on our hosted copy" step 3 | `docker compose ... run --rm api npm run ai-keys:reseal` omits the files the real deploy uses (`-f compose.yaml -f compose.hosted.yaml --env-file .env --env-file release.env`) and `--no-deps`; without `release.env` the image tag defaults to `local`. The script `ai-keys:reseal` does not exist yet and may not be available in the production `api` image. | Write the full command as the deploy job writes it, and state that the script is shipped in the `api` image. | Unresolved |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/infrastructure-design/traceability.json > NFR5.3, NFR5.5, NFR5.6, NFR5.7, NFR6.1, NFR10.1, NFR15.1 | Seven of thirteen rows are N/A and the reasons only say "application"; for example NFR10.1 ("readiness checks unchanged") is not checked against the new start-up key check, which can stop `api` becoming ready. | Add the readiness effect of the start-up key check to a covered section, or make the N/A reasons say why no pipeline change is needed. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/infrastructure-design/cicd-pipeline.md > "The new secret" table, row "`compose.yaml` and `compose.hosted.yaml`" | It says the hosted file's `!override` environment lists repeat the name. In `compose.hosted.yaml` only `web` has `environment: !override`; `api` and `migrate` inherit from `compose.yaml`. `web` must not get the name. | Say the hosted file needs no change for this variable. | New |

> R-01 Reviewer note: The design now gives `AI_KEY_ENCRYPTION_KEYS` to the `migrate` service as well as `api`, and says the check runs there. This matches `compose.yaml`, where `migrate` lists its own variables and the preflight (`deploy.yml`) runs `migrate --check` in that container.

> R-02 Reviewer note: The secret is now placed in the `live` environment, the one `deploy.yml` uses (`environment: live`).

> R-03 Reviewer note: Deploy step is now specified: `env:` mapping, `printf '%s'` piped over `ssh`, `deploy/set-env-key.sh` named with its behaviour (empty and multi-line refused, same-directory temp file, `umask 077`, rename) and a Vitest test.

> R-04 Reviewer note: Rotation step 3 now names the right script (`db/src/reseal-ai-keys.ts` in the `migrate` image, which fits `db/Dockerfile`) and uses `--no-deps`. It still omits `--env-file release.env`, so `IMAGE_TAG` falls back to `local` and Compose looks for a `local` image on the VM instead of the deployed one.

> R-05 Reviewer note: The NFR10.1 reason now points at the migrate key check; the other N/A reasons are acceptable.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Manual check against `compose.yaml`, `compose.hosted.yaml`, `deploy.yml`, `ci.yml`, `db/src/config.ts`, `db/Dockerfile` | Design matches the real files apart from the two Minor points | `deployMissingKeys` in `db/src/config.ts` does not yet list the new name, but the design says to add it. |

### Summary

The Critical and both Major findings from iteration 1 are resolved, and the design is now something a developer can build from. Two Minor wording and command gaps remain (rotation command's missing `release.env`; the hosted file needs no override change). Neither blocks.
