# Code Summary — U7 notifications and freshness

U7 is built as planned in `code-generation-plan.md` (Steps 1 to 27, all ticked), tests first (Red, Green, Refactor) per the team's Testing Contract. It replaces the do-nothing `Notify` with a real one: a web inbox entry for every notice, an email copy through U2's `email.send` job unless the person switched it off, and the same-day rule so a retried job never notifies twice. It adds the daily freshness check (started by a 10-minute timer in `api`, run by its own job runner, bounded, safe to run twice, with at most 10 reminder emails a person a day), "still correct" confirmations, each person's stale-and-due list, and the overdue gauge and alert for a missed daily check.

## Files

### Created

| File | What it is |
|---|---|
| `db/src/migrations/0017_notifications_freshness.ts` | `notifications`, `notification_preferences`, `reminder_log`, `freshness_runs` with row-level security, keys, checks and indexes; `freshness_overdue_organisations()` for the system role only |
| `api/src/notifications/notify.ts` | `createNotify({ queue })`: the C7 `Notify` (kinds, subject and recipient checks, same-day rule, email queued in the caller's transaction) |
| `api/src/notifications/repo.ts` | Notification and preference data access (insert, inbox page, mark read, preferences) |
| `api/src/notifications/inbox.ts` | The inbox and preference services (caller's own rows; preferences for people only; a repeated kind refused) |
| `api/src/notifications/email-message.ts` | The `notification` email text for the worker's lookup (title, link, "and N more in your inbox") |
| `api/src/notifications/routes.ts` | `GET /notifications`, `POST /notifications/{id}/read`, `GET`/`PUT /notification-preferences` |
| `api/src/notifications/index.ts` | The module's only entry point |
| `api/src/freshness/daily-check.ts` | The `freshness.daily-check` handler: payload check, per-item reminders, deadline and follow-ups, run row, gauges, summary log |
| `api/src/freshness/emails.ts` | Capped reminder emails (10 a person a day, oldest due first, "more waiting" on the last) |
| `api/src/freshness/repo.ts` | Reminder log, run rows and the email-cap queries |
| `api/src/freshness/metrics.ts` | `ce_freshness_check_duration_seconds`, `ce_freshness_reminders_total{result}`, `ce_notification_emails_capped_total` |
| `api/src/freshness/start-timer.ts` | The 10-minute timer that enqueues each active organisation's run after 06:00 UTC |
| `api/src/freshness/confirm.ts` | W3 confirmations (BR3.1, then U3's `recordConfirmation`) |
| `api/src/freshness/attention.ts` | W4 stale-and-due list (BR4.1, BR4.2; at most 200 entries, `leftOut`) |
| `api/src/freshness/routes.ts` | `GET /me/items/attention`, `POST /items/{itemId}/confirmations` |
| `api/src/freshness/index.ts` | The module's only entry point |
| `db/test/notifications-schema.u7.test.ts`, `api/test/notifications/*`, `api/test/freshness/*`, `api/test/alerts.u7.test.ts`, `api/test/isolation/isolation.u7.test.ts`, `worker/test/email-notification.u7.test.ts` | U7's tests |
| `e2e/w-freshness.u7.test.ts` | End-to-end check through the containers |

### Changed

| File | Change |
|---|---|
| `db/src/migrate.ts`, `db/src/schema.ts`, `db/src/queues.ts` | Register migration 0017, the four table types, job type `freshness.daily-check` |
| `db/test/grants.u2.test.ts` | The system role's function list gains `freshness_overdue_organisations` |
| `eslint.config.js` | Module boundaries for `notifications` and `freshness`; `freshness/confirm.ts` may use `KnowledgeGraphWriter` for `recordConfirmation` only |
| `api/src/deps.ts` | `Notify.notify` returns the notification id or nothing; `noInboxYet` removed |
| `api/src/knowledge-graph/reader.ts` | C7 additive reads: `currentOwners`, `expandToPeople`, `itemsOwnedBy`, `groupsOf` |
| `api/src/u2-operations.ts` | `emailMessage` answers the `notification` kind |
| `api/src/tenancy/system-db.ts`, `api/src/tenancy/index.ts` | `freshnessOverdueOrganisations(sys)` |
| `api/src/metrics.ts`, `api/src/alerts.ts` | The overdue gauge (read at scrape, only with the system role) and the `freshness_check_overdue` alert line |
| `api/src/app.ts` | Real `Notify` in the default services; U7 routes registered |
| `api/src/main.ts` | One `Notify`; metrics with the system role; a second runner for `freshness.daily-check`; the timer started after the runners and stopped before them |
| `api/openapi/v1.yaml` | Tag `notifications`, the five public routes, `NotificationKind` |
| `worker/src/mailer/index.ts` | `EMAIL_KINDS` gains `notification` |
| `api/test/http/metrics.u3.test.ts`, `api/test/isolation/isolation.u3.test.ts` | Their own do-nothing `Notify` in place of `noInboxYet` |
| `scripts/check-isolation.ts`, `scripts/test/check-isolation.u2.test.ts` | U7's tables, routes and internal email kind; the job type list |
| `inception/contract-design/contract-summary.md` | C1, C3 and C7 (`Notify`) updates and the self-hosters' release note |

## Deviations from the plan

- **Recipient ids are text.** `notifications.recipient_id` and `notification_preferences.user_id` are `text`, not `uuid`: Better Auth user ids are text.
- **Notify returns the id.** `Notify.notify` returns the new notification id (nothing on a same-day repeat), so the daily check can tag each reminder with its run date for the email cap. Its parameters are unchanged.
- **Inbox cursor.** `GET /notifications` has its own `cursor` parameter (up to 300 characters, as `/graph`), since the keyset cursor does not fit the shared 64-character one.
- **Unknown preference fields.** Fastify's validator removes unknown fields instead of failing, so `PUT /notification-preferences` refuses them in a `preValidation` step (BR2.6 requires 422).
- **Where the overdue gauge is built.** `main.ts` builds the api metrics with the system role and passes them to `buildApp`, because the daily-check runner there needs the same registry.
- **Operation ids.** The OpenAPI ids follow the contract summary (`confirmItem`, `listMyAttentionItems`); the contract summary gains `markNotificationRead` and `getNotificationPreferences`.
- **End-to-end item.** The public API cannot make an item stale without waiting a day, and the shared stack keeps earlier runs' items, so the e2e item has a 1-day review period (due soon), and the check is that the list shows the new due date after the confirmation rather than "up to date". The api tests cover the stale state and "up to date".
- **Pinned job list.** `scripts/test/check-isolation.u2.test.ts` lists the job types; it now includes `freshness.daily-check`.

## Red runs (failing tests first)

| Step | Command | Failing output |
|---|---|---|
| 2 | `npx vitest run --coverage.enabled=false u7.test` | `No test files found, exiting with code 1` (runner ready, no U7 tests yet) |
| 3 | same | 7 failing: `relation "notifications"` / `"freshness_runs" does not exist` (42P01) |
| 6 | same | `Cannot find module '../../src/freshness/repo.ts'` and `'../../src/notifications/repo.ts'` |
| 9 | same | `TypeError: createNotify is not a function` |
| 11 | same | worker: `Error: bad-payload`; api: `notificationEmail is not a function` |
| 13 | same | `Cannot find module '../../src/freshness/daily-check.ts'` |
| 15 | same | `TypeError: startFreshnessTimer is not a function` |
| 17 | same | `TypeError: createConfirmations is not a function`; `TypeError: createAttention is not a function` (16 skipped) |
| 19 | same | 5 failing: the gauge not registered (`Cannot set properties of undefined`), `expected -1 to be greater than or equal to 2`, no error logged |
| 22 | same | 17 failing: every U7 route answered `404 not-found` (routes not registered) |

## Results

| Check | Result |
|---|---|
| `npx vitest run --coverage.enabled=false u7.test` | 15 files, **103 tests passed**, 0 failed |
| Full suite `npx vitest run` (with coverage) | 139 files, **1009 tests passed**, 0 failed; all files 93.12% lines; `api/src/freshness` 99.06% lines; `api/src/notifications` 100% lines |
| `npm run typecheck` | Passed (root, db, api, worker, web, e2e) |
| `npx eslint .` | Passed, no findings |
| `npx prettier --check` on the changed areas | Passed |
| `npm run check:isolation` | Every route, MCP tool, job type and listed table has an isolation test |

Docker was available, so every testcontainers-based test ran against PostgreSQL 16.

**Not run:** `e2e/w-freshness.u7.test.ts`. It needs the full stack built and running from the containers (the recorded Construction Verification Command); the images were not built here. No Compose, secret or workflow change was needed (cicd-pipeline.md).

## Sources

- `code-generation-plan.md` (the approved plan) and `unit-test-instructions.md`.
- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/` (security, performance, scalability, reliability, observability, logical components), `../infrastructure-design/` (infrastructure specification, monitoring design, cicd-pipeline).
- `inception/contract-design/contract-summary.md` (C1, C3, C7).
- The team's Testing Contract (TDD, 80% line coverage, CI).
