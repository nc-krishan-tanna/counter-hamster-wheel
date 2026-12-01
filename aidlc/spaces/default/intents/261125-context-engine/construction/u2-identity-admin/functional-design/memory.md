<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-30T10:59:48Z — security classifications (FR12.1) are recorded as labels only in U2; no permission hangs off them, because finer permissions than the four roles are out of scope. Items using them would come with U3.
- 2026-11-30T10:59:48Z — personal-data erasure (Q3) is read as clearing the account's personal fields while history keeps the id and shows "former member", so NFR9 (history never edited) still holds.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-30T10:59:48Z — the catalogue's OrgSettings change history is widened into AdminActivityEntry, covering every Admin action (people, groups, service accounts, workspaces, personal data), not settings alone.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-30T10:59:48Z — Q5: first visitor to a new self-hosted install becomes Admin. Chosen over a setup code for simplicity; the takeover window lasts until first-run setup is completed, so installs reachable from the internet before setup are at risk.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-30T10:59:48Z — U7 (Notify) is built after U2, so the Admin notice for support sessions (BR7.7) needs U7's inbox; NFR or code stages decide what U2 writes until then.
- 2026-11-30T10:59:48Z — U1 noted Better Auth's user table has one unique email, so one email cannot yet hold accounts in two organisations (BR1.6); the NFR and code stages choose how.
