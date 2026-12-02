# Infrastructure Design Questions — U5 impact assessment

U5 adds no container, volume, port, secret or outbound connection (`../nfr-design/logical-components.md`): it runs inside `api`, reads through U3 and calls the model only through U4. Its one table, `risk_settings`, arrives through the existing one-shot `migrate` step. CI already runs U4's stub provider, which U5's tests reuse. No question needs your decision.

## Consolidated Summary Confirmation

- No new container, volume, port, secret or outbound connection; the hosted copy's deploy is unchanged.
- One migration adds `risk_settings` with row-level security and `ce_api` grants, run by the existing `migrate` step on deploy; rollback is the previous image tag, and the new table is ignored by older code.
- CI runs U5's tests (including the hidden-instruction suite and isolation tests) in the existing test job against U4's stub provider; no real model key in CI.
- The new metrics appear on `api`'s existing metrics endpoint; no dashboard or alert change in U5.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
