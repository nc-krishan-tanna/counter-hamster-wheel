<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-02T16:40:00Z — Step 9's "an inactive person gets the inbox entry only" read under BR2.1 and the security design (Notify's boundary, point 3): Notify refuses an inactive recipient with not-found; a person who becomes inactive after the notice gets no email, because the send-time lookup answers null (email-message test)
- 2026-12-02T16:40:00Z — Notify returns the new notification id (none for a same-day repeat), so the daily check can mark each `item-stale` notice with its run date for the email cap; C7's signature is otherwise unchanged
- 2026-12-02T16:40:00Z — the confirmation answer takes `lastReviewedAt` from U3's `recordConfirmation` result (the value U3 stores) instead of a second `getItems` read; the due date is that time plus the item's review period
- 2026-12-02T16:40:00Z — unowned candidates for an Approver's or Admin's list come from U3 `staleItems` at now plus 7 days, then `currentOwners` and `expandToPeople` per item (BR1.4 meaning), capped at 1,000 as the performance design says
- 2026-12-02T16:40:00Z — the overdue alert line is reported only when the gauge exists (an install with the system role); U1's plain start has no line, as the gauge is not registered there

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-02T16:40:00Z — `notifications.recipient_id` and `notification_preferences.user_id` are `text`, not `uuid`: Better Auth user ids are text, and service-account ids are uuids written as text
- 2026-12-02T16:40:00Z — `GET /notifications` declares its own `cursor` parameter (at most 300 characters) instead of the shared one (64): the keyset cursor holds the Postgres timestamp text and the id, like `/graph`'s
- 2026-12-02T16:40:00Z — `PUT /notification-preferences` refuses unknown fields in a route `preValidation` step, because Fastify's validator strips them silently instead of failing; BR2.6 requires 422
- 2026-12-02T16:40:00Z — the overdue gauge is built in `main.ts` (`createApiMetrics({ sys, log })`, passed into `buildApp`), because the daily-check runner in `main.ts` needs the same registry
- 2026-12-02T16:40:00Z — `e2e/w-freshness.u7.test.ts` uses an item with a 1-day review period, which shows as due soon, and checks that the list moves to the new due date after the confirmation: the public API cannot make an item stale without waiting a day, and a shared stack keeps earlier runs' items, so "up to date" cannot be asserted there (the api tests cover both)
- 2026-12-02T16:40:00Z — `scripts/test/check-isolation.u2.test.ts` pins the job type list; it now includes `freshness.daily-check`, and the `noInboxYet` placeholder moved into the two U3 tests that still use a do-nothing Notify
- 2026-12-02T16:40:00Z — the OpenAPI operation ids follow the contract summary's names (`confirmItem`, `listMyAttentionItems`); the contract summary gains the two routes it did not list (`markNotificationRead`, `getNotificationPreferences`)

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-02T16:40:00Z — two overlapping daily runs could queue twice the email cap; a per-recipient-and-date advisory transaction lock in the email step fixes it at the cost of serialising that step per person
- 2026-12-02T16:40:00Z — "no sample" on the label-less overdue gauge clears prom-client's internal value map (marked `shortcut:` in `api/src/metrics.ts`); the library has no public way to drop a label-less sample
- 2026-12-02T16:40:00Z — the 7-day repeat test moves earlier notices' `created_on` back a week, because Notify's same-day key uses the database's real UTC day and cannot follow an injected clock
- 2026-12-02T16:40:00Z — the deadline test uses an injected clock that jumps after two reads instead of a real 50-second wait

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-02T16:40:00Z — `e2e/w-freshness.u7.test.ts` was not run here: it needs the full stack built and running from the containers (the recorded Construction Verification Command)
- 2026-12-02T16:40:00Z — retention for `notifications`, `reminder_log` and `freshness_runs` stays open, carried to Operation as NFR4.6 says; U7 sets none
