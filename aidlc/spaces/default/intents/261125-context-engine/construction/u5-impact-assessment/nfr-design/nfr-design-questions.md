# NFR Design — U5 impact assessment — Questions

Context: the NFR requirements for U5 are set (`../nfr-requirements/`), and the stack adds nothing new (TypeScript in `api`, U3's reader, U4's gateway, U2's rate counter). The requirements review left two Major and four Minor points; each is settled in this design from what is already decided and built, so no question needs your decision. The summary below lists how.

## Consolidated Summary Confirmation

- Proposer's role (review Major 1): in U3 as built, every member sees every approved, unarchived item; the only thing a role hides is a source's raw excerpt (U3 BR8.1, NFR6). U5 sends the model and returns only item id, type, title and content, never sources or excerpts, so no item a proposer cannot see can appear. No change to U3 or contract C7 is needed; NFR5.3's "U3 must take a role" is replaced by this rule, and a test checks that no source excerpt reaches the model or an explanation.
- Bounding the work (review Major 2): a request body is at most 256 KB and each change's content at most 20,000 characters. With several changes, the changed ids are read once together, `neighbours` is called once for all of them, one search runs per change that has text, and the 20-search-result and 50-candidate caps apply to the whole assessment. The whole assessment has a 40-second deadline; past it, the unavailable result is returned.
- `actorRole` comes from the caller's credential (or, for U6's background job, the role recorded on the proposal), never from the request body.
- The threat table names the preview limit (30 a minute per organisation) as the cost bound, not U4's concurrency limit.
- Assessment output is advisory: nothing is changed or approved because of it; a person always decides (U4 NFR5.6).
- A risk-settings save and its audit entry are written in one transaction.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
