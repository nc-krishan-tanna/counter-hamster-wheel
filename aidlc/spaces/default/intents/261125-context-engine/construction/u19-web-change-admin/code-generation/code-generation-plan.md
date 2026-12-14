# Code Generation Plan: U19 u19-web-change-admin

## Summary

- Builds: the web app's change and admin screens (shell, Reviews, Editor, Settings, notifications, first-run setup, sign-in, hosted sign-up, suspended, support log, operator console) and the API additions behind them (CC1 to CC14, logo serving)
- Touches: `web/src/` (rebuilt around path routing), `api/src/` (new routes, limits, SVG cleaning), `db/src/migrations/<next>_web_change_admin.ts`, `deploy/caddy-routes.caddy`, `deploy/Caddyfile.hosted`, `eslint.config.js`, `api/openapi/*.yaml`, contract summary
- Tests: about 160 tests in `*.u19.test.ts(x)` files, written first: about 25 database and repository, 15 sanitiser and logic, 50 API route (roles, validation, isolation, index plans), 65 screen tests with an axe check on every screen and state, plus one end-to-end file through Caddy

Methodology: TDD from the Testing Contract (`team`, standard strategy, 80% floor). Each layer goes Red (failing test, failing output recorded), then Green (least code that passes), then Refactor with the tests green. The work is committed on the branch in three reviewable steps (functional design Q2): (1) steps 1 to 17a to 17c (database, server, shell, Reviews, Editor); (2) 17d to 17f (Settings, notifications, first run, sign-in); (3) 17g, 18 and 19 (hosted screens, deploy, docs).

Design inputs: `functional-design/functional-spec.md` and `frontend-components.md`; `nfr-requirements/*`; `nfr-design/security-design.md`, `performance-design.md`, `logical-components.md`; `infrastructure-design/infrastructure-specification.md`, `cicd-pipeline.md`; `inception/contract-design/contract-summary.md`; `inception/units-generation/unit-of-work.md`; `inception/requirements-analysis/requirements.md`.

## Steps

### Step 1: Project structure and production configuration skeleton
- [x] `web`: add React Router, Tailwind (with its Vite plugin), the shadcn/ui components the screens use (copied into `web/src/components/ui`: Button, Input, Textarea, Select, Radio Group, Checkbox, Tabs, Table, Dialog, Alert Dialog, Alert, Badge, Card, Sheet, Dropdown Menu, Navigation Menu, Popover, Command, Progress, Sonner), Radix primitives, `lucide-react` icons, Tiptap (`@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-mention`). Tiptap is created with `injectCSS: false` (security design CSP).
- [x] `api`: move `jsdom` to a dependency of `api` and add `dompurify` (NFR12.4).
- [x] Root: add `axe-core` as a development dependency.
- [x] Folder skeleton: `web/src/app/` (router, shell), `web/src/screens/<screen>/`, `web/src/lib/` (api client, hooks), `api/src/web-admin/` (U19 routes and services).
- Stories: all U19 stories (foundation).

### Step 2: Bootstrap the test runner and record the unit-scoped command
- [x] `web/test/setup.ts`: add an `expectNoAxeViolations(container)` helper over `axe-core`, and a jsdom `matchMedia` stub for the theme and narrow-screen hooks.
- [x] Confirm the unit-scoped command runs (with no U19 tests yet it reports no files): `npx vitest run --coverage.enabled=false u19.test`.
- NFR7.2, NFR11.1.

### Step 3: Data model — Red
- [x] `db/test/web-change-admin-schema.u19.test.ts` (failing):
  - `organisation_logos` (`logo_id`, `organisation_id`, `object_key`, `content_type`, `size_bytes`, `created_at`) exists with row-level security `organisation_only` and `ce_api` grants: one organisation cannot read another's rows (NFR5.5, NFR14.1).
  - `organisations.setup_guide_completed_at` and `organisations.setup_guide_step` (check 1 to 4) exist and `ce_api` may update them (CC8, AC6.7.3).
  - Backfill: an organisation with an Admin before the migration has `setup_guide_completed_at` set; one without does not (NFR10.6).
  - Indexes exist: `"user"(organisation_id, lower(name) text_pattern_ops)`, `groups(organisation_id, lower(name) text_pattern_ops)` (CC5, NFR4.2), `invitations(organisation_id, created_at desc, invitation_id) where status = 'pending'` (CC12, NFR4.2).
- [x] Record the failing output.

### Step 4: Data model — Green
- [x] `db/src/migrations/<next>_web_change_admin.ts` (0025 today; renumbered before merging if taken), forward-only, creating exactly the table, columns, grants, backfill and indexes in Step 3. Register it in `db/src/migrate.ts`; add the table and columns to `db/src/schema.ts`.

