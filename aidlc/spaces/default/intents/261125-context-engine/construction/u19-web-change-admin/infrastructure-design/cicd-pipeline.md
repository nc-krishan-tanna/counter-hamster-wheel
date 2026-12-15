# CI/CD Pipeline: U19 u19-web-change-admin

The existing pipeline stays: `.github/workflows/ci.yml` on every pull request, `deploy.yml` deploying `main` to the team's live copy, and `release.yml` publishing images on a version tag. U19 adds checks inside these jobs. It adds no new workflow.

| Check | Job | What fails the build |
|---|---|---|
| Format, lint, typecheck | existing `npm run format:check`, `lint`, `typecheck` | Any error, including ESLint `no-console`, which U19 adds to `eslint.config.js` for `web/src` with one allowed logger file (NFR6.2) |
| Web component tests with axe | existing `npm test` (Vitest, jsdom, Testing Library), now with axe-core run on every U19 screen and state | A failing test or any axe violation (NFR7.2) |
| Coverage | existing `npm test` coverage thresholds | Below 80% lines for `web` and for U19's api code (NFR11.2) |
| API route tests | existing `npm test` with the database test containers | A failing role, validation, isolation or index-plan test |
| Isolation check | existing `npm run check:isolation`, extended with U19's routes | Any new route without its isolation test (NFR14.1) |
| OpenAPI breaking-change check | existing step | Anything but additions in `v1.yaml` or `operator.yaml` |
| Secret scan | existing gitleaks step | Any secret in the repository (NFR5.3) |
| Images and end-to-end | existing Compose job: build, `docker compose up`, W-tests, hosted-shape run | A new end-to-end test fails: through Caddy, `/reviews/<id>` answers with the page, `/v1/unknown` answers with the API's 404, `/healthz` answers 200 on both addresses, an unknown `/operator/x` at the operator address answers the API's 404, and the security headers are present on the organisation address and, in the hosted shape, on the operator address |
| Sign-in under the CSP | same Compose job | Email-and-password sign-in through the page works with the CSP on. Google and Microsoft sign-in redirect off-site, which `form-action` does not limit. A manual check on the hosted copy after deploy confirms them (NFR5.4) |

## Deploy and rollback

Deploy on merge to `main`, unchanged. Done means healthy: the existing health check on the deployed copy must pass. Rollback is to redeploy the previous image tag, which is safe because the migration only adds things (`infrastructure-specification.md`).

## Manual steps before the unit's checkpoint

The keyboard and screen-reader pass from NFR7.3 (VoiceOver on Safari, NVDA on Firefox or Chrome) runs at 320, 768 and 1280 px, with results recorded in `construction/u19-web-change-admin/accessibility-check.md`. The usability sessions with non-technical colleagues come after the build (functional design Q4) and are not part of CI.

## Sources

- `construction/u19-web-change-admin/nfr-design/security-design.md`, `performance-design.md`, `logical-components.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md`.
- `inception/domain-design/components.md`, `inception/contract-design/contract-summary.md`.
- Existing pipeline: `.github/workflows/ci.yml`, `deploy.yml`, `release.yml`.
