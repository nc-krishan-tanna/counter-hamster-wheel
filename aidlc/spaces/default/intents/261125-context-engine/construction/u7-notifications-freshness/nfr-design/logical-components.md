# Logical Components — U7 notifications and freshness

Two modules inside `api` (Q3), each exporting one interface from its `index` (C7). The daily check runs in `api`'s job runner (Q4). No new container.

| Component | Location | Holds | Uses |
|---|---|---|---|
| Notifications | `api/src/notifications/` | `createNotify({ queue })` returning `Notify`, built once in `main.ts` and passed both into `ServiceDeps.notify` (U2 tenancy) and into the `user.deactivated` handler (U3), replacing `noInboxYet`; inbox and preference routes, the `notification` branch of U2's `emailMessage` | U2 Access, C3 JobQueue |
| Freshness | `api/src/freshness/` | the start timer, the `freshness.daily-check` handler and its own job runner, confirmation route, stale-and-due route, the overdue gauge | Notifications index, U3 reader (`staleItems`, `currentOwners`, `expandToPeople`, `itemsOwnedBy`, `groupsOf`, `getItems`, `recordConfirmation`), U2 `approvers`, `activeOrganisations` |
| Email kind | `worker/src/mailer/index.ts` | `notification` added to `EMAIL_KINDS` | U2 worker email handler |
| Migration | `db/` (U7 migration) | four tables, RLS policies, indexes, and `freshness_overdue_organisations()` as a `SECURITY DEFINER` function with `EXECUTE` granted to the system role only, like `active_organisations()` | Tenancy's system schema |
| Queue setup | `db/src/queues.ts` | `freshness.daily-check` added to `JOB_TYPES` | U1 queue setup |

```mermaid
flowchart LR
  U2[U2 tenancy] -->|Notify| N[notifications]
  U3[U3 deactivation] -->|Notify| N
  F[freshness] -->|Notify| N
  F --> KG[U3 knowledge graph]
  N -->|email.send| Q[(job queue)]
  Q --> W[worker email handler]
  W -->|GET /internal/emails/notification| N
```
<!-- Text fallback: U2, U3 and freshness call Notify; Notify queues email.send; the worker sends it after looking the message up from notifications; freshness reads items through U3. -->

## Failure domains

- A Notify failure fails its caller's transaction (by design: no half-written notice). From U7 on this includes U2's support-session opening and U3's `user.deactivated` job, which today call a no-op: an invalid subject or recipient there now fails the opening (the Admin sees an error and can retry) or retries the job per C3. Their callers pass active recipients and their own subjects, so this should not happen; tests cover both call sites.
- A daily-check failure on one organisation affects only that organisation's job; on one item, only that item.
- An email provider outage affects only email; the inbox already holds every notice.

## Sources
- `nfr-design-questions.md` Q1 to Q4.
- `../functional-design/functional-spec.md`.
- `inception/contract-design/contract-summary.md` C3, C7.