### Step 5: Data model — Refactor
- [x] Tidy the migration with tests green; check that `UNIQUE (organisation_id, name)` on `groups` does not already serve the `lower(name)` prefix search (it does not: different expression), so the index stays.

### Step 6: Repository — Red
- [x] `api/test/web-admin/repo.u19.test.ts` (failing): directory search by name prefix within one organisation, active people and groups only, at most 20, `canOwn` false for Readers (CC5, AC6.3.2); ownership counts and first 20 titles (CC6); pending invitations paged by `created_at` (CC12); proposals filtered by proposer (CC4, AC2.13.1); logo row create, replace-unsaved, find-for-organisation (CC7); setup-guide read and write (CC8).
- [x] Index-plan tests: each query above, run with `SET enable_seqscan = off` on seeded data, uses its intended index (NFR4.2).

### Step 7: Repository — Green
- [x] `api/src/web-admin/repo.ts` with those queries through the organisation-scoped transaction; `proposer` filter added to U6's proposal list query.

### Step 8: Repository — Refactor
- [x] Tidy with tests green.

### Step 9: Business logic — Red
- [x] `api/test/web-admin/svg.u19.test.ts` (failing): hostile SVGs are refused (`<script>`, `on*` handler, external `href` and `xlink:href`, `foreignObject`, `<use>` of a remote file, entity expansion); real exports from common design tools are accepted with comments, XML declaration, DOCTYPE, `<metadata>` and editor namespaces removed; the stored bytes are the cleaned serialisation (NFR5.5).
- [x] `api/test/web-admin/logo.u19.test.ts` (failing): type read from the first bytes (PNG, WebP, SVG), wrong type and over 512 KB refused, the name and sent type ignored (NFR5.5).
- [x] `api/test/web-admin/services.u19.test.ts` (failing): address availability reuses U2's `validateAddress`, reserved names answer not available, never names the holder (CC11, NFR5.6); dead-letter retry and discard write Admin activity entries `dead-letter.retried` and `dead-letter.discarded` with the reason (CC2, CC3, NFR9.1); `logoRef` accepted only when it is this organisation's row (NFR5.5); setup-guide step and completion (CC8).

### Step 10: Business logic — Green
- [x] `api/src/web-admin/svg.ts`: DOMPurify (SVG profile) over jsdom with a hook dropping `href`/`xlink:href` not starting with `#`; refuses when a script-capable or loading element or attribute was removed.
- [x] `api/src/web-admin/logo.ts`, `api/src/web-admin/services.ts`.

### Step 11: Business logic — Refactor
- [x] Tidy with tests green.

### Step 12: API — Red
- [x] `api/test/web-admin/routes.u19.test.ts` (failing), per route: refused roles (`401`, `403`), validation errors (`422`, unknown fields), success shape, errors from the CC table:
  - CC1 `GET /dead-letters`, CC2 `POST /dead-letters/{id}/retry`, CC3 `POST /dead-letters/{id}/discard` (R-04)
  - CC4 `proposer=me` on `GET /proposals` (US2.13)
  - CC5 `GET /directory` (US2.1, US6.3)
  - CC6 `GET /users/{id}/ownership` (US6.3)
  - CC7 `POST /settings/organisation/logo` (multipart, foreign `Origin` refused, `logoUpload` 20 an hour), and `GET /organisation/logo` with its headers (NFR5.5)
  - CC8 setup-guide fields on `GET/PUT /settings/organisation` (US6.7)
  - CC9 `hosted` and `setupOpen` on `GET /organisation/public` (US6.7, US7.2, US7.3)
  - CC10 `GET /signup`, CC11 `GET /signup/address-availability` (`signupCheckIp` 60 a minute) on the bare hosted address only; `404` self-hosted (US7.2)
  - CC12 `GET /invitations` (US6.3)
  - CC13 `proposalId` on drafts; submitting such a draft revises the proposal; `404` another's, `409` no longer revisable with the draft kept (US2.2, US2.8)
  - CC14 `storageBytes` on operator `GET /organisations` (US7.4)
- [x] `api/test/isolation/isolation.u19.test.ts` (failing): organisation A cannot read or change B's data through any new route (NFR14.1).

### Step 13: API — Green
- [x] `api/src/web-admin/routes.ts` registered in `api/src/routes/v1.ts` and the operator routes; route classes as in the infrastructure specification (`bare` with `installMode: 'hosted'` for CC10 and CC11, `operator` for CC14); `LIMITS` gains `signupCheckIp` and `logoUpload`; `api/openapi/v1.yaml` and `operator.yaml` gain every new path and field; `scripts/check-isolation.ts` lists the new routes.

