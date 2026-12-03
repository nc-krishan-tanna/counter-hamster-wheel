# Code Generation Plan — U7 notifications and freshness

## Summary

- Builds: `Notify` with the web inbox, email preferences and the `notification` email kind; the daily stale check with weekly reminders and the email cap; "still correct" confirmations; each person's stale-and-due list; the missed-check gauge and alert
- Touches: `db/src/migrations/0017_notifications_freshness.ts`, `db/src/queues.ts`, `api/src/notifications/`, `api/src/freshness/`, `api/src/main.ts`, `api/src/deps.ts`, `api/src/app.ts`, `api/src/u2-operations.ts`, `api/src/tenancy/`, `api/src/metrics.ts`, `api/src/alerts.ts`, `worker/src/mailer/index.ts`, `eslint.config.js`, the OpenAPI spec, `scripts/check-isolation.ts`, `e2e/`, and contract C1, C3, C7 text
- Tests: about 85 tests in `*.u7.test.ts` files (schema, repositories, Notify, email message, daily check, start timer, confirmations, stale-and-due list, gauge and alert, routes, isolation), plus one end-to-end check

Stories: US5.2 "Get reminded about stale items" (AC5.2.1 to AC5.2.3; the chat half of AC5.2.1 is U16's), US5.3 "See what needs my attention" (AC5.3.1 to AC5.3.3), US5.4 "Confirm an item is still correct" (AC5.4.1 to AC5.4.3). Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). No frontend layer: U18 builds the screens.

## Steps

### Setup

- [x] **Step 1. Structure.** Create `api/src/notifications/` (its `index.ts` exports only `createNotify`, the `Notify` type re-exported from `deps.ts`, the inbox and preference services, `notificationEmail` and the route plugin) and `api/src/freshness/` (its `index.ts` exports only the daily-check handler, `startFreshnessTimer`, the confirmation and attention services and the route plugin). In `eslint.config.js`, add `api/src/notifications/**` and `api/src/freshness/**` to the files that get the C7 boundary rules, plus a rule that `api/src/freshness/**` imports notifications only through its index; allow `api/src/freshness/confirm.ts`, like `api/src/domain/decide.ts`, to import `KnowledgeGraphWriter`, used only for `recordConfirmation` (BR3.2: U3 put confirmation on the writer). No new dependency.
- [x] **Step 2. Test runner readiness.** Run `npx vitest run --coverage.enabled=false u7.test` and record that it runs (no U7 tests yet). Reuse `api/test/kg-fixture.ts`, `api/test/u2-fixture.ts` and `db/test/u2-data.ts`, `db/test/u3-data.ts` (unit-test-instructions.md).

### Data model and database behaviour

- [x] **Step 3. Red.** `db/test/notifications-schema.u7.test.ts`: the four tables exist with row-level security, and organisation B cannot read or write A's rows as `ce_api`; `ce_worker` has no grant; a second notification with the same recipient, kind, subject and UTC day is refused by the unique key, and one on the next day is accepted; `reminder_log` refuses a second row for the same item and date; `freshness_runs` refuses a second row for the same date and attempt; the `kind`, `subject_type` and `attempt` checks refuse unknown values; `freshness_overdue_organisations()` counts an active organisation with no complete run in 26 hours and created over 26 hours ago, not a new one, a suspended one, or any organisation within 26 hours of this migration being applied, and only the system role may call it. Record the failing output.
- [x] **Step 4. Green.** `db/src/migrations/0017_notifications_freshness.ts`, named elements (`../functional-design/entities.md`, NFR design and infrastructure specification):
  - `notifications` (Notification, BR2.1): `notification_id` (uuid primary key), `organisation_id` (references `organisations`), `recipient_id` (uuid, no foreign key: a user or a service account), `kind` (text, check in `item-stale`, `item.unowned`, `support-session-opened`; NFR design Q1), `subject_type` (text, check in `item`, `support-session`), `subject_id` (uuid), `created_at` (timestamptz, default now), `created_on` (date, default the UTC date of now; NFR design Q2), `read_at` (nullable, BR2.5), `run_date` (nullable date, BR2.2 cap), `email_queued_at` (nullable, BR2.2), `more_waiting` (nullable integer, check at least 1; BR2.4). Unique (`organisation_id`, `recipient_id`, `kind`, `subject_type`, `subject_id`, `created_on`) (Q2). Indexes: (`organisation_id`, `recipient_id`, `created_at` desc, `notification_id` desc) for the inbox page (NFR4.5); partial (`organisation_id`, `recipient_id`, `run_date`) where `kind = 'item-stale' and email_queued_at is null` for the email step (performance design).
  - `notification_preferences` (NotificationPreference, BR2.6): `organisation_id`, `user_id`, `kind` (same check), `email` (boolean, default true), `updated_at`; primary key (`organisation_id`, `user_id`, `kind`).
  - `reminder_log` (ReminderLog, BR1.1, BR1.3): `organisation_id`, `item_id`, `run_date` (date), `reviewed_at` (timestamptz), `recipient_count` (integer, at least 0), `reminded_at` (timestamptz, default now); primary key (`organisation_id`, `item_id`, `run_date`).
  - `freshness_runs` (FreshnessRun, NFR13.2): `organisation_id`, `run_date`, `attempt` (text, check in `first`, `cont-1`, `cont-2`, `cont-3`), `finished_at`, `complete` (boolean); primary key (`organisation_id`, `run_date`, `attempt`).
  - `organisation_only` row-level security on all four and `ce_api` grants (`SELECT, INSERT, UPDATE` on `notifications`, `notification_preferences` and `freshness_runs`; `SELECT, INSERT` on `reminder_log`), following `0016_risk_settings.ts` (NFR14.1).
  - `freshness_overdue_organisations()` returning one integer, `SECURITY DEFINER`, `EXECUTE` for the system role only, following `active_organisations()` in `0009_policies_grants_functions.ts`; the "26 hours after this migration" start comes from the migration's own row in the migrations table (monitoring design, no false alert on the first deploy).
  - `db/src/queues.ts`: `freshness.daily-check` added to `JOB_TYPES`, so `migrate` creates its queue and dead-letter queue (reliability design NFR10.4).
- [x] **Step 5. Refactor** with the tests green.

### Repository

- [x] **Step 6. Red.** `api/test/notifications/repo.u7.test.ts` and `api/test/freshness/repo.u7.test.ts`: inserting a notification returns its id, and a same-day repeat returns nothing; the inbox page is newest first with a cursor, default 50, at most 200, only the caller's rows; marking read sets `read_at` once and a repeat leaves it; preferences read as on when no row exists and upsert per kind; the reminder-log insert reports whether it was new; the latest reminder row for an item and review time is found; the run row upserts on (date, attempt); the not-yet-emailed reminders of a recipient and date come back oldest due first; the count of reminders already queued for a recipient and date.
- [x] **Step 7. Green.** `api/src/notifications/repo.ts`, `api/src/freshness/repo.ts` (Kysely, parameters only, inside `withOrganisation`).
- [x] **Step 8. Refactor.**

### Business logic

- [x] **Step 9. Red: Notify.** `api/test/notifications/notify.u7.test.ts` (BR2.1, BR2.2, NFR5.5, Q1, Q2): each of the three kinds is written for an active recipient and a subject of this organisation; a recipient or item or support session from organisation B, an archived item, an unknown kind and a malformed subject reference all throw and leave nothing; a same-day repeat writes nothing and queues no email; for `item.unowned` and `support-session-opened`, `email.send` with `{ kind: 'notification', subjectId }` is queued in the same transaction and `email_queued_at` set, so a rolled-back caller leaves neither; email off for that kind, an inactive person and a service account get the inbox entry only; `item-stale` queues no email at notify time. Call sites: U2's support-session opening and U3's `user.deactivated` handler, with the real Notify, write inbox entries for the Admins and Approvers, and a retried deactivation job writes no second notice the same day.
- [x] **Step 10. Green.** `api/src/notifications/notify.ts` (`createNotify({ queue })`).
- [x] **Step 11. Red: email message.** `api/test/notifications/email-message.u7.test.ts` (BR2.3, BR2.4, NFR6.2): an `item-stale` message has the item title, "needs review" and the link built like U2's emails; with `more_waiting` 2 it ends "and 2 more in your inbox"; `item.unowned` and `support-session-opened` have their own text (the session's end time, no operator detail); the lookup answers null when the notification is gone, the recipient is no longer active, or they switched email off since; the message carries nothing but `to`, `subject` and `text`. `worker/test/email-notification.u7.test.ts`: the worker's email handler accepts kind `notification`, looks it up and sends it through Mailpit, and a null lookup finishes without sending.
- [x] **Step 12. Green.** `api/src/notifications/email-message.ts`; the `notification` branch in U2's `emailMessage` (`api/src/u2-operations.ts`) calls it; `notification` added to `EMAIL_KINDS` in `worker/src/mailer/index.ts`.
- [x] **Step 13. Red: daily check.** `api/test/freshness/daily-check.u7.test.ts` (W1, BR1.1 to BR1.5, NFR4.2, NFR10.1 to NFR10.7, NFR13.1): AC5.2.1 (30-day period, reviewed 31 days ago: the owner gets an `item-stale` inbox entry and one email); AC5.2.2 (an unowned stale item reminds the Approvers and Admins plus its agent owners); AC5.2.3 (an item within its period is not reminded); a reminder repeats after 7 days and not before; a confirmation starts a new cycle; group owners are expanded to active members; two runs for the same organisation and date at once give one reminder per item; an item archived after the list was read is skipped; an item with no recipient is counted, logged and gets no log row; a failing item is logged and the others are reminded; an unreadable stale list fails the job with nothing written; a `runDate` other than today or yesterday fails without retry; with a short injected deadline, the run stops early, still queues its emails, records itself incomplete and enqueues `freshness:<runDate>:cont:1`, and a fourth truncation enqueues nothing; 12 stale items for one owner give 12 inbox entries, 10 emails and "2 more" on the 10th, and a follow-up adds no email and leaves the 2; the run row is complete when every stale item was handled; U3's stale and unowned gauges are refreshed; the metrics move; the captured log lines of the whole run hold no item title, email address or provider text.
- [x] **Step 14. Green.** `api/src/freshness/daily-check.ts` (the handler, its recipient rule and step 5's capped email queueing in `emails.ts`) and `api/src/freshness/metrics.ts` (`ce_freshness_check_duration_seconds`, `ce_freshness_reminders_total{result}`, `ce_notification_emails_capped_total`, no organisation label).
- [x] **Step 15. Red: start timer.** `api/test/freshness/start-timer.u7.test.ts` (NFR10.4, scalability design): with an injected clock, a tick before 06:00 UTC enqueues nothing; after 06:00 it enqueues one `freshness.daily-check` per active organisation with key `freshness:<runDate>` and payload `{ runDate }`; an organisation with a run row for today is skipped; a second tick, and a tick from a second timer at the same moment, return the existing job; a suspended organisation gets none; stopping the timer stops the ticks.
- [x] **Step 16. Green.** `api/src/freshness/start-timer.ts` (10-minute interval, active organisations through `tenancy.activeOrganisations`).
- [x] **Step 17. Red: confirmations and the stale-and-due list.** `api/test/freshness/confirm.u7.test.ts` (W3, BR3.1, BR3.2): AC5.4.1 (the owner confirms a stale item, which is then fresh with its review date reset); AC5.4.2 (the item history shows who confirmed and when); AC5.4.3 (a Reader is refused); a group member may confirm; a non-owner Contributor is refused; on an unowned item an Approver may and a Contributor may not; an unknown or archived item is not found before any role check. `api/test/freshness/attention.u7.test.ts` (W4, BR4.1, BR4.2, NFR4.4): AC5.3.1 (2 stale and 1 due in 7 days, earliest due first); AC5.3.2 (none: up to date); AC5.3.3 (another owner's items are not shown); items owned through a group appear once; an Approver also sees unowned items and a Contributor does not; archived items are left out; 201 due items give 200 entries and `leftOut` 1.
- [x] **Step 18. Green.** `api/src/freshness/confirm.ts` and `api/src/freshness/attention.ts`.
- [x] **Step 19. Red: overdue gauge and alert.** `api/test/freshness/overdue.u7.test.ts` (NFR13.2): the gauge reports the system function's count at scrape time and is not registered without `sys`; on a read error it logs the error code and reports no sample. `api/test/alerts.u7.test.ts`: the `freshness_check_overdue` line is `ok` at 0, `firing` above 0, and `firing` when `sys` exists but the gauge has no sample (infrastructure review).
- [x] **Step 20. Green.** `freshnessOverdueOrganisations(sys)` in Tenancy (`api/src/tenancy/system-db.ts`, exported from its index: only Tenancy uses the system pool, NFR14.2); `ce_freshness_check_overdue_organisations` gauge with `collect()` in `api/src/metrics.ts`; the new line in `api/src/alerts.ts`.
- [x] **Step 21. Refactor** the business logic with all tests green.

### API / endpoint

- [x] **Step 22. Red.** `api/test/notifications/routes.u7.test.ts` and `api/test/freshness/routes.u7.test.ts` (NFR5.1 to NFR5.4): no credential gives 401 on every route; `GET /notifications` and `POST /notifications/{id}/read` work for a person and for a service account, another person's id is 404, a bad id is 404; `GET`/`PUT /notification-preferences` and `GET /me/items/attention` refuse a service account with 403; the preferences body refuses an unknown kind, an unknown field (such as a web-inbox switch) or a repeated kind with 422; `POST /items/{itemId}/confirmations` answers 201 with the new `lastReviewedAt` and due date, 404 for unknown or archived, 403 for a Reader, a non-owner or a service account; `GET /internal/emails/notification/{id}` is refused on the public address and with a user's session. `api/test/isolation/isolation.u7.test.ts`: organisation B never lists, marks, confirms or is reminded about A's data, including through the `freshness.daily-check` job and the `notification` email kind.
- [x] **Step 23. Green.** `api/src/notifications/routes.ts` and `api/src/freshness/routes.ts`, registered from `app.ts` with U2's route classes and principal hooks; the OpenAPI spec (`api/openapi/v1.yaml`, tag `notifications`) gains the five public routes and their schemas (C1, spec first).
- [x] **Step 24. Refactor** the API with all tests green.

### Environment, build and deploy

- [x] **Step 25. Wiring.** `api/src/main.ts`: build `createNotify({ queue })` once and pass it into `ServiceDeps.notify` and the `user.deactivated` handler in place of `noInboxYet`; a second runner for `freshness.daily-check` only, so a long run never delays `user.deactivated` (scalability design); start the timer after the runners and stop it before them. `api/src/deps.ts`: remove `noInboxYet` once nothing uses it. Covered by Step 9's call-site tests and the existing start and stop tests.
- [x] **Step 26. Isolation check and end-to-end.** Add `notifications`, `notification_preferences`, `reminder_log` and `freshness_runs` to `ISOLATED_TABLES` and the five public routes and the internal email kind to the route lists in `scripts/check-isolation.ts`; add `e2e/w-freshness.u7.test.ts`: an owner sees a stale item in `GET /me/items/attention`, confirms it, and then sees "up to date"; a Reader's confirmation is refused; the inbox answers for a signed-in person. No Compose, secret or workflow change (cicd-pipeline.md).

### Documentation and traceability

- [x] **Step 27.** Write `code-summary.md`, `traceability.json` and the source manifest; update `inception/contract-design/contract-summary.md` with the additive changes: C1 the five public routes and the `notification` email kind; C3 `email.send` gains kind `notification`, and `freshness.daily-check` is consumed in `api` (already recorded); C7 `Notify.notify(trx, recipientId, kind, subjectRef)` with its three kinds, its same-day rule and "enqueues email.send (kind notification)". Release-notes line for self-hosters: the first daily check reminds about every item already stale (infrastructure Q1).

## Story to step traceability

| Acceptance criterion | Steps |
|---|---|
| AC5.2.1 Stale item reminded in the web app (chat is U16's) | 3, 4, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16 |
| AC5.2.2 Unowned stale item reminds Approvers and Admins | 13, 14 |
| AC5.2.3 Item within its period not reminded | 13, 14 |
| AC5.3.1 Two stale and one due, in date order | 17, 18, 22, 23, 26 |
| AC5.3.2 Up to date when none | 17, 18, 26 |
| AC5.3.3 Others' items not shown | 17, 18, 22 |
| AC5.4.1 Confirmed item no longer stale, date reset | 17, 18, 22, 23, 26 |
| AC5.4.2 History records who and when | 17, 18 |
| AC5.4.3 Reader cannot confirm | 17, 18, 22, 26 |

## Sources
- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`.
- `inception/contract-design/contract-summary.md` (C1, C3, C7), `inception/units-generation/unit-of-work.md` (U7), `inception/user-stories/stories.md` (US5.2 to US5.4).
- The team's Testing Contract (TDD, 80% line coverage, CI).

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
  "input_sha256": "sha256:820b96624d81e21a900353f3bb9f15e6c2c73ba640d8a719f6f2477935024770",
  "contract_sha256": "sha256:a78c365615ef2e8e756bc013980845ff0bf844f1cc63455677df97adab0de188"
}
```
