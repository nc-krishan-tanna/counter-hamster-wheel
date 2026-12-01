# Functional Design Questions — U4 AI gateway

U4 is the one way every other part of the engine reaches the AI model (contract C5 in `inception/contract-design/contract-summary.md`). The contract already settles the call shape, the 30-second timeout, the three result kinds (ok, invalid output, unavailable), that invalid output is not retried automatically, and that prompts, outputs and keys are never logged. These questions cover what the hosted multi-organisation service added since, and the gaps the contract leaves open.

## Q1. [Product] Which model does a new organisation on the hosted service use?

On a self-hosted install the Admin always brings their own model. On the hosted service, each new organisation reaches the AI model step in first-run setup (FR13.2). Whether we supply a model decides who pays for AI use and whether a new organisation works before its Admin finds an API key.

A. Each organisation brings its own: nothing AI-based works until its Admin enters a provider key or a self-run endpoint
B. We supply a default hosted model, paid for by us, that an organisation can replace with its own at any time
C. We supply a default hosted model with a monthly usage limit per organisation; past the limit AI calls return "unavailable" until the Admin adds their own key
X. Other (please specify)

[Answer]: A. Bring your own

## Q2. [Product] Which hosted providers does the first release support?

The contract names Anthropic's API as the example hosted provider, and any OpenAI-compatible endpoint for self-run models. Each extra hosted provider is another adapter to build and test.

A. Anthropic only
B. Anthropic and OpenAI
C. Anthropic, plus any provider that offers an OpenAI-compatible API (entered like a self-run endpoint, with a key)
X. Other (please specify)

[Answer]: X. Other: all + open source

## Q3. [Product] One model for every task, or a choice per task?

The engine calls the model for six kinds of work: extracting items from sources, answering questions, summarising an item's life, checking for contradictions, running simulation scenarios and drafting changes (C5 `task`). Some are light and frequent, some need the strongest model.

A. One model for everything, set once by the Admin
B. One main model, plus an optional cheaper model the Admin can pick for the light tasks (summaries and drafting)
C. The Admin picks a model for each kind of task
X. Other (please specify)

[Answer]: B. Main plus cheaper

## Q4. [Product] What do callers get when no model has been set up yet?

An Admin can skip the AI model step in first-run setup. The contract's results are ok, invalid output and unavailable (timeout, connection, rate-limited, provider error). Callers already degrade on "unavailable": impact assessment says the contradiction check is unavailable, the assistant says it cannot answer, extraction jobs wait.

A. "Unavailable" with a new reason, "not configured", so callers degrade the same way and the screens can say "Set up the AI model" to Admins
B. A separate result kind, "not configured", that each caller handles on its own
X. Other (please specify)

[Answer]: A. Unavailable: not configured

## Q5. [Security] Where are each organisation's provider keys kept?

So far the "secret store" has meant secrets set in the server's environment (the sign-in secret, the mail provider key). An Admin's provider key is entered in the web app and differs per organisation, so on the hosted service it cannot live in the environment.

A. In the database, encrypted with a key that is set in the server's environment and never stored in the database; only U4 can decrypt it, and only for the current organisation
B. In an external secret manager (for example HashiCorp Vault or the cloud provider's), one entry per organisation
C. Self-hosted only, in the environment; on the hosted service organisations cannot enter their own key (only the default from Q1)
X. Other (please specify)

[Answer]: A. Encrypted in database (on instruction: "go with the recommended options")

## Q6. [Security] Which self-run endpoint addresses are allowed?

A self-run endpoint is an address the Admin types in; the server then sends requests to it. On the hosted service, an address inside our own network (for example the database host or a cloud metadata address) would let one organisation probe our infrastructure.

A. Hosted service: only public HTTPS addresses, checked when saved and again on every call (private, local and metadata addresses refused). Self-hosted: any address, including the local network, since the Admin owns the network
B. Hosted service: no self-run endpoints at all. Self-hosted: any address
C. Any address everywhere
X. Other (please specify)

[Answer]: A. Public HTTPS on hosted (on instruction: "go with the recommended options")

## Q7. [Developer] How does the worker reach an organisation's model settings and key?

U4 runs inside both `api` and `worker`. The worker only touches the database for the job queue and reads knowledge through the REST API on the internal address (C1 worker access), so it cannot read the model settings table itself.

A. The worker asks `api` for the organisation's model settings and decrypted key on an internal-address route, with its system credential and the job's organisation, and keeps them only in memory for that call
B. The worker sends every model call through `api` (an internal-address route that runs the call), so keys never leave `api`
C. The worker reads the model settings table directly with a narrow database grant
X. Other (please specify)

[Answer]: B. Calls go through api (on instruction: "go with the recommended options")

## Q8. [Developer] How do we support "all providers plus open source" (follow-up to Q2)?

Q2's answer was "all + open source". Supporting every major hosted provider and open-source models one adapter at a time is a lot of code to build and keep current. Established libraries already put many providers behind one interface, in line with the project rule to use proven libraries rather than build our own.

A. Use a multi-provider library inside U4 (for example the Vercel AI SDK, Apache 2.0): Anthropic, OpenAI, Google, Mistral and others through one interface, plus any OpenAI-compatible endpoint for open-source models (Ollama, vLLM)
B. Run LiteLLM (MIT) as a small extra container that U4 calls; it covers 100+ providers and open-source runtimes
C. Our own adapters: Anthropic and OpenAI, plus any OpenAI-compatible endpoint for open-source models
X. Other (please specify)

[Answer]: A. Multi-provider library (on instruction: "go with the recommended options")

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Hosted service: each organisation brings its own model; nothing AI-based runs until its Admin sets one up (Q1)
- Any major hosted provider plus open-source models, through a multi-provider library (Vercel AI SDK) inside the gateway, with any OpenAI-compatible endpoint for open-source runtimes (Q2, Q8)
- One main model plus an optional cheaper model for light tasks (summaries and drafting) (Q3)
- No model set up: "unavailable" with the new reason "not configured" (Q4)
- Provider keys encrypted in the database with a key from the server's environment; write-only (Q5)
- Hosted service allows only public HTTPS endpoints, checked when saved and on every call; self-hosted allows any address (Q6)
- The worker sends model calls through an internal api route, so keys never leave api (Q7)

- Looks correct
- Request changes

[Answer]: Looks correct
