<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-30T11:20:00Z — the person first answered Q1 as "one account belongs to one organisation"; read as not yet answering the narrower same-email question, so asked Q3 as a follow-up. Q3 chose one organisation per email, with plus-addressing for third parties.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-30T11:20:00Z — Q3 changed an approved requirement and U2's approved design: FR14.2, A7 and the change log in requirements.md, AC7.3.1 in stories.md, and BR1.6, User.email, W1 and W2 in U2's functional design were updated on the person's decision.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-30T11:20:00Z — a "+tag" invited address cannot sign in with Google or Microsoft, which return the main address; accepted as the cost of keeping one unique email in Better Auth.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-30T11:20:00Z — the mail provider itself (Postmark, Resend or another) is picked at code generation; self-hosted installs need an account with it (Q2).
