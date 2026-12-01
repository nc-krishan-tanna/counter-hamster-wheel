# Code Generation Plan — U2 identity, admin and organisations

## Summary

- Builds: real sign-in (password, Google, Microsoft) by invitation only, roles and group roles checked on every request, service accounts, chat identity matching, organisation settings with presets and personal-data export/erasure, and the hosted service's sign-up, suspension, operators with a second factor, and the support access log.
- Touches: `db/` (migrations 0005 to 0009, roles, grants, functions), `api/src/` (new `identity/`, `tenancy/`, `settings/` modules, the request pipeline in `hooks/`, `auth.ts`, operator auth, `/v1` and C9 routes, `openapi/v1.yaml`), `worker/src/` (`email.send` handler, `Mailer`), `e2e/w8.u2.test.ts`, `deploy/` (upgrade script, Caddyfiles, README), `compose.yaml` (Mailpit for local and CI), `.env.example`, `.github/workflows/` (deploy preflight, uptime probes).
- Tests: about 120 Vitest tests written first (TDD): database, repository, business logic, API and C9 routes, worker, one isolation test per new route and job type, and the W8 end-to-end check against the containers.

Upstream for every step: `../functional-design/` (`functional-spec.md` W1 to W13, `rules.md` BR1 to BR7, `entities.md`), `../nfr-requirements/` and `../nfr-design/` (security, performance, scalability, reliability, observability, logical components), `../infrastructure-design/` (specification, monitoring, CI/CD), `inception/contract-design/contract-summary.md` (C1, C3, C7 including U2's additive `Access` operations, C9), `inception/units-generation/unit-of-work.md` (U2), `inception/requirements-analysis/requirements.md` (FR11, FR12, FR14 with FR14.2 as changed on 2026-11-30, NFR5, NFR6, NFR9, NFR14, NFR15).

Stories built here: US4.6, US5.5 (U2's part: the deactivation event), US6.1, US6.2, US6.3, US6.4, US6.5 (U2's part: the policy), US7.1 (U2's part: the shared isolation harness and every U2 route), US7.2 to US7.7. Screens for all of these are U19's; until then they are reached through the API, `curl`, and the W8 end-to-end check.

Methodology: TDD (team Testing Contract). Every layer runs Red (failing tests first, the failing output recorded in `code-summary.md`), then Green (the smallest code that passes), then Refactor with the tests green. TypeScript strict, Node.js LTS, the U1 stack. No Rust.

Mail provider: **Resend**, through its official Node SDK behind the `Mailer` interface (NFR Requirements Q2 left the provider to this plan). Local development and CI use **Mailpit** (a mail catcher with an HTTP API) through a second `Mailer` adapter, so no real email is ever sent outside the hosted copy.

Dependencies added (established libraries, per the project rule): `resend`; Better Auth's `two-factor` and `oauth-proxy` plugins (part of `better-auth`); dev: none beyond U1's. Mailpit runs as a container image (`axllent/mailpit`) in `compose.yaml` under a `dev` profile only.

## Steps

### Step 1: Project structure and production configuration (all stories; NFR5.1, NFR12.1)
- [x] New `api/src` modules, each exporting only through its `index.ts` (C7 lint rule): `identity/` (people, invitations, groups, service accounts, chat links, personal data), `tenancy/` (organisations, sign-up, first run, suspension, operators, support access, the `ce_system` connection), `settings/` (organisation settings, presets, contrast check), `access/` (the request pipeline and the `Access` interface, extending U1's files).
- [x] `eslint.config.js`: allow importing the `ce_system` pool (`api/src/tenancy/system-db.ts`) only from inside `api/src/tenancy/` (NFR14.2).
- [x] `.env.example` adds names only: `INSTALL_MODE`, `HOSTING_REGION`, `OPERATOR_BASE_ADDRESS`, `BETTER_AUTH_OPERATOR_SECRET`, `DATABASE_URL_SYSTEM`, `CE_SYSTEM_PASSWORD`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MAIL_PROVIDER` (`resend` or `mailpit`), `MAIL_PROVIDER_API_KEY`, `MAIL_FROM_ADDRESS`, `MAILPIT_URL`.
- [x] `api/src/config.ts` and `worker/src/config.ts`: required keys per install mode, refusing to start with the missing names only (never values); Google and Microsoft optional as a pair each.

### Step 2: Test runner (NFR11.1)
- [x] U2's test files are named `*.u2.test.ts`; `test/postgres.ts` also creates `ce_system` with the same SQL as `deploy/upgrade-u2.sql`.
- [x] Smoke test `db/test/runner.u2.test.ts`: as `ce_system`, `SELECT 1` works and `SELECT` on `organisations` is refused (it has no table grants).
- [x] Record the command in `unit-test-instructions.md`: `npx vitest run --coverage.enabled=false u2.test`.

### Step 3: Data model / database — Red (US6.1 to US6.5, US7.1 to US7.7; NFR9.1, NFR14.1, NFR14.2, NFR6.2)
Failing tests in `db/test/`:
- [x] `schema.u2.test.ts`: every table and column in Step 4 exists with its constraints; `user.email` must be lower case; one pending invitation per email per organisation; `(platform, external_workspace_id)` unique across organisations.
- [x] `rls.u2.test.ts`: with organisation A set, each new organisation table returns no B row and refuses an insert with B's id.
- [x] `grants.u2.test.ts`: as `ce_api`, `UPDATE` and `DELETE` on `admin_activity`, `organisation_status_changes` and `support_access_entries` are refused, and the trigger refuses them even for a role given the grant; `ce_system` can execute only the five Tenancy functions and select nothing directly; `ce_worker` cannot read any U2 table.
- [x] `system-functions.u2.test.ts`: `email_in_use_elsewhere`, `organisation_for_chat_workspace`, `workspace_linked_elsewhere`, `active_organisations`, `support_session_check` each return only a boolean or ids, never another organisation's rows.
- [x] `upgrade.u2.test.ts`: `deploy/upgrade-u2.sql` run twice on a U1-only database leaves the same result; `migrate --check` fails with the missing names when `ce_system` or a required key is missing, and changes nothing.
- [x] Run the unit command; record the failing output.

### Step 4: Data model / database — Green
Migrations in `db/src/migrations/`; every element names what asks for it:
- [x] `0005_tenancy.ts`: `organisations` gets `status` allowing `active, suspended` (entities Organisation, BR7.1), `suspended_reason` text null (entities, BR7.2), `hosting_region` text null (entities, BR6.10, NFR15.1), `setup_completed_at` timestamptz null (entities, BR6.9). New `organisation_status_changes` (`status_change_id`, `organisation_id`, `operator_id`, `from_status`, `to_status`, `reason` 1 to 500 chars, `changed_at`; entities OrganisationStatusChange, BR7.2), `support_sessions` (`support_session_id`, `organisation_id`, `operator_id`, `reason`, `opened_at`, `expires_at`; entities SupportSession, BR7.4), `support_access_entries` (`support_access_id`, `organisation_id`, `support_session_id`, `operator_id`, `subject_ref`, `reason`, `opened_at`; entities SupportAccessEntry, BR7.5); indexes `(organisation_id, opened_at desc, id)` for the log page (NFR2.3).
- [x] `0006_identity.ts`: Better Auth `user` gets `deactivated_at` and `erased_at` timestamptz null (entities User, BR3.4, BR3.7) and a check `email = lower(email)`; the U1 unique `(organisation_id, email)` is dropped because Better Auth's global unique `email` now carries one organisation per email (FR14.2 as changed, BR1.6; `(organisation_id, id)` stays). `groups` gets `role` (`Reader, Contributor, Approver, Admin`, default `Reader`; entities Group, BR2.2). `service_accounts` gets `purpose` (`agent, extraction`, default `agent`), `created_by` (references user, null for extraction), `created_at` (entities ServiceAccount, BR6.2). New `invitations` (`invitation_id`, `organisation_id`, `email` null after erasure, `role`, `status` `pending, accepted, cancelled`, `invited_by`, `created_at`, `expires_at`, `accepted_user_id`; partial unique `(organisation_id, email) where status = 'pending'`, index on `email`; entities Invitation, BR3.1). New `chat_workspace_links` (`chat_workspace_link_id`, `organisation_id`, `platform` `slack, teams`, `external_workspace_id`, `linked_by`, `linked_at`; unique `(platform, external_workspace_id)`; entities ChatWorkspaceLink, BR4.5) and `chat_identity_links` (`chat_identity_link_id`, `organisation_id`, `chat_workspace_link_id`, `external_user_id`, `email`, `refreshed_at`; unique `(chat_workspace_link_id, external_user_id)`; entities ChatIdentityLink, BR4.6).
- [x] `0007_settings.ts`: `organisation_settings` (`settings_id`, `organisation_id` unique, `privacy_preset` `none, gdpr, uk-gdpr`, `security_classifications` text[], `sensitive_content_policy` `keep-raw-admin-only, discard-raw-keep-excerpt`, `raw_content_retention_days` int null, `personal_data_requests` bool, `default_review_period_days` 1 to 3650 default 90, `logo_ref` null, `primary_colour` null, `updated_by`, `updated_at`; entities OrganisationSettings, BR5.1 to BR5.5), and `admin_activity` (`entry_id`, `organisation_id`, `actor_id`, `action` (the 13 actions in entities), `subject_ref`, `changed_fields` jsonb, `occurred_at`; index `(organisation_id, occurred_at desc, entry_id)`; entities AdminActivityEntry, BR5.6). Existing organisations get default settings rows (BR5.2).
- [x] `0008_rate_limits_and_operators.ts`: `rate_limit_counters` (`key` text (a hash, never a plain email), `window_start` timestamptz, `count` int; primary key `(key, window_start)`; NFR Design security, limits) and the operator Better Auth instance's tables `operator_user`, `operator_session`, `operator_account`, `operator_verification`, `operator_two_factor`, generated by the Better Auth CLI for the operator config and committed (entities OperatorAccount, NFR5.7).
- [x] `0009_policies_grants_functions.ts`: row-level security with U1's policy on every new organisation table (NFR14.1); grants per Step 3 and the insert-only trigger (NFR9.1); the five `SECURITY DEFINER` functions owned by `ce_migrate`, `EXECUTE` to `ce_system` only (NFR14.2).
- [x] `deploy/upgrade-u2.sql` (idempotent: creates `ce_system` if missing, password from a psql variable) and `db/init/02-ce-system.sql` including it for new self-hosted installs; `deploy/bootstrap-supabase.sql` gains the same lines; `migrate --check` mode in `db/src/migrate.ts` (infrastructure CI/CD, first deploy).
- [x] Run the unit command until Steps 3's tests pass.

### Step 5: Data model / database — Refactor
- [x] Share the row-level security policy builder between U1's and U2's migrations; tests stay green.

### Step 6: Repository / data access — Red (W1 to W13)
Failing tests in `api/test/repo/`:
- [x] `principal-repo.u2.test.ts`: one query returns a person's status, own role and group roles (NFR2.1); a half-made account (no `organisation_id`) returns nothing.
- [x] `invitations-repo.u2.test.ts`, `groups-repo.u2.test.ts`, `service-accounts-repo.u2.test.ts`, `chat-links-repo.u2.test.ts`, `settings-repo.u2.test.ts`, `admin-activity-repo.u2.test.ts` (cursor pages, newest first), `tenancy-repo.u2.test.ts` (status changes, support sessions and entries), `rate-limits-repo.u2.test.ts` (atomic upsert counts correctly under 20 concurrent calls), `system-db.u2.test.ts` (each Tenancy lookup through `ce_system`).
- [x] Run the unit command; record the failing output.

### Step 7: Repository / data access — Green
- [x] Kysely repositories for each table above, all organisation work through U1's `withOrganisation`; Tenancy's cross-organisation lookups only through `tenancy/system-db.ts`.

### Step 8: Repository / data access — Refactor
- [x] Remove duplication in cursor pagination with U1's helper; tests stay green.

### Step 9: Business logic — Red (BR1 to BR7)
Failing tests in `api/test/domain/`:
- [x] `effective-role.u2.test.ts` (BR2.2): highest of own and group roles; deactivated person refused; service account uses its own role.
- [x] `permissions.u2.test.ts` (BR2.1, BR2.3, BR2.4, BR2.6): the role table for each action; `canOwn` refuses a Reader and a Reader group; `approvers` returns effective Approvers and Admins.
- [x] `invitations.u2.test.ts` (BR3.1, BR1.3, BR1.6): invite, resend, cancel, expire at 7 days, accept creates the account with the invited role; an email in use in another organisation is refused with the plain "can't be invited" message and no organisation named (NFR Design Q1); a pending invitation elsewhere counts as in use.
- [x] `roles-and-groups.u2.test.ts` (BR3.2, BR3.3, BR2.5, BR2.7): last own-role Admin protected; group create, rename, role change, member rules, delete refused while it owns a current item (through U3's `owners` when present; until then an injected check).
- [x] `deactivation.u2.test.ts` (BR3.4, BR3.5): sessions ended, `user.deactivated` job in the same transaction, nothing saved if the job insert fails.
- [x] `personal-data.u2.test.ts` (BR3.6, BR3.7, BR5.4): export contents; erasure clears every place a name or email is held (placeholder email `erased-<userId>@invalid`), only for deactivated people, only when on.
- [x] `service-accounts.u2.test.ts` (BR4.1, BR4.2), `chat-identity.u2.test.ts` (BR4.3 to BR4.6: link, refresh after 24 hours, match at each request, workspace linked elsewhere refused).
- [x] `settings.u2.test.ts` (BR5.1 to BR5.7): presets fill their settings; defaults; contrast check at 4.5:1 for both themes; every change writes its activity entry.
- [x] `tenancy.u2.test.ts` (BR6.1 to BR6.10, BR7.1 to BR7.8): address rules and reserved list; sign-up creates all four parts or none; first-run claim gives exactly one Admin under concurrency and logs the warning while open; suspension and reactivation idempotent and recorded; support session requires a reason, lasts 1 hour, notifies Admins in the same transaction; support read logs then reads.
- [x] `limits.u2.test.ts` (NFR5.2, NFR5.5, NFR5.8): per-email lockout reached the same way for known and unknown emails; per-address and per-organisation limits; 300 ms minimum refusal time with medians within 50 ms over 50 runs.
- [x] Run the unit command; record the failing output.

### Step 10: Business logic — Green
- [x] Implement the `identity`, `tenancy` and `settings` services and the complete `Access` interface (C7 plus `organisationForChatWorkspace`, `recordChatIdentity`, `canOwn`, `activeOrganisations`).
- [x] `api/src/auth.ts`: Better Auth with Google and Microsoft providers (when configured), the OAuth proxy plugin on hosted mode, `before` hooks calling Tenancy for BR1.3 and BR1.6, the custom limiter, and the dummy-hash path for unknown emails; Better Auth's own limiter off. `api/src/tenancy/operator-auth.ts`: the second Better Auth instance with its tables, cookie `operator_session`, 8-hour sessions and the two-factor plugin.
- [x] Notifications to Admins (BR7.7): through U7's `Notify` interface; until U7 exists, a minimal `Notify` that writes nothing but is called in the transaction, marked `shortcut: no inbox until U7; U7 replaces this adapter`.

### Step 11: Business logic — Refactor
- [x] Tests stay green.

### Step 12: API / endpoint — Red (C1 identity, organisation, settings tags; C9)
Failing tests in `api/test/http/` and `api/test/isolation/`:
- [x] `pipeline.u2.test.ts`: the route-class table (every route registered under one class, start-up fails otherwise); steps 1 to 6 in order; forwarded-for trusted only from the private network; organisation-suspended answered before authentication.
- [x] `identity-routes.u2.test.ts`: `GET /v1/me` (now with effective role), `GET /v1/users`, `PATCH /v1/users/{userId}`, `POST /v1/invitations`, `POST /v1/invitations/{id}/resend`, `DELETE /v1/invitations/{id}`, `GET|POST|PATCH|DELETE /v1/groups...`, `POST /v1/service-accounts`, `DELETE /v1/service-accounts/{id}`, `POST /v1/chat-workspaces`, `POST /v1/users/{userId}/export`, `POST /v1/users/{userId}/erasure`.
- [x] `organisation-routes.u2.test.ts`: `GET /v1/organisation` (with hosting region), `GET /v1/organisation/public`, `POST /signup` (hosted only), `POST /v1/setup` (self-hosted first run), `GET /v1/organisation/support-access`, `GET /v1/organisation/admin-activity`.
- [x] `settings-routes.u2.test.ts`: `GET|PUT /v1/settings/organisation`.
- [x] `operator-routes.u2.test.ts` (C9): sign-in with password and second factor, 5 wrong codes lock 15 minutes; list organisations with counts only; suspend and reactivate; open support session; support search, item and history reads log before returning; every route `404` in self-hosted mode; an organisation cookie is refused there.
- [x] `chat-acting.u2.test.ts`: `X-Acting-Chat-Identity` accepted only with the chatbot system credential on the internal address; workspace must match `X-Organisation-Id`.
- [x] `isolation.u2.test.ts`: one test per new route acting as organisation B on A's data (NFR14.3); `scripts/check-isolation.ts` extended to read the job-type list and the route classes.
- [x] `logs.u2.test.ts` (NFR6.1): marker strings in email, name and reason never appear in logs, metrics or error bodies.
- [x] `metrics.u2.test.ts` and `alerts.u2.test.ts` (NFR13.1 to NFR13.5): each counter moves; `/alerts` reports `firing` and `ok` correctly and is not routed by Caddy.
- [x] Run the unit command; record the failing output.

### Step 13: API / endpoint — Green
- [x] Routes in `api/src/routes/v1.ts` (identity, organisation, settings), `api/src/routes/operator.ts` (C9), `api/src/routes/setup.ts` and `signup.ts`; paths added to `api/openapi/v1.yaml` first (spec first, C1), with the operator API in `api/openapi/operator.yaml`.
- [x] `api/src/alerts.ts`: the 1-minute sampler over the prom-client registry and the private `/alerts` route (monitoring design), marked `shortcut: windows live in one api's memory; move to a Prometheus scraper with a second api copy (U20)`.

### Step 14: API / endpoint — Refactor
- [x] Tests stay green.

### Step 15: Worker — Red, Green, Refactor (NFR10.2, NFR2.4)
- [x] Red: `worker/test/email.u2.test.ts`: `email.send` reads the address through the API at send time; an erased person gets nothing; provider `429`/`5xx` retried, `4xx` dead-lettered; 10-second timeout; payload ids only. Record the failing output.
- [x] Green: `worker/src/mailer/` with the `Mailer` interface, `resend.ts` and `mailpit.ts` adapters, and the `email.send` handler; queue `email.send` (and `email.send.dead`) created in `db/src/queues.ts`.
- [x] Refactor with tests green.

### Step 16: Frontend behavior — not in U2
- [x] No step: U2 builds no screens; sign-in, settings, people and operator screens are U19's (unit-of-work U19, story map). U1's basic sign-in page keeps working with password sign-in.

### Step 17: Environment and build configuration
- [x] `compose.yaml`: `INSTALL_MODE=hosted` for local development (it serves U1's two seeded organisations), Mailpit under a `dev` profile with `MAIL_PROVIDER=mailpit`; `compose.hosted.yaml` leaves Mailpit out.
- [x] `deploy/Caddyfile.hosted`: `operator.<service address>` site block and the bare-address `/api/auth/callback/*` route; `deploy/Caddyfile` (self-hosted) unchanged except the callback route on its one address.
- [x] `.github/workflows/deploy.yml`: the `migrate --check` preflight before anything changes, and the password sign-in health check with `SEED_E2E_A_OWNER_PASSWORD`. `.github/workflows/uptime.yml`: the password sign-in probe and the `/alerts` read over SSH, failing on P1 or P2.
- [x] `e2e/w8.u2.test.ts` (W8, against the containers): an Admin invites a new person, the invitation arrives in Mailpit, the person sets a password and signs in with the invited role; a role change applies on the next request; the person is deactivated and refused; an email used in acme cannot be invited in globex; a Contributor's Admin route is refused; first-run is closed. It runs with the same command as W7.

### Step 18: Documentation and traceability
- [x] `deploy/README.md`: "Upgrading to U2" (run `deploy/upgrade-u2.sql`, add the new `.env` values, then deploy), Google and Microsoft registration, Resend sending-domain DNS, the first-run warning; release notes text.
- [x] `code-summary.md`, `source-manifest.json`, `traceability.json` for this Unit.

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
