# NFR Requirements Questions — U4 AI gateway

U4 is a library inside `api` (the worker's calls run there too, BR3.8), so this stage covers its security requirements and tech choices. Most targets are already set: the 30-second call limit (C5), no content in logs (NFR6), keys encrypted at rest (BR2.2), isolation tests (NFR14). The Functional Design settled the multi-provider library (the Vercel AI SDK) and its answers are in `../functional-design/functional-design-questions.md`. These questions cover what is still open.

## Q1. [Compliance] Where may content go when it is sent to the AI model?

The hosted service promises that all organisations' data is stored in one named hosting region (NFR15). An AI call sends item and source content to whichever provider or endpoint the organisation's Admin chose, which may process it in another region. NFR15 is about storage, but organisations may read it more broadly.

A. The organisation's choice: the settings screen states plainly that content is sent to the chosen provider and processed under that provider's terms and regions; nothing else is restricted
B. As A, and the hosted service's public data-location page says the same, so the promise is never read as covering AI processing
C. On the hosted service, allow only providers and endpoints that process data in our hosting region
X. Other (please specify)

[Answer]: A. Their choice + notice

## Q2. [Security] Should one organisation's model calls be limited so they cannot slow down everyone else?

Every model call runs in `api` (BR3.8) and can hold a connection for up to 30 seconds. On the hosted service, one organisation running heavy extraction could tie up `api` for all organisations. The connection test can also be used to make the server contact any public address.

A. Per organisation: at most 4 model calls at once (more get "unavailable", reason rate-limited, at once) and at most 10 connection tests a minute
B. Only the connection-test limit (10 a minute); no limit on model calls, since each organisation pays its own provider
C. No limits for now; add them when measured load needs them
X. Other (please specify)

[Answer]: A. Limit calls and tests

## Q3. [Developer] If the light model is unavailable, should the call try the main model instead?

Summaries and drafting use the light model when one is set (BR3.2). If that model times out or is down, the call currently returns "unavailable" and the caller degrades.

A. No fallback: return "unavailable" as now (cost and behaviour stay predictable)
B. Try the main model once, within the same 30-second limit, before returning "unavailable"
X. Other (please specify)

[Answer]: A. No fallback

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Content sent to the AI model goes to whichever provider the organisation chose; the settings screen states plainly that it is processed under that provider's terms and regions; nothing else is restricted (Q1)
- Per organisation: at most 4 model calls at once, extra calls get "unavailable, rate-limited" at once; at most 10 connection tests a minute (Q2)
- No fallback from the light model to the main model; a failure returns "unavailable" (Q3)
- Already settled and carried over: 30-second call limit, no content in logs, keys encrypted at rest, isolation tests, the Vercel AI SDK as the multi-provider library

- Looks correct
- Request changes

[Answer]: Looks correct
