# NFR Requirements Questions: U14 u14-knowledge-query

Unit: U14 knowledge query, inside `api`. Design: `../functional-design/functional-spec.md` and `rules.md`. Inception targets: NFR2 (95% of answers through MCP, Slack and Teams within 5 seconds), NFR4, NFR5, NFR6, NFR10, NFR13, NFR14 in `inception/requirements-analysis/requirements.md`. Contract C1 gives callers a 30-second time-out for model-backed routes.

Already settled, so not asked: the tech stack (TypeScript in `api`, PostgreSQL, U4's gateway, no new service), row-level security and isolation tests on every new table, route and job (NFR14), nothing from questions or answers in logs (NFR6), and the degraded "cannot answer right now" reply with search results when the model is down (NFR10).

## Q1. [Product] What does the 5-second answer target cover, now that an AI model writes each answer?

An answer is a search plus one or two AI model calls (search words, then the answer). Hosted models often take 2 to 8 seconds to write a short answer, so "every answer within 5 seconds" may not hold without cutting the answer short.

A. Keep 5 seconds at the 95th percentile for the whole answer; give the model a hard budget (about 1 second for search words, 3.5 seconds for the answer) and, past it, reply "cannot answer right now" with the search results
B. 5 seconds at the 95th percentile for search and for answers that need no model (no match); answers the model writes get 10 seconds at the 95th percentile, with the 30-second caller time-out as the hard limit
C. 5 seconds at the 95th percentile measured with the reference fast model only; slower models chosen by an organisation are their own trade-off
X. Other (please specify)

[Answer]: B

## Q2. [Operations] How many answers and conversation messages may an organisation ask for per minute?

Each answer costs the organisation model usage. Other AI routes already have per-organisation limits (30 assessments a minute, 10 scenarios a minute).

A. 60 a minute per organisation, answers and conversation messages together; beyond that "try again shortly" with Retry-After
B. 30 a minute per organisation, the same as assessments
C. 10 a minute per person and 120 a minute per organisation
X. Other (please specify)

[Answer]: A

## Q3. [Product] Follow-up to Q1: two stories promise 5 seconds for answers that the AI writes

Q1 gives AI-written answers 10 seconds at the 95th percentile. Two acceptance criteria say 5 seconds: "Sam asks in Slack, the reply quotes the rule, names its owner and links to it, within 5 seconds" (AC4.2.1, Ask in Slack) and "Claude asks through MCP about the discount limit and receives the approved rule with its owner and source within 5 seconds" (AC4.1.1).

A. Change both criteria and NFR2 to 10 seconds for AI-written answers, and record the change in the requirements change log; search stays 5 seconds
B. Keep 5 seconds by replying in two steps: within 5 seconds the best matching approved item (quote, owner, link) from search alone, then the AI-written answer follows (in the same Slack or Teams thread; for MCP, the agent's `search_knowledge` and `get_item` tools already meet 5 seconds without the model)
C. Keep 5 seconds for MCP (through `search_knowledge` and `get_item`, no model) and change only the Slack and Teams criteria to 10 seconds
X. Other (please specify)

[Answer]: B
