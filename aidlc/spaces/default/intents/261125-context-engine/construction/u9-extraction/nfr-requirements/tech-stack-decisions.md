# Tech Stack Decisions — u9-extraction

U9 adds no new language, framework or service. It uses what the earlier units chose, following the project rule to use established libraries rather than build our own.

| Concern | Choice | Why | Alternatives rejected |
|---|---|---|---|
| Handler | TypeScript in `worker` (`worker/src/extraction/`), the existing job runner | `content.changed` is already consumed in `worker` (C3); the worker reaches knowledge only through `api` | A new extraction service: more to run for no gain (NFR4) |
| Records and internal routes | TypeScript in `api` (`api/src/extraction/`), Fastify routes on the internal address, Kysely, PostgreSQL with row-level security, one migration | Same pattern as U8's internal routes | Worker writing the database directly: breaks C1's "worker only through the API" |
| Job queue | pg-boss through the existing job interface; add a `priority` option to `enqueue` (pg-boss `send` supports it natively): everyday `content.changed` at a higher priority than backfill, and a continuation job keeps its run's priority. Priority orders the whole queue, not one organisation, so every organisation's everyday changes go before any backfill; backfills of different organisations share the queue in order. `content.changed` gains `backfill: boolean`, set by U8 when the sync trigger is `first-run` | Built-in priority, no second queue | A separate backfill queue: two handlers for one job |
| Model calls | U4's gateway through `worker/src/ai-gateway-client.ts`, tasks `extract` and `search-terms`, with `pool: 'extraction'`; output shapes as zod schemas; every prompt through `promptWithData` | One place for provider choice, limits and keys | Calling providers from U9 |
| Extraction slots | U4's `complete` gains `pool: 'extraction'`: a second counter of 2 (`createCallSlots(2)`) taken before a general slot; a full extraction pool answers `unavailable/busy` (as Ask's pool does at `complete.ts`), never `rate-limited` | Q2; keeps impact checks and Ask quick and tells "our own limit" apart from a provider 429 | Sharing all 4 general slots |
| Daily cap counter | one row per organisation per UTC day, reserved with a conditional `UPDATE … SET used = used + n WHERE used + n <= cap` | Atomic across jobs and server copies | Counting after the fact: overshoots under parallel jobs |
| Lease | columns on the ExtractionDocument table with conditional updates (`UPDATE … WHERE lockedUntil < now() OR lockedByRunId = $run`) | Works across the worker's separate HTTP calls and across server copies (NFR10.2, NFR4.5) | Row lock (cannot span calls); advisory lock (tied to one connection) |
| Fingerprint | SHA-256 from Node's built-in `crypto`; normalisation with `String.prototype.normalize('NFKC')` | Standard, no dependency | A fuzzy hash library: the model comparison already handles wording |
| Settings | the daily cap stored with U4's AI settings, edited in U19's Settings AI section | Same screen Admins already use for the model | A new settings screen |
| Tests | Vitest with testcontainers (PostgreSQL), a fake gateway for model replies; tests first | Team practice (TDD, 80% coverage) | — |
