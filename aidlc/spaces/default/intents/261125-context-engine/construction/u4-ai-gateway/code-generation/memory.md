<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-01T14:20:00Z — "organisation from the request context, never an argument" (BR3.1) is met by binding: `gateway.forOrganisation(id).complete(input)`; the request or job layer binds the organisation and no input field names one.
- 2026-12-01T14:40:00Z — "provider without a key or already stored" (BR1.3): a tier keeps its stored key only while its connection, provider and endpoint are unchanged, so re-pointing a tier never sends an old key to a new place.
- 2026-12-01T15:10:00Z — `migrate` (every run) checks the stored keys only when a key is set or credentials exist, so the test template and fresh installs migrate without the variable; `migrate --check` always requires it by name.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-01T13:50:00Z — the plan names `api/src/ai-gateway/*.u4.test.ts` and `worker/src/ai-gateway-client.u4.test.ts`; the root `vitest.config.ts` (which U4 must not change) only collects `api/test/**`, `worker/test/**`, `db/test/**` and `scripts/test/**`, and coverage counts everything under `api/src/**`. The tests therefore live in `api/test/ai-gateway/` and `worker/test/` with the plan's file names.
- 2026-12-01T13:50:00Z — the sealing code is implemented once in `db/src/ai-key-seal.ts` and re-exported by `api/src/ai-gateway/seal.ts`: the `migrate` image copies only `db/src`, and `migrate --check` and `db/src/reseal-ai-keys.ts` must open and seal keys there.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-01T14:30:00Z — the address guard refuses the whole IPv4-mapped (`::ffff:0:0/96`) and IPv4-compatible (`::/96`) ranges rather than decoding the embedded address; stricter and simpler, and real AAAA records almost never use them.
- 2026-12-01T14:45:00Z — the connection-test concurrency test uses a 1-second limit (configurable) instead of 15 seconds, and asserts the 15-second default separately, to keep the suite fast.
- 2026-12-01T15:20:00Z — added `api/test/lint/ai-gateway-boundary.u4.test.ts` and `scripts/test/check-isolation.u4.test.ts`, small checks beyond the plan's list, so the new lint rule and isolation entries cannot silently drop.
- 2026-12-01T15:30:00Z — (deviation) CI runs `e2e/w-ai-settings.u4.test.ts` beside W7 in both Compose shapes (cicd-pipeline.md says the U4 end-to-end check blocks the merge); not run on this machine because the images were not built.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
