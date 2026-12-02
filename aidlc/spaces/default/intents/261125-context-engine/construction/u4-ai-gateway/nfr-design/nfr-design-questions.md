# NFR Design Questions — U4 AI gateway

The security requirements and tech choices are settled (`../nfr-requirements/`). Two design choices are left that change what people running the engine see.

## Q1. [Operations] When must the key-encryption setting be present?

Provider keys are sealed with an encryption key from the environment (`AI_KEY_ENCRYPTION_KEYS`, NFR5.1). Every self-hoster and our own hosted copy must set it. The question is whether a missing value stops `api` from starting, or only stops an Admin saving a key.

A. Required at start in every install: `api` refuses to start without it, `.env.example` shows a one-line command to generate it, and the first-run guide never meets a missing key
B. Required only once a key is stored: `api` starts without it; saving a provider key is refused with a plain message telling the operator to set it
X. Other (please specify)

[Answer]: A. Required at start

## Q2. [Developer] Where does the gateway's code live?

The gateway runs in `api` and is called by U5, U14, U17, U19's settings routes and, through the internal route, the worker. Contract C7 says each module inside `api` exports one interface from its `index` and others import only that, with a lint rule enforcing it.

A. A module inside `api` (`api/src/ai-gateway/`), exporting the C5 interface from its `index`, like U2's and U3's modules; the worker gets a small client in `worker/src/ai-gateway-client.ts`
B. Its own workspace package (`ai-gateway/`) that `api` depends on, so it can be tested and versioned on its own
X. Other (please specify)

[Answer]: A. Module inside api

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- AI_KEY_ENCRYPTION_KEYS is required at start in every install; api refuses to start without it, and .env.example shows a one-line command to generate it (Q1)
- The gateway is a module inside api (api/src/ai-gateway/) exporting the C5 interface from its index; the worker gets a small client (Q2)

- Looks correct
- Request changes

[Answer]: Looks correct
