<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-08T09:55:27Z — Kind library, so only security-requirements, tech-stack-decisions and traceability are produced, as for U10. NFR sub-numbers continue after the highest used by earlier units (NFR5.18, NFR6.5, NFR14.4, NFR11.3, NFR12.10, NFR1.2, NFR4.12, NFR10.9, NFR13.10).

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-08T09:55:27Z — The functional design's review left two Major findings open, and its outputs are frozen after the review. Settled them here as requirements that refine the rules: NFR5.24 (U8 stores the push token hash as pending before subscribe, so Graph's handshake can be echoed; push_subscriptions already allows a null subscription id and secret) and NFR5.26 (a 403 is classified by minting a fresh token and checking its permissions, never by the 403's wording). Both are said at the Unit checkpoint.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-08T09:55:27Z — Q1 B: kept file push and accepted up to 15 minutes for Teams messages and transcripts with instant updates on (NFR1.3), as for Google transcripts.
- 2026-12-08T09:55:27Z — MSAL over a hand-written token request, following the project rule on authentication libraries, with its network client pointed at ctx.fetch and its own cache not relied on; fallback is the direct request if that cannot be done.
- 2026-12-08T09:55:27Z — Reviewer minors handled: cursor overflow now refuses instead of cutting tokens (NFR4.13); file type falls back to the extension when Graph reports a generic type (NFR12.15); raw-only extraction runs in U8's upload sandbox with raw deleted after unless policy keeps it (NFR6.8). Left as designed: one vanished scope still fails the whole check (same as Google), and all ten permissions stay required.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-08T09:55:27Z — Whether the token's roles claim can be relied on; if not, Application.Read.All joins BR1.4 and the person decides before building.
