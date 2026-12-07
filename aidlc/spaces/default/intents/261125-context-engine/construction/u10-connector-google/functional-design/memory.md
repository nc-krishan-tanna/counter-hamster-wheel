<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-07T11:40:00Z — Q1 (service account) plus Q2 (folder and everything under it): all My Drive folders are read as the Admin email the service account acts for, so a folder must be visible to that account; folders in other people's Drives that are not shared with it are not offered. This keeps one change feed instead of one per person.
- 2026-12-07T11:40:00Z — Q4 (by organiser): a "meeting" scope is a person or a group; groups are expanded to their members at every check, so people who join the group are picked up without the Admin changing scopes.
- 2026-12-07T11:40:00Z — Q3 (A): PDFs and Office files are listed but fetchDocument refuses them as not-supported, so U8 skips and counts them; they are not silently hidden.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-07T11:40:00Z — Shared drives are chosen whole; folders inside a shared drive are not offered on their own (Q2 named whole shared drives only). Revisit if Admins ask for it.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-07T11:40:00Z — C4's renew gets only the subscription id and no secret, and Drive channels cannot be extended. Renew therefore opens new channels with a push token derived from the service-account key, and lets the old channels lapse on their own 24-hour expiry instead of stopping them. Cost: up to a day of duplicate push calls after renew or removal, which U8 already absorbs (a push only queues a check; unknown tokens get 202).
- 2026-12-07T11:55:00Z — Superseded the derived-token renew above after review: U8's renew gets no callbackUrl and never falls back to subscribe, so Drive push would stop at the first expiry. Chose a small additive U8 change (renew not-supported means unsubscribe and subscribe afresh) over dropping push (Q6 B); it also fixes key replacement, since the secret is now random.
- 2026-12-07T11:55:00Z — Read each folder as its owner and each shared drive as a member, not as the Admin email, so Q5's "whoever owns it" holds; costs one feed per owner, capped at 40.
- 2026-12-07T11:55:00Z — Moved-out files are no longer reported as deleted: Drive's feed does not say where a file was, so doing it would flood checks with deletes for every change elsewhere in the owner's Drive.
- 2026-12-07T11:40:00Z — Sheets are read through the Sheets API (all tabs) rather than Drive's CSV export, which only gives the first tab. Cost: one more read-only Google scope.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-07T11:40:00Z — Confirm in Code Generation against Google's current docs: Meet REST API works with domain-wide delegation; Drive changes.watch maximum expiry; the headers a Drive push carries. Not checked against live docs in this stage.
- 2026-12-07T11:40:00Z — When an Admin replaces the service-account key, the derived push token changes; U8 must run push setup again on a credential change or pushes fail verification until the next subscribe.
