# CI/CD Pipeline — U4 AI gateway

U4 changes the existing pipeline in three places: one new secret travels from GitHub to our hosted copy, CI tests against a stub provider, and the start-up and preflight checks know the new name. No new job, image, container, volume or port (NFR12.1). The existing pipeline is U1's and U2's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`); this file lists only what U4 adds. Answers are `Q<n>` in `infrastructure-design-questions.md`.

## The new secret: `AI_KEY_ENCRYPTION_KEYS`

| Where | What U4 adds |
|---|---|
| `.env.example` | The name with no value, and the comment `# 1:<32 random bytes, base64>; generate with: openssl rand -base64 32` |
| `compose.yaml` and `compose.hosted.yaml` | `AI_KEY_ENCRYPTION_KEYS: ${AI_KEY_ENCRYPTION_KEYS:?}` on `api` and `migrate` (the hosted file's `!override` environment lists repeat it). `migrate` needs it because the key check and the reseal run there (below). `worker` and `web` never get it |
| `api` start-up | Added to the required names in every install mode; `api` refuses to start if it is missing or malformed |
| `migrate` (every run and `--check`) | Checks the value's shape, then, as the owner role that may read across organisations, checks that every key version referenced by a stored credential is listed and opens one credential per version (`../nfr-design/security-design.md`, start-up check). A failure stops the migration or the preflight with the version named, so a wrong value never reaches `api` |
| Deploy preflight (`migrate --check`) | Runs the `migrate` checks above with the VM's `.env`, which Compose passes into the `migrate` container; a missing or wrong value stops the deploy before anything changes |
| CI (`ci.yml`, "Generate the CI .env") | `AI_KEY_ENCRYPTION_KEYS=1:$(openssl rand -base64 32)`, a fresh random value for every run, never a real key |
| Our hosted copy (Q1) | A GitHub Actions secret, `AI_KEY_ENCRYPTION_KEYS`, in the `live` environment that `deploy.yml`'s job already uses. A new deploy step writes it into the VM's `/opt/context-engine/.env` before the preflight (below) |
| Self-hosters | Set it themselves, like `BETTER_AUTH_SECRET`; `deploy/README.md` gets the line and the rotation steps |

## Deploy job change (Q1)

A step "Write the AI encryption key" runs after "SSH setup" and before "Preflight":

1. The step maps the secret into a step environment variable (`env: AI_KEY: ${{ secrets.AI_KEY_ENCRYPTION_KEYS }}`), so it never appears in the workflow's command text, and GitHub masks it in the log.
2. It copies `deploy/set-env-key.sh` to `/opt/context-engine/` with the existing `scp`, then runs `printf '%s' "$AI_KEY" | ssh "$HOST" "/opt/context-engine/set-env-key.sh /opt/context-engine/.env AI_KEY_ENCRYPTION_KEYS"`: the value travels on the SSH connection's standard input, never as an argument, so it is never in a process list on either side.
3. `deploy/set-env-key.sh` (POSIX shell) reads the value from standard input, refuses an empty value or one containing a newline, writes `.env` without that name plus `NAME=value` to a temporary file in the same directory with `umask 077`, and renames it over `.env`, so the file is replaced whole and stays `600`.
4. If the secret is empty in GitHub, the step fails with "AI_KEY_ENCRYPTION_KEYS is not set in the live environment" before connecting, and nothing is deployed.

`deploy/set-env-key.sh` has a CI test (Vitest, running the script on a temporary file): it adds a missing name, replaces an existing one, leaves every other line unchanged, keeps mode `600`, and refuses empty and multi-line values.

Because GitHub writes it on every deploy, losing the VM does not lose the value: a rebuilt VM gets it on the next deploy. GitHub Actions secrets cannot be read back, so whoever creates or rotates it keeps the steps below; the value itself never needs to be read.

## Rotation on our hosted copy (W6 in the Functional Design)

1. In GitHub, set the secret to the new list with the new version first and the old one kept, for example `2:<new>,1:<old>`.
2. Deploy (any merge, or re-run the last deploy). Every `api` copy now lists both versions.
3. Over SSH, in `/opt/context-engine`, run `docker compose -f compose.yaml -f compose.hosted.yaml --env-file .env run --rm --no-deps migrate node db/src/reseal-ai-keys.ts`; it re-seals every stored key with version 2, as the owner role, and prints the count per version. It ships in the `migrate` image, which already runs `node` scripts from `db/src/`.
4. When version 1 shows 0, set the secret to `2:<new>` and deploy again.

## Tests in CI

| Stage | U4 adds | Gate |
|---|---|---|
| Unit and integration (`vitest`, tests first, 80% coverage) | Gateway tests against an in-process stub provider speaking the Anthropic and OpenAI-compatible formats: results, timeouts, limits, caps, key sealing, the address guard with a stubbed resolver, the worker client's schema round trip | Failing test or coverage below 80% blocks the merge (NFR11.1) |
| Isolation check (`npm run check:isolation`) | `ai_model_configs`, `ai_provider_credentials`, the four settings routes and `POST /internal/ai/complete` are listed and each has an isolation test (NFR14.2, NFR14.3) | A missing entry fails CI |
| OpenAPI diff | The settings routes match the spec; the C5 changes in the Functional Design are additive | A breaking change inside `/v1` fails CI |
| End-to-end (Compose, both shapes) | One check: an Admin of organisation A reads `/settings/ai-model` and gets "not configured" with no key fields; organisation B's Admin gets `404` on A's address | Failure blocks the merge |
| Secret scan (gitleaks) | Unchanged; the stub provider uses obviously fake keys | A finding blocks the merge |

No real provider is called in CI and no provider key is stored in GitHub.

## Rollback

Unchanged: redeploy the previous image tag with `up -d --no-deps web api worker`. An `api` image from before U4 ignores the new variable and tables. Rolling forward again needs nothing extra, because the secret and the sealed keys are untouched by a rollback.

## Sources
- `infrastructure-design-questions.md` Q1 and the confirmed summary.
- `../nfr-design/security-design.md`, `../nfr-design/logical-components.md`.
- `../functional-design/functional-spec.md` (W6).
- `inception/domain-design/components.md` (AIGateway: external dependencies on hosted providers, self-run endpoints and the secret store).
- `.github/workflows/ci.yml`, `.github/workflows/deploy.yml` (existing pipeline).