### Step 14: API — Refactor
- [x] Tidy with tests green; OpenAPI breaking-change check shows additions only.

### Step 15: Frontend foundation — Red
- [x] `web/test/app/*.u19.test.tsx` (failing): path routes render their screens and old `#/items/<id>`, `#/proposals/<id>`, `#/signin` links redirect (FD screens); start-up order (not found, sign-up address, suspended, `setupOpen`, sign-in, setup guide; WF1); shell shows Settings for Admins only and collapses below 768 px (US3.10); theme follows the device and the switch stores only `ce.theme` (NFR6.3); API client maps `unauthenticated`, `organisation-suspended`, `rate-limited`; session-ended banner keeps the screen, opens sign-in in a new tab and repeats the request once (WF2, AC6.1.3, NFR10.1); axe on each.

### Step 16: Frontend foundation — Green and Refactor
- [x] `web/src/app/` router and shell, `web/src/lib/api.ts` (extends U1's client: `put`, `patch`, `delete`, `If-Match`, paging), `useResource`, `SessionEndedBanner`, `ThemeSwitch`, `OrganisationGate`; U1 pages moved to path routes and U1's web tests updated to paths. Refactor with tests green.

### Step 17: Screens — Red, Green, Refactor per area
Each area: failing tests first (behaviour, validation, error answers, narrow layout, axe on every state), then the screen, then tidy.
- [x] 17a Reviews (S4): `ReviewsPage`, `ProposalDetail`, `BlastRadiusPanel`, `RiskBadge`, `DiffView`, `DecisionForm`, override and withdraw dialogs; stored assessment with 5 s reload up to 1 minute; out-of-date version choice; already decided; ETag conflict keeps the reason. Stories US2.3, US2.4, US2.7, US2.8, US2.9, US2.10, US2.13; NFR10.2 to NFR10.4.
- [x] 17b Editor (S5): `ItemEditor` with type fields, owner picker (`/directory`), Tiptap mentions, suggested links, impact preview (3 s, changed input, `Retry-After`), draft autosave (2 s, `proposalId` in revise mode), validation with focus on the first error, leave confirmation, submit for all three modes. Stories US2.1, US2.2, US5.1, US6.1 (AC6.1.3), US6.3 (AC6.3.2); NFR4.3, NFR10.5.
- [ ] 17c Uploads: `UploadDialog` (processing, current, unreadable with reason; Readers refused). US1.4, US1.5.
- [x] 17d Settings (S9, S17): Connections (states, add with tested credentials, scopes, reconnect, sync, disable, remove, export imports), People and roles (invite, role, deactivate with ownership counts, invitations, groups), Privacy (presets preview, sensitive content, region, admin activity link), AI model (test result, write-only key), Brand (logo upload, colour with contrast refusal), Background jobs (dead letters, retry, discard with reason), Support access (read-only log). Stories US1.1 to US1.4, US1.9, US6.3 to US6.6, US7.5, US7.7; NFR5.3 (no secret rendered).
- [x] 17e Notification settings (S11): channel grid, web always on, email per kind, chat note. US2.7 notices.
- [x] 17f First-run setup (S12) and sign-in (S15): wizard steps, skip, resume from `setupStep`, finish; sign-in heading from the organisation, refusal reasons in text, "Wrong organisation?" only when hosted. US6.1, US6.2, US6.7, US7.3.
- [ ] 17g Hosted screens: sign-up (S14, availability check only when the address matches the pattern, errors under fields), suspended (S16), no-organisation page, operator console (S18: sign-in, organisations table with storage, suspend, reactivate and open-for-support dialogs with required reason, read-only support view with banner). US7.2, US7.4, US7.5.

### Step 18: Environment and build configuration
- [ ] `deploy/caddy-routes.caddy`: `(security-headers)` snippet with the CSP table from the security design; `(routes)` imports it; static `handle` becomes `try_files {path} /index.html`; hashed assets `immutable`, `index.html` `no-cache`.
- [ ] `deploy/Caddyfile.hosted`: the operator block imports `(security-headers)`, gains `handle /healthz { respond 200 }` and the same page fallback after its API handle.
- [ ] `eslint.config.js`: `no-console` for `web/src`, with one allowed logger file writing only the problem code and request id (NFR6.2).
- [ ] `e2e/w-web-change-admin.u19.test.ts` (runs against the stack): `/reviews/<id>` answers with the page, `/v1/unknown` the API's 404, `/healthz` 200 on both addresses, unknown `/operator/x` the API's 404, security headers on both addresses, email sign-in works under the CSP (cicd-pipeline.md).

### Step 19: Documentation and traceability
- [ ] `inception/contract-design/contract-summary.md`: a "C1 updated by U19's Code Generation" paragraph listing CC1 to CC14 and the logo route.
- [ ] `construction/u19-web-change-admin/accessibility-check.md`: the manual keyboard and screen-reader checklist per screen at 320, 768 and 1280 px (NFR7.3), left for the person to fill in before the checkpoint.
- [ ] `code-summary.md`, `source-manifest.json`, `traceability.json` for this stage.

## Story to step map

| Story | Steps |
|---|---|
| US1.1, US1.2, US1.3, US1.9 | 17d |
| US1.4, US1.5 | 17c, 17d |
| US2.1, US2.2, US5.1 | 6, 7, 12, 13, 17b |
| US2.3, US2.4, US2.7, US2.8, US2.9, US2.10 | 17a (US2.8 also 12 CC13) |
| US2.13 | 6, 12 (CC4), 17a |
| US3.10 | 15, 16, every 17 area (narrow layout tests) |
| US6.1, US6.2 | 15, 16, 17b, 17f |
| US6.3 | 6, 12 (CC5, CC6, CC12), 17b, 17d |
| US6.4, US6.5, US6.6 | 17d |
| US6.7 | 3, 4, 12 (CC8, CC9), 17f |
| US7.2 | 9, 12 (CC10, CC11), 17g |
| US7.3 | 12 (CC9), 17f |
| US7.4 | 12 (CC14), 17g |
| US7.5, US7.7 | 17d, 17g |
| R-04 (dead letters) | 9, 12 (CC1 to CC3), 17d |

## Testing Contract

```json
{
  "version": 1,
  "methodology": "tdd",
  "source": "team",
  "ordering": "For each testable layer, write a failing test first, then write the smallest code that makes it pass, then refactor with the tests green before moving on.",
  "scope": "mvp",
  "test_strategy": "standard",
  "project_type": "greenfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop`, `classic` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "We write tests first. For every piece of work, the failing test comes before\nthe code that makes it pass.\n\n- **Methodology**: tdd\n- **Methodology evidence**: The team chose \"tests first (TDD): write the test,\n  then the code that passes it\" in the practices interview (Q3) and confirmed\n  it in the summary.\n- **Ordering**: For each testable layer, write a failing test first, then write\n  the smallest code that makes it pass, then refactor with the tests green\n  before moving on.\n- **Coverage floor**: at least 80% line coverage.\n- **CI**: the tests run in CI on every change; a failing test blocks the merge.\n- **Languages**: the rules apply equally to TypeScript and Rust code.\n- **Not allowed**: tests that pass whatever the code does.\n- **Tooling (suggestion only, not yet chosen)**: Vitest for TypeScript and\n  `cargo test` for Rust; the final choice is made with the tech stack."
    }
  ],
  "obligations": {
    "strategy": "standard",
    "strategy_volume": [
      "Five to eight tests per component.",
      "Unit tests plus integration tests for key boundaries.",
      "Add E2E, performance, or security tests when requirements demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "tdd",
    "runner_step": "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - Red: write the failing tests and record the failing command output.",
      "Data model / database behavior - Green: implement only enough behavior to pass.",
      "Data model / database behavior - Refactor: improve the implementation while tests stay green.",
      "Repository / data access - Red: write the failing tests and record the failing command output.",
      "Repository / data access - Green: implement only enough behavior to pass.",
      "Repository / data access - Refactor: improve the implementation while tests stay green.",
      "Business logic - Red: write the failing tests and record the failing command output.",
      "Business logic - Green: implement only enough behavior to pass.",
      "Business logic - Refactor: improve the implementation while tests stay green.",
      "API / endpoint - Red: write the failing tests and record the failing command output.",
      "API / endpoint - Green: implement only enough behavior to pass.",
      "API / endpoint - Refactor: improve the implementation while tests stay green.",
      "Frontend behavior - Red: write the failing tests and record the failing command output.",
      "Frontend behavior - Green: implement only enough behavior to pass.",
      "Frontend behavior - Refactor: improve the implementation while tests stay green.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:4232200055261e476dfc540400b6618e7b87dc3265c0b469380d0545ccd3cfdb",
  "contract_sha256": "sha256:fb0bd51ccf810376990d1c04c1e9d9aaadfab99ac6a76ee650436c1e4ba5d355"
}
```
