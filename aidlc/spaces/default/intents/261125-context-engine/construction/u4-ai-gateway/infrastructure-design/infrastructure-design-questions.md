# Infrastructure Design Questions — U4 AI gateway

U4 adds no container, volume or port. It adds one required secret, `AI_KEY_ENCRYPTION_KEYS`, and outbound HTTPS from `api` to AI providers (`../nfr-design/logical-components.md`). CI follows the existing pattern: it generates a random value into its `.env` and tests against a stub provider, so no real provider key is ever in CI. One question is left for our own hosted copy.

## Q1. [Operations] Where is the hosted copy's encryption key kept, so it can never be lost?

Our hosted copy's `AI_KEY_ENCRYPTION_KEYS` lives in the VM's `.env`, like `BETTER_AUTH_SECRET`. If the VM is lost and the value with it, every hosted organisation has to re-enter its AI provider key. Database backups hold the sealed keys, which are useless without it.

A. Generate it once on the VM and store a copy in the team's password manager, with at least two tech leads able to open it; the deploy check refuses a deploy when the name is missing from `.env`
B. Keep it as a GitHub Actions secret that the deploy job writes into the VM's `.env` on every deploy
C. Only on the VM, accepting that losing the VM means Admins re-enter keys
X. Other (please specify)

[Answer]: B. GitHub Actions secret

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- The hosted copy's AI_KEY_ENCRYPTION_KEYS is kept as a GitHub Actions secret, which the deploy job writes into the VM's .env on every deploy (Q1)
- CI generates a random value into its .env and tests against a stub provider; no real provider key is ever in CI
- No new container, volume or port; api needs outbound HTTPS to AI providers

- Looks correct
- Request changes

[Answer]: Looks correct
