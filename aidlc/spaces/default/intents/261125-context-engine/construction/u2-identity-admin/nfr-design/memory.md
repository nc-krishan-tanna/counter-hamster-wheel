<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-30T11:30:00Z — erasure sets Better Auth's required email to a placeholder `erased-<userId>@invalid`, because the library will not accept an empty email; the placeholder holds no personal data.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-30T11:30:00Z — Q1: invitation clash says "in use" plainly; the enumeration risk is accepted and capped by 100 invitations a day.
- 2026-11-30T11:30:00Z — no circuit breaker: outbound calls are already isolated (email in the worker behind retries, sign-in providers only on their own flow).
- 2026-11-30T11:30:00Z — per-account lockout can be used to block a person's password sign-in for 15 minutes; accepted because single sign-on stays open.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-30T11:30:00Z — whether Better Auth's hooks let the invitation-to-account step run inside one transaction; the design falls back to an idempotent follow-up write if not. Confirm at code generation.
