# NFR Design Questions: U14 u14-knowledge-query

Inputs: `../nfr-requirements/` (all six documents), `../functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md`. Everything else follows patterns the earlier units already built (U2's shared rate-limit counter, U4's marked-data prompts, U17's expiry timer), so it is not asked.

## Q1. [Architect] The AI connection's "4 calls at once" cap is too small for the agreed answer rate

U4 lets each organisation run at most 4 AI model calls at the same time on each `api` copy, to cap cost (U4's NFR5.7, `CALLS_PER_ORGANISATION = 4` in `api/src/ai-gateway/limits.ts`). An answer the model writes takes about 6 to 7 seconds. At the agreed peak of 60 answers and conversation messages a minute (`../nfr-requirements/nfr-requirements-questions.md` Q2), about 7 calls run at once, so 4 slots serve only about 35 a minute and the rest would get "cannot answer right now".

A. Raise U4's cap from 4 to 8 calls at once per organisation per `api` copy, for every AI use (a one-line change in U4's module, reviewed under U4's rules)
B. Keep 4 for other AI uses and give answers their own 6 slots, so a burst of assessments or summaries cannot starve answers
C. Keep the cap at 4 and lower the Ask limit to 30 a minute per organisation to match
X. Other (please specify)

[Answer]: B
