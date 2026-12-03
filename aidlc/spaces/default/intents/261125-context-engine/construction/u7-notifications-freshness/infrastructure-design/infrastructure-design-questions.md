# Infrastructure Design Questions — U7 notifications and freshness

U7 adds no container, volume, port or secret. It adds one migration, one job type and a few metrics (`../nfr-design/logical-components.md`), all on the existing pipeline. Two rollout choices are left.

## Q1. [Operations] What does the first daily check do after U7 is deployed?

On the first run after U7 ships, every item that is already stale is "first stale" (BR1.3), so every owner is reminded about all of them at once: on our hosted copy and on every self-hosted install that upgrades. The email cap (10 per person) limits email; the inbox gets every reminder.

A. Remind about everything on the first run: the cap protects inboxes from email floods, and owners see the full backlog in their inbox and their stale-and-due list
B. Quiet start: the migration marks every item stale at deploy time as already reminded today, so the first reminders come a week later and new stale items are reminded as normal
X. Other (please specify)

[Answer]: A. Remind everything

## Q2. [Operations] When is the missed-daily-check alert switched on?

The NFR requirements left the alert rule to Operation. U2 already runs alerts through `/alerts`, read by the uptime workflow, so the rule could be added now in a few lines.

A. Now: add "overdue organisations above zero" to U2's `/alerts` sampler, so the uptime workflow reports it like the dead-letter alert
B. Later, in Operation, with the rest of the alerting setup
X. Other (please specify)

[Answer]: A. Now

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- The first daily check after deploy reminds about every item already stale; the 10-email cap limits email and the inbox gets all reminders (Q1)
- The missed-daily-check alert ("overdue organisations above zero") is added now to U2's `/alerts` sampler and reported by the uptime workflow like the dead-letter alert (Q2)
- No new container, volume, port or secret; one additive migration, the `freshness.daily-check` job type and new metrics on the existing pipeline

- Looks correct
- Request changes

[Answer]: Looks correct
