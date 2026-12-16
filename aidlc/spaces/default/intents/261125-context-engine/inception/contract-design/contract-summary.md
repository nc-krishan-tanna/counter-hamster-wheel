# Contract Summary: Organisational Context Engine

Inputs: `inception/units-generation/unit-of-work.md` (unit-of-work: 20 units, 4 containers), `inception/units-generation/unit-of-work-dependency.md` (unit-of-work-dependency: the DAG and its integration points), `inception/domain-design/components.md` (components: entity shapes and interaction styles), `inception/requirements-analysis/requirements.md` (requirements: FR and NFR targets), and the answers in `contract-design-questions.md` (Q1 to Q5, summary confirmed).

## How the system is cut

The units run as a modular monolith in four containers (unit-of-work, Q3 of Units Generation). That gives three kinds of boundary, and each kind gets a different contract mechanism:

| Boundary kind | Where | Mechanism (Q1, Q4) |
|---|---|---|
| Between containers and to the outside | `web`, `chatbot`, `worker` and other tools calling `api` | Public REST API `/v1`, JSON, OpenAPI (Q1, Q2) |
| Background work | `api` and `worker`, both ways | Durable job queue in the main database, behind a job interface, with a dead-letter queue (Q4) |
| Inside one container | Units sharing `api` or `worker` | Typed in-process module interfaces (TypeScript); no network hop |
| AI agents | Agents calling `api` | MCP, beside the REST API (Q2) |
| Third parties | Model providers, Slack, Teams, Google, Microsoft, email | The provider's own API, wrapped by one of our adapters |

```mermaid
graph LR
    WEB[web: U18, U19] -- "REST /v1" --> API[api: U2 U3 U5 U6 U7 U14 U15 U17]
    BOT[chatbot: U16] -- "REST /v1" --> API
    WRK[worker: U7 U8 U9 U10-U13] -- "REST /v1" --> API
    EXT[Other tools] -- "REST /v1" --> API
    AGT[AI agents] -- "MCP" --> API
    API -- "job queue" --> WRK
    WRK -- "job queue" --> WRK
    API -- "SQL" --> DB[(Main database: data and job queue)]
    WRK -- "SQL: job queue only" --> DB
    API -- "AI adapter C5" --> MODEL[AI model: hosted or self-run]
    WRK -- "AI adapter C5" --> MODEL
    WRK -- "connector C4" --> SRC[Google, Microsoft, Slack, ChatGPT]
    WRK -- "delivery" --> CHAN[Slack, Teams, email]
    SLACKIN[Slack and Teams events] -- "webhooks C6" --> BOT
    OPS[Operator console in web: U19] -- "operator API C9" --> API
```

<!-- Text fallback: The web container, the chatbot container, the worker and other tools all call the api container over the public REST API /v1. AI agents call the api over MCP. The api and the worker pass background work to each other through the job queue kept in the main database; the worker only touches the database for the job queue, and reads and writes knowledge through the REST API. Both the api and the worker reach the AI model through the AI adapter (C5). The worker reads source tools through connectors (C4) and delivers notifications to Slack, Teams and email. Slack and Teams send chat events to the chatbot through webhooks (C6). The operator console calls the api over the separate operator API (C9). -->

## Contracts

| # | Provider Unit | Consumer | Mechanism | Owner |
|---|---|---|---|---|
| C1 | `api` (U2, U3, U6, U7, U8, U14, U17; U1 first slice) | U18, U19 (`web`), U16 (`chatbot`), U9 and U7 delivery (`worker`), External: other tools | REST/HTTP JSON, OpenAPI 3.1, `/v1` | Each resource group is owned by the unit named on its tag; U1 owns the shared conventions |
| C2 | U15 (`api`) | External: AI agents (for example Claude) | MCP over Streamable HTTP | U15 |
| C3 | Job interface (U1 creates; U8, U9, U7, U6, U2 publish or consume) | `worker` and `api` job handlers | Durable job queue in the main database, AsyncAPI-described job types, dead-letter queue | U1 owns the interface; each job type is owned by its publisher |
| C4 | U8 | U10, U11, U12, U13 and any future connection | In-process library interface (connector contract) | U8 |
| C5 | U4 | U5, U9, U14, U17, U19 (settings); External: model provider behind it | In-process library interface plus HTTP to the provider | U4 |
| C6 | U16 | External: Slack and Microsoft Teams (inbound events) | Platform webhooks / events, verified by signature | U16 (adapter); the platforms own the payloads |
| C7 | U3, U5, U2 (in-process providers) | U6, U7, U14, U17 (same container) | In-process module interfaces | Provider unit of each interface |
| C8 | Every container (U1 creates; U20 hardens) | External: container host, CI deploy check, monitoring | HTTP health and metrics endpoints | U1, then U20 |
| C9 | U2 (Tenancy, in `api`) | U19 (operator console, S18) | Internal REST/HTTP JSON at the operator address, not part of `/v1` | U2 |

**Organisations in every contract (added 2026-11-26; requirements FR14, NFR14; domain design ADR-009, ADR-010; mockups Q6).** Each organisation is served at its own address, `https://{org}.<service>` on the hosted service (a self-hosted install has one address and one organisation). A session or service-account token belongs to exactly one organisation; a call whose address and credential name different organisations is refused with `404 not-found`, so it reveals nothing about the other organisation. A call for a suspended organisation is refused with `403 organisation-suspended`, before authentication, so the sign-in page can show the suspended notice. Every job carries its organisation. The organisation never appears as a path or body field a caller can set: it comes from the address and the credential.

Three kinds of caller are not tied to one organisation's address, and each has one defined way in:

| Caller | Address | Credential | How the organisation is known |
|---|---|---|---|
| A visitor signing up (hosted only) | The bare service address (no organisation part) | None | The organisation is created by `POST /signup`, which is the only operation served there besides the sign-up page |
| `worker` and `chatbot` | The `api` internal address on the private network; Caddy never routes it | One system credential per container, from the secret store | Named in the `X-Organisation-Id` header, accepted only on the internal address; the `api` checks the organisation exists and is active, then sets it on the database connection exactly as for any other request |
| Operators | The operator console's own address (C9) | Operator session | Named in the C9 path; reads write the support log first |

The cross-organisation lookups that must run before an organisation is known (chat workspace to organisation, the "already linked elsewhere" check, listing active organisations for the scheduler, the job queue's `take`) run under one privileged database role, `ce_system`, used only inside U2's Tenancy interface and U1's job runner. Every other query runs with an organisation set (decision for U1 and U2; closes domain design review R-01).

### C1 Public REST API `/v1`

One API serves our own web app, chat bot and worker, and other organisations' tools. It is public, documented and versioned (Q2). The full OpenAPI document lives in the repository as `api/openapi/v1.yaml` and is the single source of truth: server routes and the TypeScript client used by `web`, `chatbot` and `worker` are checked against it in CI. Below is the contract skeleton every unit builds on; each owning unit fills in its own paths in its design stages, inside these rules.

```yaml
openapi: 3.1.0
info:
  title: Organisational Context Engine API
  version: 1.0.0
  description: >
    Public API for knowledge items, links, proposals and decisions, search and answers,
    notifications, connections and settings. Errors use RFC 9457 problem details.
servers:
  - url: https://{host}/v1
    description: "Hosted service: host is {org}.<service address>, the organisation's own address. Self-hosted: the install's single address."
    variables:
      host: { default: localhost:8080 }
security:
  - session: []
  - serviceToken: []
tags:
  - { name: identity, description: "Owner: U2. Users, roles, service accounts, chat identities" }
  - { name: organisation, description: "Owner: U2 (Tenancy). The current organisation, hosted sign-up, support access log" }
  - { name: settings, description: "Owner: U2 (OrgSettings) and U4 (AI model)" }
  - { name: items, description: "Owner: U3. Items, versions, links, history, graph" }
  - { name: proposals, description: "Owner: U6. Drafts, proposals, decisions, gap requests" }
  - { name: assessments, description: "Owner: U5 via U6 and U14. Impact and risk" }
  - { name: query, description: "Owner: U14. Search, answers, conversations, life summaries" }
  - { name: simulation, description: "Owner: U17. Sandboxes and scenarios" }
  - { name: notifications, description: "Owner: U7. Inbox, preferences, freshness" }
  - { name: connections, description: "Owner: U8. Connections, scopes, uploads, health" }
paths:
  /me:
    get: { tags: [identity], summary: Current user or service account and role, operationId: getMe }
  /organisation:
    get: { tags: [organisation], summary: "The current organisation: name, address, status, hosting region", operationId: getOrganisation }
  /organisation/public:
    get: { tags: [organisation], summary: "Unauthenticated: the organisation's name and status for the sign-in and suspended pages (S15, S16)", operationId: getOrganisationPublic, security: [] }
  /signup:
    post:
      tags: [organisation]
      summary: "Hosted service only, served at the bare service address: create an organisation, its first Admin, its default settings and its extraction service account, all in one transaction (nothing is kept if any part fails). 404 on a self-hosted install."
      operationId: signUp
      security: []
      parameters: [ { $ref: "#/components/parameters/idempotencyKey" } ]
      requestBody:
        required: true
        content: { application/json: { schema: { type: object, required: [organisationName, address, adminName, adminEmail], properties: { organisationName: { type: string, minLength: 1, maxLength: 120 }, address: { type: string, pattern: "^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$" }, adminName: { type: string }, adminEmail: { type: string, format: email } } } } }
      responses:
        "201": { description: "Created; body has organisationId and the new organisation's URL; the Admin finishes sign-in there through the authentication library (password or Google or Microsoft), and the email is verified before first sign-in" }
        "409": { $ref: "#/components/responses/Problem" }
        "422": { $ref: "#/components/responses/Problem" }
  /organisation/support-access:
    get: { tags: [organisation], summary: "Support access log, read-only (Admin); hosted service only", operationId: listSupportAccess, parameters: [ { $ref: "#/components/parameters/cursor" }, { $ref: "#/components/parameters/limit" } ] }
  /users:
    get: { tags: [identity], summary: List users (Admin), operationId: listUsers, parameters: [ { $ref: "#/components/parameters/cursor" }, { $ref: "#/components/parameters/limit" } ] }
  /users/{userId}:
    patch: { tags: [identity], summary: Change role or deactivate (Admin), operationId: updateUser }
  /service-accounts:
    get: { tags: [identity], summary: "AI agent accounts, active first then newest, at most 200; never a key (Admin; U15)", operationId: listServiceAccounts }
    post: { tags: [identity], summary: Create a service account for an AI agent or tool (Admin), operationId: createServiceAccount }
  /settings/organisation:
    get: { tags: [settings], operationId: getOrgSettings }
    put: { tags: [settings], summary: Update settings (Admin); refuses a brand colour that fails contrast, operationId: putOrgSettings }
  /settings/ai-model:
    get: { tags: [settings], summary: "The model settings (Admin): ModelSettingsView, per tier whether a key is set, when, and whether it needs re-entry; never the key (U4)", operationId: getModelConfig }
    put: { tags: [settings], summary: Configure hosted or self-run model (Admin); keys are write-only, operationId: putModelConfig }
    delete: { tags: [settings], summary: "Remove the settings and their keys (Admin, U4)", operationId: deleteModelConfig }
  /settings/ai-model/test:
    post: { tags: [settings], summary: Test the model connection, operationId: testModel }
  /settings/risk:
    get: { tags: [settings], summary: "The organisation's risk settings, or the defaults when none are saved (Admin, U5)", operationId: getRiskSettings }
    put: { tags: [settings], summary: "Save the risk settings (Admin, U5); high count above medium count, active types only", operationId: putRiskSettings }
  /items:
    get:
      tags: [items]
      summary: List or filter approved items
      operationId: listItems
      parameters:
        - { name: type, in: query, schema: { $ref: "#/components/schemas/ItemType" } }
        - { name: ownerId, in: query, schema: { type: string } }
        - { name: team, in: query, schema: { type: string } }
        - { name: status, in: query, schema: { type: string, enum: [current, stale, archived] } }
        - { $ref: "#/components/parameters/cursor" }
        - { $ref: "#/components/parameters/limit" }
      responses:
        "200": { description: A page of items, content: { application/json: { schema: { $ref: "#/components/schemas/ItemPage" } } } }
        default: { $ref: "#/components/responses/Problem" }
  /items/{itemId}:
    get:
      tags: [items]
      operationId: getItem
      responses:
        "200": { description: The item with its current version, links, owner and freshness, headers: { ETag: { schema: { type: string } } }, content: { application/json: { schema: { $ref: "#/components/schemas/Item" } } } }
        "404": { $ref: "#/components/responses/Problem" }
  /items/{itemId}/versions:
    get: { tags: [items], summary: Full append-only history, operationId: listItemVersions }
  /items/{itemId}/links:
    get: { tags: [items], operationId: listItemLinks }
  /items/{itemId}/confirmations:
    post: { tags: [notifications], summary: Owner confirms "still correct"; resets the review date, operationId: confirmItem }
  /graph:
    get: { tags: [items], summary: Nodes and links for the map, optionally at a point in time, operationId: getGraph }
  /drafts:
    post: { tags: [proposals], operationId: createDraft }
  /proposals:
    get: { tags: [proposals], summary: Reviews inbox; filter mine, origin, status, operationId: listProposals }
    post:
      tags: [proposals]
      summary: Raise a proposal (web editor, extraction, MCP agent or tool)
      operationId: createProposal
      parameters:
        - { $ref: "#/components/parameters/idempotencyKey" }
      requestBody:
        required: true
        content: { application/json: { schema: { $ref: "#/components/schemas/NewProposal" } } }
      responses:
        "201": { description: Created; the same Idempotency-Key returns the same proposal, content: { application/json: { schema: { $ref: "#/components/schemas/Proposal" } } } }
        "403": { $ref: "#/components/responses/Problem" }
        "422": { $ref: "#/components/responses/Problem" }
  /proposals/{proposalId}:
    get: { tags: [proposals], summary: Proposal with its latest assessment and out-of-date state, operationId: getProposal }
  /proposals/{proposalId}/decisions:
    post:
      tags: [proposals]
      summary: Approve, request changes or reject; override for Admins; reason required to reject
      operationId: decideProposal
      parameters:
        - { name: If-Match, in: header, required: true, schema: { type: string }, description: ETag of the proposal as the decider saw it }
      requestBody:
        required: true
        content: { application/json: { schema: { $ref: "#/components/schemas/NewDecision" } } }
      responses:
        "201": { description: Decision recorded }
        "409": { $ref: "#/components/responses/Problem" }
        "412": { $ref: "#/components/responses/Problem" }
  /proposals/{proposalId}/withdrawal:
    post: { tags: [proposals], operationId: withdrawProposal }
  /gap-requests:
    post: { tags: [proposals], operationId: createGapRequest, parameters: [ { $ref: "#/components/parameters/idempotencyKey" } ] }
  /assessments:
    post: { tags: [assessments], summary: "Assess a draft or described change (live preview); never stored as a proposal. Contributor or higher; 30 calls a minute per organisation, then 429 rate-limited with Retry-After; 1 to 20 changes, title at most 200 and content at most 20,000 characters (422), body at most 256 KB (413 payload-too-large) (U5)", operationId: assessChange }
  /query/search:
    get: { tags: [query], summary: Role-checked search over approved knowledge, operationId: search }
  /query/answers:
    post: { tags: [query], summary: Answer from approved knowledge with citations, pending and stale labels, operationId: answer }
  /conversations:
    post: { tags: [query], operationId: createConversation }
  /conversations/{conversationId}/messages:
    post: { tags: [query], operationId: postConversationMessage }
  /items/{itemId}/life-summary:
    get: { tags: [query], operationId: getLifeSummary }
  /sandboxes:
    post: { tags: [simulation], operationId: createSandbox }
  /sandboxes/{sandboxId}/scenarios:
    post: { tags: [simulation], operationId: runScenario }
  /sandboxes/{sandboxId}/draft:
    post: { tags: [simulation], summary: Turn the sandbox into a draft, operationId: sandboxToDraft }
  /notifications:
    get: { tags: [notifications], operationId: listNotifications }
  /notifications/{notificationId}/read:
    post: { tags: [notifications], summary: Mark one of my notifications read (U7), operationId: markNotificationRead }
  /notification-preferences:
    get: { tags: [notifications], summary: My email switch per kind (U7), operationId: getNotificationPreferences }
    put: { tags: [notifications], operationId: putNotificationPreferences }
  /me/items/attention:
    get: { tags: [notifications], summary: My stale and due-soon items, operationId: listMyAttentionItems }
  /connections:
    get: { tags: [connections], summary: Status and last good sync per connection, operationId: listConnections }
    post: { tags: [connections], operationId: createConnection }
  /connections/{connectionId}:
    patch: { tags: [connections], summary: Scopes, enable or disable, operationId: updateConnection }
  /uploads:
    post: { tags: [connections], summary: Upload a document (multipart), operationId: uploadDocument, parameters: [ { $ref: "#/components/parameters/idempotencyKey" } ] }
  /source-documents/{sourceDocumentId}:
    get: { tags: [connections], summary: Excerpt follows item visibility; raw content Admin-only by default, operationId: getSourceDocument }
components:
  securitySchemes:
    session: { type: apiKey, in: cookie, name: session, description: Browser session issued by the authentication library (U2) }
    serviceToken: { type: http, scheme: bearer, description: Service-account token; the account's role limits every call }
  parameters:
    cursor: { name: cursor, in: query, schema: { type: string } }
    limit: { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 200, default: 50 } }
    idempotencyKey: { name: Idempotency-Key, in: header, required: true, schema: { type: string, maxLength: 200 }, description: Same key within 24 hours returns the first result instead of creating a duplicate }
  responses:
    Problem:
      description: RFC 9457 problem details
      content: { application/problem+json: { schema: { $ref: "#/components/schemas/Problem" } } }
  schemas:
    Problem:
      type: object
      required: [type, title, status]
      properties:
        type: { type: string, format: uri, description: "https://{host}/problems/<code>" }
        title: { type: string }
        status: { type: integer }
        detail: { type: string }
        instance: { type: string }
        code: { type: string, enum: [unauthenticated, forbidden, not-found, validation-failed, reason-required, proposal-out-of-date, already-decided, not-an-approver, conflict, rate-limited, ai-unavailable, dependency-unavailable, organisation-suspended, address-taken, address-reserved, internal, payload-too-large] }
        errors: { type: array, items: { type: object, properties: { field: { type: string }, message: { type: string } } } }
    ItemType: { type: string, enum: [rule, process, glossary-term, person, team, system, decision] }
    Item:
      type: object
      required: [itemId, type, title, status, version]
      properties:
        itemId: { type: string }
        type: { $ref: "#/components/schemas/ItemType" }
        title: { type: string }
        content: { type: string }
        why: { type: string }
        typeFields: { type: object, additionalProperties: true }
        owner: { type: [object, "null"], properties: { userId: { type: string }, displayName: { type: string } } }
        status: { type: string, enum: [current, stale, archived] }
        reviewPeriodDays: { type: integer }
        lastReviewedAt: { type: string, format: date-time }
        version: { type: object, properties: { versionId: { type: string }, versionNumber: { type: integer }, approvedBy: { type: string }, approvedAt: { type: string, format: date-time } } }
        links: { type: array, items: { $ref: "#/components/schemas/Link" } }
        sources: { type: array, items: { type: object, properties: { sourceDocumentId: { type: string }, url: { type: string }, excerpt: { type: string } } } }
        pendingProposalIds: { type: array, items: { type: string } }
    ItemPage:
      type: object
      properties:
        items: { type: array, items: { $ref: "#/components/schemas/Item" } }
        nextCursor: { type: [string, "null"] }
    Link:
      type: object
      properties:
        linkId: { type: string }
        fromItemId: { type: string }
        toItemId: { type: string }
        linkType: { type: string }
    NewProposal:
      type: object
      required: [kind, reason, changes]
      properties:
        kind: { type: string, enum: [create, change, archive, link, unlink] }
        reason: { type: string, minLength: 1 }
        changes: { type: array, items: { type: object, required: [baseVersionId], properties: { itemId: { type: string }, baseVersionId: { type: [string, "null"] }, title: { type: string }, content: { type: string }, why: { type: string }, typeFields: { type: object }, links: { type: array, items: { $ref: "#/components/schemas/Link" } } } } }
        sourceRefs: { type: array, items: { type: object, properties: { sourceDocumentId: { type: string }, excerpt: { type: string } } } }
    Proposal:
      type: object
      properties:
        proposalId: { type: string }
        kind: { type: string }
        origin: { type: string, enum: [web, extraction, agent, conversation, tool] }
        proposer: { type: object, properties: { id: { type: string }, kind: { type: string, enum: [user, service-account] } } }
        status: { type: string, enum: [open, changes-requested, approved, rejected, withdrawn, out-of-date] }
        requiredApprovers: { type: array, items: { type: string } }
        assessment: { $ref: "#/components/schemas/Assessment" }
        createdAt: { type: string, format: date-time }
    NewDecision:
      type: object
      required: [outcome]
      properties:
        outcome: { type: string, enum: [approve, request-changes, reject] }
        comment: { type: string, description: Required for reject, request-changes and override }
        override: { type: boolean, default: false }
        winningVersionId: { type: string, description: Required when the proposal is out of date }
    Assessment:
      type: object
      properties:
        status: { type: string, enum: [complete, contradiction-check-unavailable] }
        riskLevel: { type: string, enum: [low, medium, high] }
        reasons: { type: array, items: { type: string } }
        directlyAffected: { type: array, items: { type: string } }
        oneLinkFurther: { type: array, items: { type: string } }
        contradictions: { type: array, items: { type: object, properties: { itemId: { type: string }, explanation: { type: string } } } }
        assessedAt: { type: string, format: date-time, description: "When the assessment was made (U5, additive)" }
        subjectRevision: { type: integer, description: "The subject revision the caller passed, copied back (U5, additive)" }
```

**C1 updated by U5's Code Generation (2026-12-02)** from `construction/u5-impact-assessment/functional-design/functional-spec.md` ("Additive changes to contracts"): `Assessment.assessedAt` and `Assessment.subjectRevision`, `GET`/`PUT /settings/risk` (Admin) with the `RiskSettings` schema, and the role, limit and size bounds on `POST /assessments`. The problem `code` list gains `payload-too-large` (`413`, any request body over a route's limit). All additive inside `/v1`; `api/openapi/v1.yaml` is the full document.

**C1 updated by U17's Code Generation (2026-12-10)** from `construction/u17-simulation/functional-design/functional-spec.md` ("Additive changes to contracts"): the three `simulation` routes are now in `api/openapi/v1.yaml` with operation ids `createSandbox`, `runScenario` and `draftSandboxProposals` (replacing the placeholder id `sandboxToDraft`).

**C1, C7 and C3 updated by U6's Code Generation (2026-12-11)** from `construction/u6-proposal-workflow/functional-design/functional-spec.md` ("Additive changes to contracts"). C1 (all additive inside `/v1`; `api/openapi/v1.yaml` is the full document): `GET /proposals` gains `mine` and `cursor` and the statuses `changes-requested` and `withdrawn` (answers `{ proposals, nextCursor }`); `GET /proposals/{proposalId}` also returns `parties`, `approvals`, `changeRequests` and `support`; `PUT /proposals/{proposalId}` (the proposer resubmits or rebases, `If-Match`), `POST /proposals/{proposalId}/withdrawal`, `POST /proposals/{proposalId}/support`, `GET`/`PUT /settings/support` (Admin), `GET`/`POST /drafts`, `GET`/`PUT`/`DELETE /drafts/{draftId}`, `POST /drafts/{draftId}/submission`, `GET`/`POST /gap-requests` and `POST /gap-requests/{gapRequestId}/acceptance` and `/dismissal`; `NewDecision` gains the outcome `request-changes` and the fields `winningVersionId` and `override`; the proposal shows `revision`, `approvalCount`, `assessment` and `updatedAt`; the proposal ETag is `"<id>:<status>"` for a first revision with no approvals and `"<id>:<status>:<revision>:<approvals>"` after. C7 (`KnowledgeGraphWriter`, additive): `approvalPartiesFor` returns who can satisfy each owner entry, `applyApprovedChange` takes `approvals` (for the history flags) and `confirmedReplaces` (BR3.2), an item version may have no owners for a create (BR1.5), and `handleUserDeactivated` calls an injected `reroute` in its transaction (BR6.1). C3: the job type `proposal.reassess` (payload `{ proposalId, revision }`, idempotency key `<proposalId>:<revision>`, 5 minute expiry) is published in the transaction that raises or resubmits a proposal and handled inside `api`.
  - `POST /sandboxes`: body `{ changes: [1 to 20 of { action, itemId?, typeKey, title?, content?, links?, owners? }] }` (owners for a create); `201` `SandboxSession { sandboxId, actorRole, changes, assessment, createdAt, lastUsedAt, expiresAt }`. People who are Contributor or higher (`403` otherwise). Shares the 30 a minute per organisation limit of `POST /assessments`; body at most 256 KB (`413`); item, type, duplicate-item and size faults are `422` naming the field.
  - `POST /sandboxes/{sandboxId}/scenarios`: body `{ processItemId, prompt }` (prompt 1 to 2,000 characters); `200` `ScenarioRun { scenarioRunId, sandboxId, processItemId, prompt, status: complete | unavailable, walkthrough?, citations: [Citation], citationsDropped, ranAt }`; 10 a minute per organisation (`429` with `Retry-After`); `404` for another person's, another organisation's, an unknown or an expired sandbox. The model call is one attempt with the 30-second time-out of the list in "Timeouts and retries" below; when it fails the run is stored and returned with status `unavailable`.
  - `POST /sandboxes/{sandboxId}/draft`: header `Idempotency-Key`, body `{ reason }`; `201` `{ proposals: [Proposal], assessment? }`, one open proposal per changed item (key `<Idempotency-Key>:<position>`), the sandbox deleted in the same step; `assessment` is absent on a repeat. `409 proposal-out-of-date` names an item that changed since the sandbox was made; the same key with another reason is `409 conflict`.
  - New schemas `SandboxSession`, `ScenarioRun`, `Citation`; new tag `simulation`.
  - C7 (proposal path): `domain/propose.ts` now exposes `proposeInTransaction(trx, principal, input, options)`, the whole of `propose()` after the connection is opened, so conversion raises all of a sandbox's proposals in the one transaction that deletes it. `propose()` behaves as before. The options gain `createItemId` and `requestHash`.

**C1 and C2 updated by U14's Code Generation (2026-12-14)** from `construction/u14-knowledge-query/functional-design/functional-spec.md` ("Contract changes (all additive)"). C1 (all additive inside `/v1`; `api/openapi/v1.yaml` is the full document; the handler of `GET /query/search` moved from U1's routes to U14's):
  - `GET /query/search?q&type&limit`: `q` 1 to 500 characters (`422 validation-failed` for a blank or longer `q`), `limit` 1 to 50; each result is a `SearchResult` with `freshness`, `lastReviewedAt`, `pendingChange` (a label only, never the pending text) and `url` beside the existing fields; owners keep U1's `{ kind, ref_id, name }`. Readable items only; no model call; not rate-limited.
  - `POST /query/answers`: body `{ question }` (1 to 2,000; an unknown field is `422`); `200` `Answer { status: answered | no-match | unavailable, answer?, aiGenerated, citations: [Citation], citationsDropped, results: [SearchResult], gapOffer? }`. People, service accounts and matched chat identities (`403` for an unmatched one). Nothing is stored.
  - `GET`/`POST /conversations`, `GET`/`DELETE /conversations/{conversationId}`, `POST /conversations/{conversationId}/messages` (body `{ text }` or `{ action: create-draft | decline-draft, respondsTo }`; `201 { messages }`). People on the web only (`403` for service accounts and chat identities); `404` for another person's (Admins included), another organisation's, an unknown or an expired conversation; `409 conflict` for a second answer to an impact message; `409 conversation-full` at 200 messages.
  - `GET /items/{itemId}/life-summary`: `200` `LifeSummary { status: ok | unavailable, overview?, entries?, aiGenerated, generatedAt? }`; `404` for an unknown, unreadable or other organisation's item.
  - `GET`/`PUT /settings/ask` (Admin, tag `settings`): `AskSettings { conversationRetentionDays (1 to 90, default 7), updatedBy, updatedAt }`.
  - New schemas `NamedOwner`, `SearchResult`, `Answer`, `Conversation`, `ConversationMessage`, `LifeSummary`, `AskSettings`; `Citation` (shared with U17) gains the optional labels `title`, `status`, `owners`, `sources`, `freshness`, `lastReviewedAt`, `pendingChange` and `url`, and U14 always sends `usedVersion: approved`. The problem `code` list gains `conversation-full` (`409`).
  - `POST /query/answers`, `POST /conversations` and `POST /conversations/{conversationId}/messages` share 60 a minute per organisation (`429 rate-limited` with `Retry-After`); they are in the 30-second time-out list below (`/query/answers`, `/conversations/*`), and the api answers within 28 seconds.
  - C2: `search_knowledge` now runs U14's search, so each result also carries `freshness`, `pendingChange` and U14's `url`; its input is unchanged (`query` at most 200 characters) and a blank query is a `validation-failed` tool error. No new tool.

**C1 and C9 updated by U19's Code Generation (2026-12-14)** from `construction/u19-web-change-admin/functional-design/functional-spec.md` ("Contract changes", CC1 to CC14) and `../nfr-design/security-design.md`. All additive inside `/v1` and the operator API; `api/openapi/v1.yaml` and `operator.yaml` are the full documents (the OpenAPI breaking-change check shows additions only):
  - CC1 to CC3 (Admin, tag `settings`): `GET /dead-letters` (`{ deadLetters: [{ deadLetterId, type, error, attempts, failedAt }], nextCursor }`, never a job's payload; read through U1's JobQueue `deadLetters`), `POST /dead-letters/{deadLetterId}/retry` (`202 {}`) and `POST /dead-letters/{deadLetterId}/discard` (body `{ reason }`, 1 to 500 characters, else `422 reason-required`; `204`). Both write the Admin activity entries `dead-letter.retried` and `dead-letter.discarded`; an unknown or another organisation's id is `404`; `503 dependency-unavailable` when the queue is not reachable.
  - CC4: `GET /proposals` gains `proposer=me` (the caller's own proposals).
  - CC5: `GET /directory?q=` (Contributor or higher): people and groups whose name starts with `q`, at most 20, `{ entries: [{ kind: person | group, id, name, canOwn }] }`; `canOwn` is false for a Reader or a group of Readers.
  - CC6: `GET /users/{userId}/ownership` (Admin): `{ itemCount, items: [{ itemId, title }] (first 20), waitingProposalCount }`.
  - CC7: `POST /settings/organisation/logo` (Admin, multipart, one part `file`; PNG, WebP or SVG judged from the bytes, an SVG cleaned and refused when it holds script, handlers, external references or entities; over 512 KB `413`; 20 an hour per organisation; `201 { logoRef }`) and `GET /organisation/logo` (signed-in members; the stored type, `nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, `Cache-Control: private, max-age=300`). `PUT /settings/organisation` accepts `logoRef` only for this organisation's upload (`422` otherwise); saving it removes the other uploads.
  - CC8: `GET`/`PUT /settings/organisation` gain the setup guide's `setupStep` (1 to 4) and `setupCompletedAt` (Admins only); `PUT` takes `setupStep` and `setupCompleted: true`.
  - CC9: `GET /organisation/public` gains `hosted` and `setupOpen`.
  - CC10 and CC11 (route class `bare`, hosted install only, `404` self-hosted): `GET /signup` (`200 { serviceAddress }` where sign-up is offered) and `GET /signup/address-availability?address=` (`{ available, suggestion? }`, U2's address rules, never names the holder; 60 a minute per client address).
  - CC12: `GET /invitations` (Admin): pending invitations, newest first, `{ invitations: [{ invitationId, email, role, sentAt, expiresAt }], nextCursor }`.
  - CC13: `DraftInput` gains `proposalId`; `POST /drafts/{draftId}/submission` of such a draft revises that proposal (`200` with the revised proposal and its ETag); `404` when it is not the caller's, `409 conflict` when it can no longer be revised, and the draft stays.
  - CC14 (C9): operator `GET /organisations` gains `storageBytes`, the bytes of the organisation's stored files (uploads, export files and logos), computed on request.

**C1 updated by U7's Code Generation (2026-12-02)** from `construction/u7-notifications-freshness/functional-design/functional-spec.md` ("Contract changes"): the tag `notifications` serves five public routes: `GET /notifications` (`{ notifications, nextCursor }`, person or service account), `POST /notifications/{notificationId}/read` (`204`), `GET`/`PUT /notification-preferences` (`{ preferences: [{ kind, email }] }`, people only; an unknown kind or field, or a kind sent twice, is `422 validation-failed`), `GET /me/items/attention` (`{ entries: [{ itemId, title, dueAt, state }], upToDate, leftOut }`, people only, at most 200 entries) and `POST /items/{itemId}/confirmations` (`201 { itemId, lastReviewedAt, dueAt }`; `404` for an unknown or archived item before `403` for a Reader, a non-owner or a service account). On the internal address only, U2's `GET /internal/emails/{kind}/{subjectId}` gains the kind `notification`. All additive inside `/v1`.

**C1 updated by U8's Code Generation (2026-12-04)** from `construction/u8-ingestion-framework/functional-design/functional-spec.md` ("Contract changes (additive)") and `../nfr-design/security-design.md`: the tag `connections` (owner U8) serves, for Admins only: `GET /connector-kinds` (available kinds that are not built in), `GET /connections` (`{ connections, banner }`; each with health, `lastSyncAt`, `lastError`, `failingOverAnHour`, `credentialFieldsSet` and never a credential value), `POST /connections` (`201 { connection, scopeOptions }`; the credentials are tested first, a refused test is `422 validation-failed` naming the C4 code, an account already connected to another organisation is `409 connection-conflict`), `PATCH /connections/{connectionId}` (name, scopes from `scope-options` only, new credentials retested, enable or disable; the built-in upload connection allows a rename only, else `409`), `DELETE /connections/{connectionId}` (`204`, BR2.7), `GET /connections/{connectionId}/scope-options` and `POST /connections/{connectionId}/sync` (`202`; `409` unless active). For Contributors and above: `POST /uploads` (multipart, `Idempotency-Key`, `202 { sourceDocumentId, status }`; `413` over 25 MB, `422` for an empty or unsupported file, `503` when the object store is down) and `GET /uploads/{sourceDocumentId}` (the uploader or an Admin). For signed-in people: `GET /source-documents/{sourceDocumentId}` (metadata; full text for Admins) and `GET /source-documents/{sourceDocumentId}/raw` (Admins only: `{ url, expiresAt }`, a 5-minute presigned link, logged). Public, no session, on the service address: `POST /connector-push/{pushToken}` (body up to 1 MB; `202 {}` for unknown, inactive and accepted pushes alike, `401` for a bad signature, `429` over 600 a minute per address or 60 per token, or the connector's challenge answer). The problem `code` list gains `connection-conflict` (`409`). On the internal address only, worker credential and `X-Organisation-Id`: `POST /internal/ingestion/connections/{connectionId}/sync-runs`, `POST /internal/ingestion/sync-runs/{syncRunId}/page-check`, `.../page-commit` and `.../finish`; `POST /internal/ingestion/connections/{connectionId}/push-setup`, `PUT .../push`, `POST` and `DELETE .../listener`, `POST .../sync-requests`; `GET /internal/ingestion/uploads/{sourceDocumentId}` and `POST .../result`; and, for U9's extraction hand-off, `GET /internal/ingestion/source-documents/{sourceDocumentId}/versions/{contentHash}` and `POST .../release`. Unknown body fields are `422` on every U8 route. All additive inside `/v1`; `api/openapi/v1.yaml` is the full document.

**C1 updated by U9's Code Generation (2026-12-15)** from `construction/u9-extraction/functional-design/functional-spec.md` ("Contract changes") and `../nfr-design/security-design.md`. All additive inside `/v1`; `api/openapi/v1.yaml` is the full document (the OpenAPI breaking-change check reports no errors). Proposals (U6's tag): each `changes.sources` entry gains `excerpt` (string, at most 1,000 characters, optional); `POST /proposals` accepts `unsure` (boolean) and `reRaisedFrom` (a proposal id) only from the organisation's extraction service account (`403 forbidden` for anyone else; `409 extraction-conflict` when `reRaisedFrom` is not a rejected extracted proposal); proposal reads gain `unsure`, `reRaisedFrom` and, on `GET /proposals/{proposalId}`, `sightings: { count, sources? }` with `sources` (`title`, `url`, `excerpt`, `seenAt`) only for Admins, the proposal's user or group parties and, when the Approver and Admin pool reviews, Approvers. Items (U3's tag): `GET /items/{itemId}` gains `placesSeen` (everyone who can read the item) and `sightings` (Admins and the item's owners only). Search (U14's tag): each `SearchResult` gains `placesSeen`, and seen items rank a little higher (rank times `LEAST(1.3, 1 + 0.1 ln(1 + placesSeen))`); `Citation` is unchanged. Settings (tag `settings`, owner U9, Admin only): `GET /settings/ai/extraction-status` (`{ waiting: [{ reason, count }], oldestWaitingSince, waitingOverDay, backfillLeft, passagesToday, dailyPassageCap }`), `GET /settings/ai/extraction` and `PUT /settings/ai/extraction` (`{ dailyPassageCap }`, whole number 0 to 100,000, default 2,000; `422` outside). Notification kinds gain `extraction-waiting`. The problem `code` list gains `extraction-conflict` (`409`) and `lease-lost` (`409`). On the internal address only, worker credential and `X-Organisation-Id` (internal tag `extraction`, owner U9, not in the public file, each with an isolation test): `POST /internal/extraction/runs`, `POST /internal/extraction/runs/{runId}/claim`, `.../renew`, `.../reservations`, `.../pause`, `.../batches` and `.../finish`; `GET /internal/extraction/source-documents/{sourceDocumentId}/read-passages`; `POST /internal/extraction/sightings`; `GET /internal/extraction/proposals/nearby?targetItemId=<id>|new&fingerprint=<sha256>` (fingerprint optional). Bodies are strict (`422` for unknown fields); another organisation's run or document is `404`; a wrong state is `409 extraction-conflict` and a lapsed lease `409 lease-lost` (BR6.7).

**C1 and C2 updated by U15's Code Generation (2026-12-16)** from `construction/u15-mcp-server/functional-design/functional-spec.md` ("Contract changes (additive)") and `../nfr-design/security-design.md`. C1 (additive inside `/v1`; `api/openapi/v1.yaml` is the full document): `GET /service-accounts` (Admin, tag `identity`; `403 forbidden` for every other role and for service accounts) answers `{ serviceAccounts: [{ serviceAccountId, name, role: Reader | Contributor, status: active | deactivated, createdAt, createdBy }] }`, agent-purpose accounts only (never the extraction account), active first then newest first, at most 200, never a key. C2 (see the section below): `tools/list` depends on the agent's role (`propose_change` for Contributors only; a Reader's call to it gets the library's unknown-tool `isError` result and nothing is stored); `ask` is built, input `question` 1 to 2,000 characters, output `{ status: answered | no-match | unavailable, answer?, citations: [{ itemId, title, owners, sources, freshness, pendingChange, url }], results? }` (no gap offer), sharing the organisation's 60 answers a minute; tool errors may carry `retryAfter` (seconds) beside `rate-limited`; each agent may make 300 read-tool calls a minute; the tools other than `ask` stop after a 10-second database deadline with `dependency-unavailable`; refusals of the credential or the organisation are HTTP problems before any MCP message is read, not `isError`.

**C1 rules every unit follows:**
- **Versioning (Q3).** Major version in the path. Inside `/v1` only additive changes: new paths, new optional fields, new enum values. Consumers ignore unknown fields and treat unknown enum values as "other". A breaking change needs `/v2`, and `/v1` is kept for at least one release after `/v2` ships, with a `Deprecation` header and a `Sunset` date.
- **Errors (Q5).** Every non-2xx response is `application/problem+json` with a stable `code` from the list above. Item or source content never appears in `detail` (NFR6).
- **Timeouts and retries (Q5).** Callers time out API calls at 10 seconds, and calls that wait on the AI model (`/query/answers`, `/conversations/*`, `/assessments`, `/sandboxes/*/scenarios`) at 30 seconds. Up to 3 retries with exponential backoff and jitter (0.5 s, 1 s, 2 s), only for `GET`, `PUT`, `DELETE` and for `POST` calls that carry an `Idempotency-Key`, and only on network errors, `429`, `502`, `503` and `504`. `429` and `503` carry `Retry-After`, which callers respect.
- **Idempotency (Q5).** `POST /proposals`, `POST /gap-requests` and `POST /uploads` require `Idempotency-Key`. Extraction uses the source document id plus content hash as the key, which backs FR6.3 (no duplicate proposal).
- **One decision only (FR3.5, U6).** A decision sends `If-Match` with the proposal's ETag. A second decision by the same owner returns `409 already-decided`; a stale ETag returns `412`; a proposal whose base changed returns `409 proposal-out-of-date` until the decider names `winningVersionId`.
- **Authentication and roles (FR11, NFR5).** Browsers use the session cookie issued by U2's authentication library. `chatbot`, `worker`, MCP agents and other tools use service-account bearer tokens. The server checks the role on every request. The `chatbot` acts for the matched person by sending `X-Acting-Chat-Identity: <platform>:<workspaceId>:<externalUserId>`; `api` accepts that header only from the chatbot's system credential on the internal address, finds the organisation from the workspace link (ADR-010), checks it matches `X-Organisation-Id`, resolves the user through that organisation's chat identity links, and applies that user's role. An unmatched identity gets `403 forbidden`.
- **Organisations.** The organisation comes from the address and the credential (or, for `worker` and `chatbot` on the internal address, `X-Organisation-Id`), never from a parameter. A mismatch returns `404 not-found`; a suspended organisation returns `403 organisation-suspended`. Every C1 route, every C2 tool, every C3 job type, every search and every export has an isolation test that acts as organisation B on organisation A's data and expects nothing back and nothing changed (NFR14); a new route, tool or job type without one fails CI. Idempotency keys, ETags and cursors are scoped to the organisation: the same key in two organisations never collides. `/signup` (409 `address-taken`, 422 `address-reserved` or `validation-failed`) and `/organisation/support-access` exist only on the hosted service.
- **Worker access.** The worker reads and writes knowledge only through this API, on the internal address with its system credential and `X-Organisation-Id` set to the job's organisation. It acts as that organisation's extraction service account (Contributor role, created with the organisation at sign-up or first run), so extracted proposals go through the same checks as every other proposal. It touches the database directly only for the job queue (C3).
- **Pagination.** Cursor-based (`cursor`, `limit`, `nextCursor`).

### C2 MCP server

AI agents use MCP, served by U15 inside `api` at `/mcp` on the organisation's own address (Streamable HTTP). Each agent authenticates with the bearer key of an agent-purpose service account that belongs to one organisation; the account's role decides the tools it is offered, and Readers cannot propose (FR7.4, FR11.5). Refusals of the credential or the organisation are HTTP problems raised before any MCP message is read (U15 corrects the earlier `isError` wording): no, an unknown or a revoked key, or a person's session, `401 unauthenticated`; the extraction account or a system token `403 forbidden`; a key used at another organisation's address `404 not-found`; a suspended organisation `403 organisation-suspended`; a body over 1 MB `413 payload-too-large`. MCP tools are thin wrappers over C1 operations, so the rules above (errors, idempotency, role checks) apply unchanged.

```yaml
mcp:
  server: { name: context-engine, version: 1.0.0, transport: streamable-http, path: /mcp }
  auth: { scheme: bearer, principal: service-account }
  tools:
    - name: search_knowledge
      maps_to: GET /v1/query/search
      input: { query: string, type: ItemType?, limit: integer? }
      output: "results[]: itemId, title, type, status (approved | pending | stale), owner, lastReviewedAt, url"
    - name: get_item
      maps_to: GET /v1/items/{itemId}
      input: { itemId: string }
      output: "item with links, owner, freshness, sources; pendingProposalIds listed separately from approved content"
    - name: get_item_links
      maps_to: GET /v1/items/{itemId}/links
      input: { itemId: string }
    - name: ask
      maps_to: POST /v1/query/answers
      input: { question: "string, 1 to 2,000 characters" }
      output: "status (answered | no-match | unavailable), answer?, citations[]: itemId, title, owners, sources, freshness, pendingChange, url; results[] (search results) when not answered; no gap offer (FR7.2, U15)"
      limit: "shares the organisation's 60 answers a minute with people (U14 LIMITS.askAnswer)"
    - name: propose_change
      maps_to: POST /v1/proposals
      input: { kind: string, reason: string, changes: array, idempotencyKey: string }
      output: "proposalId and status open; origin recorded as agent (FR7.3)"
      requires_role: "Contributor (U15: not offered to Readers; a call gets the unknown-tool isError result)"
  tools_by_role: { Reader: [search_knowledge, get_item, get_item_links, ask], Contributor: [search_knowledge, get_item, get_item_links, ask, propose_change] }
  limits: "300 read-tool calls a minute per agent; tools other than ask stop at a 10-second database deadline (dependency-unavailable) (U15)"
  errors: "tool errors return isError true with the C1 problem code and title, and retryAfter (seconds) with rate-limited (U15); credential and organisation refusals are HTTP problems, not isError"
  versioning: "tool names and inputs follow the C1 additive-only rule; a breaking change adds a new tool name"
```

### C3 Background work: job queue in the main database

Background work goes through one job interface (Q4). The first implementation stores jobs in the main database, using an established Postgres job-queue library (for example pg-boss or graphile-worker, chosen in the tech-stack decision), per the project rule to use proven libraries. A job is written in the same transaction as the change that caused it, so a crash never leaves a change without its job, or a job without its change (NFR10). A broker can replace the implementation later by writing a new adapter for the same interface.

**Job interface (owned by U1, used by every publisher and handler):**

```yaml
shared-schema:
  name: JobQueue
  owner: u1-walking-skeleton
  operations:
    enqueue: { input: "type, payload, idempotencyKey?, runAfter?, transaction?", output: jobId, note: "inside the caller's database transaction when given; the job's organisation is the one set on the connection, and enqueue fails when none is set" }
    take: { input: "types[], batchSize", output: "jobs[]", note: "lease-based; safe with several worker copies" }
    complete: { input: jobId }
    fail: { input: "jobId, error, retryable (boolean)", note: "retryable failures back off; non-retryable failures count as an attempt" }
    defer: { input: "jobId, until, reason", note: "for outages: re-schedules without using up an attempt" }
    deadLetters: { input: "type?, cursor", output: "DeadLetter[]", note: "only the current organisation's dead letters" }
    retryDeadLetter: { input: deadLetterId, note: "current organisation only" }
    discardDeadLetter: { input: "deadLetterId, reason", note: "current organisation only" }
  job:
    jobId: string
    organisationId: "string; required; the handler runs with this organisation set on its database connection and skips the job (completes it without work) while the organisation is suspended"
    type: string
    version: integer
    payload: object
    idempotencyKey: string?
    attempts: integer
    maxAttempts: 3
    createdAt: date-time
    runAfter: date-time
  deadLetter:
    deadLetterId: string
    job: job
    lastError: "code and message, never item or source content (NFR6)"
    attempts: integer
    deadLetteredAt: date-time
    retentionDays: 30
  policy:
    retry: "up to 3 attempts, exponential backoff with jitter (Q5)"
    ai_unavailable: "when C5 returns unavailable, the handler calls defer (back off up to 5 minutes, repeating) and the attempt is not counted"
    dead_letter: "after maxAttempts the job moves to the dead-letter queue with payload, error and attempts"
    alert: "dead-letter count per job type is a metric; above zero raises an alert (NFR13)"
    admin: "Admins see dead letters per connection or job type, and retry or discard them; each action is recorded"
    handlers: "must be idempotent: a job can run more than once"
    organisations: "every job belongs to one organisation (job.organisationId); scheduled work (connection.sync, freshness.daily-check) is enqueued once per active organisation by a scheduler that lists organisations through U2's Tenancy interface; payloads never carry another organisation's ids"
```

**Additive changes made by U1's implementation (code review R-04, 2026-11-30):** `enqueue` also takes `version?` (the job type's payload version, default 1). `deadLetters` also takes `limit` (default 50, at most 200) and returns `{ deadLetters, nextCursor }`, following the C1 pagination rule. An idempotency key is scoped to the organisation and job type, and a repeat is recognised while the first job is still in the queue table (until it is archived, 12 hours after it finishes). pg-boss maintenance (expiry of abandoned jobs, archiving, deletion) runs in the `worker`; a dead letter is kept 30 days from when it was dead-lettered, then archived, and the archive is deleted after 7 days.

**Job types:**

```yaml
asyncapi: 3.0.0
info:
  title: Context Engine background jobs
  version: 1.0.0
  description: Job types carried by the JobQueue interface. Payloads hold ids and hashes, never content.
channels:
  contentChanged:
    address: content.changed
    messages: { ContentChanged: { $ref: "#/components/messages/ContentChanged" } }
  notificationDeliver:
    address: notification.deliver
    messages: { NotificationDeliver: { $ref: "#/components/messages/NotificationDeliver" } }
  userDeactivated:
    address: user.deactivated
    messages: { UserDeactivated: { $ref: "#/components/messages/UserDeactivated" } }
  connectionSync:
    address: connection.sync
    messages: { ConnectionSync: { $ref: "#/components/messages/ConnectionSync" } }
  freshnessDailyCheck:
    address: freshness.daily-check
    messages: { FreshnessDailyCheck: { $ref: "#/components/messages/FreshnessDailyCheck" } }
operations:
  publishContentChanged: { action: send, channel: { $ref: "#/channels/contentChanged" }, description: "U8 (worker sync, api upload)" }
  consumeContentChanged: { action: receive, channel: { $ref: "#/channels/contentChanged" }, description: "U9 extraction (worker)" }
  publishNotificationDeliver: { action: send, channel: { $ref: "#/channels/notificationDeliver" }, description: "U7 in api, when U6 or U7 freshness create a notification" }
  consumeNotificationDeliver: { action: receive, channel: { $ref: "#/channels/notificationDeliver" }, description: "U7 delivery (worker): Slack, Teams, email" }
  publishUserDeactivated: { action: send, channel: { $ref: "#/channels/userDeactivated" }, description: "U2 (api)" }
  consumeUserDeactivated: { action: receive, channel: { $ref: "#/channels/userDeactivated" }, description: "U3 unowns items; U6 reroutes waiting proposals (api)" }
  consumeConnectionSync: { action: receive, channel: { $ref: "#/channels/connectionSync" }, description: "U8 sync per connection on its schedule (worker)" }
  consumeFreshnessDailyCheck: { action: receive, channel: { $ref: "#/channels/freshnessDailyCheck" }, description: "U7 daily staleness run (api job runner), enqueued once a day per organisation by a timer in api" }
components:
  messages:
    ContentChanged:
      payload:
        type: object
        required: [sourceDocumentId, connectionId, contentHash, changedAt]
        properties:
          sourceDocumentId: { type: string }
          connectionId: { type: string }
          contentHash: { type: string, description: "idempotency key with sourceDocumentId (FR6.3)" }
          changedAt: { type: string, format: date-time, description: "time saved in the source; NFR1 latency is measured from here" }
    NotificationDeliver:
      payload:
        type: object
        required: [notificationId, channel]
        properties:
          notificationId: { type: string }
          channel: { type: string, enum: [slack, teams, email] }
    UserDeactivated:
      payload:
        type: object
        required: [userId, deactivatedAt]
        properties:
          userId: { type: string }
          deactivatedAt: { type: string, format: date-time }
    ConnectionSync:
      payload: { type: object, required: [connectionId], properties: { connectionId: { type: string } } }
    FreshnessDailyCheck:
      payload: { type: object, required: [runDate], properties: { runDate: { type: string, format: date } } }
```

Delivery failures to Slack, Teams or email are retried per the policy and never block the action that caused them (components: Notifications). The web-app inbox entry is written in `api` directly, so it never waits on the queue.

**C3 updated by U5's Code Generation (2026-12-02)** from `construction/u5-impact-assessment/functional-design/functional-spec.md`: an additive job type `proposal.reassess` (payload: proposal id and revision; the organisation on the job), published and handled by U6, whose handler calls `ImpactAssessment.assess` again when an earlier assessment was unavailable. U5 itself publishes and consumes no job; U6 adds the channel, its payload schema and its isolation test when it builds the handler.

**C3 updated by U7's Code Generation (2026-12-02)** from `construction/u7-notifications-freshness/functional-design/functional-spec.md`: U2's `email.send` job gains the kind `notification` (payload `{ kind: "notification", subjectId: <notificationId> }`; the worker looks the message up on the internal address at send time). `freshness.daily-check` is consumed in `api` by its own job runner (already recorded above) with payload `{ runDate }`, today or yesterday in UTC, enqueued by a 10-minute timer in `api` with key `freshness:<runDate>` and follow-ups `freshness:<runDate>:cont:<n>` (at most three). `notification.deliver` stays reserved for Slack and Teams (U16).

**C3 updated by U8's Code Generation (2026-12-04)** from `construction/u8-ingestion-framework/functional-design/functional-spec.md` ("Contract changes (additive)"): eight U8 job types, each with a strict payload and an isolation test. Handled in `worker`: `connection.sync { connectionId, trigger }` with `trigger` one of `scheduled | push | sync-now | first-run | continuation`, queued by `api` (its 1-minute scheduler, push intake, Sync now, scope changes) rather than by a worker scheduler; `connection.push-setup { connectionId, remove? }`; `connection.listen { connectionId }` (bounded listener stretches on their own runners); `upload.process { sourceDocumentId }`. Handled in `api` by its own job runner: `source.remove-content { connectionId }`, `source.purge-raw {}`, `source.retention {}` and `source.orphan-cleanup {}`. `content.changed { sourceDocumentId, connectionId, contentHash, changedAt }` is published by U8 (key `<sourceDocumentId>:<contentHash>`, only when the hash changed) for U9 to consume. **Run guard:** at most one sync per connection: `api` queues `connection.sync` only when it flips the connection's `sync_pending` flag, and a run claims the connection for a bounded time before it starts, so repeated triggers merge and two copies never sync one connection at once. **Runner:** a handler may throw `DeferError(until, reason)` (exported from `api/src/jobs/runner.ts`), which calls the interface's `defer` and re-schedules the job without using an attempt (a connector kind's open circuit breaker, a provider's rate limit).

**C3 updated by U14's Code Generation (2026-12-14)** from `construction/u14-knowledge-query/functional-design/functional-spec.md` and `../nfr-design/reliability-design.md` (additive): the job type `conversation.expire`, payload `{ organisationId, date }` (the handler uses the job's organisation, never the payload's), idempotency key `conversation.expire:<organisationId>:<date>` (the reliability design's form of the functional spec's `<organisationId>:<date>`), 15 minute expiry, enqueued by a 10-minute timer in `api` once a day per active organisation and handled in `api` by its own job runner: 200 expired conversations per transaction, their unsubmitted drafts discarded through U6 first. A rerun the same day deletes nothing more.

**C3 updated by U9's Code Generation (2026-12-15)** from `construction/u9-extraction/functional-design/functional-spec.md` ("Contract changes") (additive): `content.changed` gains `trigger` (one of U8's sync triggers or `upload`) and a 15 minute expiry, and U9's worker consumes it (2 slots). The new job type `content.backfill` (same payload; published by U8 instead of `content.changed` for a connection's first sync and its continuations, with priority by `changedAt`, newest first; 1 slot, read after everyday work). The new job type `extraction.backlog-check {}`, queued hourly per organisation by `api`'s ingestion scheduler (key `extraction.backlog-check:<hour>`) and handled in `api`: it re-sends runs stuck reading for 15 minutes with no live job and waiting runs with no job, tells Admins (notification `extraction-waiting`) when content has waited more than a day, and deletes usage rows older than 35 days. **Held text:** U8's purge and retention skip a version's text while a waiting or reading extraction run holds it; the worker releases it through U8's `release` route when the run ends. `JobQueue.enqueue` takes an optional `priority`. Removing a connection's content also removes its sightings and read passages (BR7.3).

**Release note for self-hosters (U7, infrastructure Q1):** the first daily freshness check after upgrading reminds owners about every item that is already stale, so expect a burst of reminders (at most 10 emails a person that day, the rest in the inbox).

### C4 Connector contract (U8 to U10 to U13)

The standard way to add a source without changing the core (FR5.1). Every connector is a library inside `worker` that implements this interface; U8 owns scheduling, storage under the sensitive-content policy, health and failure isolation (FR5.8).

```yaml
shared-schema:
  name: Connector
  owner: u8-ingestion-framework
  kind_id: "string, unique: google-workspace | microsoft-365 | slack | chatgpt-projects | upload | <new>"
  operations:
    describeScopes: { input: credentials, output: "ScopeOption[] (folders, channels, meetings) for the Admin to choose (FR12.4)" }
    testConnection: { input: credentials, output: "ok | error(code, message)" }
    listChanges: { input: "scopes, cursor", output: "changes[], nextCursor", note: "incremental; a first run lists everything in scope" }
    fetchDocument: { input: externalId, output: FetchedDocument }
  FetchedDocument:
    externalId: string
    kind: "document | message | transcript | export"
    title: string
    text: string
    author: string?
    sourceTimestamp: date-time
    url: string
    rawContent: "bytes?; stored or dropped by U8 per the sensitive-content policy (FR12.2)"
  errors:
    auth-expired: "connection marked failing; Admin notified; other connections continue"
    rate-limited: "retry after the provider's delay"
    unavailable: "retryable"
    not-supported: "for example ChatGPT automated access missing; U13 falls back to file import (FR5.5)"
  rules:
    - "U8 computes contentHash and publishes content.changed only when the hash changed"
    - "a connector never writes to the database or calls the API itself"
    - "credentials are read from the secret store by U8 and passed in; connectors never log them (NFR5)"
```

**C4 updated by U8's Code Generation (2026-12-04)** from `construction/u8-ingestion-framework/functional-design/functional-spec.md` ("Contract changes (additive)"); the code is `connectors/src/contract.ts`, and `connectors/docs/connector-contract.md` is generated from it (`npm run check:connector-docs` fails CI when the two differ):
- **Shared registry.** Connectors live in the `@ce/connectors` workspace package, used by both `worker` and `api` (this supersedes "every connector is a library inside `worker`"). `api` calls only `testConnection`, `describeScopes` and `verifyPush`; `worker` calls the rest. A kind is added through the registry only, and a kind that fails the start-up contract check is refused with its reason.
- **Manifest.** Each entry carries `kindId`, `displayName`, `contractVersion`, `scopeKinds`, `credentialFields` (name, label, secret) and `pushMode` (`none | webhook | listen`).
- **Operations.** `testConnection` also returns `externalAccountId` (one tenant per organisation). Webhook kinds add `subscribe(credentials, scopes, callbackUrl) -> { subscriptionId, expiresAt, secret }`, `renew`, `unsubscribe` and `verifyPush(headers, body, secret) -> { valid, challengeResponse? }`; listen kinds add `listen({ credentials, scopes, onChange }, ctx)`.
- **Deletions.** `listChanges` entries are either a change or `{ externalId, deleted: true }`; U8 marks deleted documents and keeps them (BR3.7).
- **Call context.** Every operation takes `ctx: { fetch, signal }`: `fetch` is U8's guarded fetch (`https:` only, U4's address check, no redirects, a reply cap of 1 MB for listings and 25 MB for a document) and `signal` carries the per-operation timeout. Connectors may not use the global `fetch`, the database, the API or a logger (lint-enforced).
- **Errors.** A connector throws `ConnectorError(code, message?, retryAfterSeconds?)` with one of `auth-expired` (the connection fails at once), `rate-limited`, `unavailable`, `timeout` (new) or `not-supported` (passing failures). A failure fetching one document, or a document that breaks the contract, skips that document without failing the sync (BR3.8).
- **`upload` is a built-in kind.** U8 handles uploads itself (`connector_kinds.built_in`), so `upload` is not a registry entry: the contract check, the scheduler, push and Sync now skip it, and each organisation has one built-in upload connection.
- **Test kind.** `test-fixture` (generated content only) is registered only when the install sets `INGESTION_TEST_CONNECTOR=true`, for tests and the end-to-end check.

**C4 updated by U10's Code Generation (2026-12-07)** (BR5.7, additive): `renew` throwing `not-supported` means "subscribe afresh". The push-setup answer for a due renewal also carries `scopes`, a new `pushToken` and its `callbackUrl`; the worker then unsubscribes the old subscription (a failure there is logged by code and does not stop it), subscribes with the new address and reports `subscribed`, so the old push address stops working. Any other `renew` error still reports `failed`. Google Workspace (`google-workspace`, webhook) is the first production kind in the registry.

**C4 updated by U11's Code Generation (2026-12-08)** (additive; `connectors/docs/connector-contract.md` regenerated):
- **`verifyPush` query.** `verifyPush` also receives `query: Record<string, string>`, the push address's query string (string values, at most 10 keys), so a provider that checks the address with a query parameter (Microsoft Graph's `validationToken`) can be answered. Connectors that do not need it ignore it. U8's push route accepts a POST with no body or a `text/plain` body. `plan()` stores the new push token's hash as pending for `subscribe` and `renew`; for 10 minutes a pending token answers only the provider's handshake (verified with an empty secret) and gets `202` with nothing queued for anything else. `subscribed` makes it active; the `failed` and `renewed` reports carry `pushToken`, and api drops that pending token (a row left with neither token is deleted). Migration `0019_push_pending` adds `push_subscriptions.pending_token_hash` and `pending_since`.
- **Raw-only documents.** `text` is optional when the document carries `raw` bytes with a PDF, DOCX, PPTX or XLSX `mediaType` (`EXTRACTABLE_MEDIA_TYPES`); any other document without `text` is a contract violation. The sync handler extracts such bytes with `ce-extract` (shared with uploads in `worker/src/ingestion/extract.ts`) before hashing; empty extracted text is skipped as `empty`, an extractor failure as `unreadable`; the raw bytes are stored only under the keep-raw policy, as before.
- Microsoft 365 (`microsoft-365`, webhook) joins the registry.

**C4 updated by U12's Code Generation (2026-12-09)** (BR5.7, additive; `connectors/docs/connector-contract.md` regenerated):
- **`pushSetup`.** The manifest gains optional `pushSetup: 'api' | 'manual'` (absent means `api`). For `manual` the Admin pastes the push address into the provider by hand; that kind's push token gets 600 pushes a minute (`connector_push_token_manual`) instead of 60. U8's contract check refuses any other value.
- **`PushVerification.changes`.** `verifyPush` may return `changes` (at most 100, each a C4 `Change`). U8's push intake keeps those whose `scopeId` is chosen and saves them, in the transaction that requests the sync, in the per-connection store `push_pending_changes` (migration `0020_push_changes`; one row per `externalId`, the latest winning; at most 1,000, the oldest dropped and counted in `ingestion_push_changes_dropped_total{kind}`). A list that breaks the contract is dropped whole and the push is still accepted. The sync-run start answer carries `pushChanges` (the rows received at or before the claim, oldest first) and `pushChangesUpTo` (the claim time); the worker applies them as a first page before `listChanges`, leaving the cursor unchanged, and sends `pushChangesUpTo` back with `finish`, which clears those rows only when the run did not fail. Connectors that return no changes behave as before.
- Slack (`slack`, webhook, `pushSetup: 'manual'`) joins the registry. The new alert line `ingestion_push_changes_lost P3` fires when changes were dropped, or a known kind's push was rate-limited, in the last 5 minutes.

**C4, C1 and C3 updated by U13's Code Generation (2026-12-09)** (additive; `connectors/docs/connector-contract.md` regenerated; the Compliance API path is deferred by the person's decision):
- **C4 `exportImport` and `readExport`.** The manifest gains optional `exportImport: { label, mediaTypes (1 to 10), maxBytes }` for kinds whose connections take uploaded export files. Such a kind must implement the new optional operation `readExport({ file, mode: 'scan' | 'import', projectsChosen? }, ctx)`, where `file` is `ExportFile { size, read(offset, length) }`, a reader by range over the stored object (never the whole file, never disk). It yields `project` entries (scan), `document` entries (a `FetchedDocument` plus its `scopeId`) and `problem` entries (import), and one closing `summary`; it throws `ExportRefusedError(reason)` to refuse the whole file. U8's contract check refuses `exportImport` without `readExport`.
- **C4 nullable account.** `testConnection` may return `{ externalAccountId: null }` for a connection that only imports export files. U8 skips the account-taken check for null, and the scheduler and Sync now (409 'this connection imports export files only') never sync a connection whose kind has `exportImport` and whose account is null.
- **C1 routes.** `POST /v1/connections/{connectionId}/exports` (multipart, `Idempotency-Key`, Contributor or higher; up to the kind's `maxBytes`, 413 past it; 422 for a non-zip; 409 at 3 open imports per connection or 1 per person), `GET /v1/connections/{connectionId}/exports`, `GET /v1/exports/{exportImportId}` and `PUT /v1/exports/{exportImportId}/projects` (`{ scopeIds }`, 1 to 100 of the projects found). Reports go to the uploader and Admins only; anyone else gets 404. Internal routes for the worker: `POST /internal/ingestion/sync-runs/{syncRunId}/renew`, `GET /internal/ingestion/exports/{exportImportId}`, `POST .../scan-result` and `POST .../fail`; the sync-run start takes `{ trigger: 'export', exportImportId }` and the finish an optional `exportImport { counts, problems, moreProblems }`.
- **C3 job types.** `export.scan` (expiry 30 minutes, 2 retries) and `export.import` (expiry 2 h 30 min, no retry), payload `{ exportImportId }`, run by a one-slot worker pool. The new sync-run trigger `export` shares the connection's run claim (renewed every 2 minutes) but never its health or the breaker. Migration `0021_export_imports` adds the `export_imports` table. ChatGPT projects (`chatgpt-projects`, export upload only) joins the registry. The worker metric `ingestion_export_imports_total{result}` counts imports that reach `refused`, `done` or `failed`.

**Release note for self-hosters (U8):** the install gains Garage (the object store), a one-shot `garage-init`, and a `files.<domain>` address for download links; generate `GARAGE_RPC_SECRET` and `GARAGE_ADMIN_TOKEN` before upgrading and back up the `garage_data` volume with the database (`deploy/README.md`, "Upgrading to U8").

### C5 AI gateway (U4)

One in-process interface for every model call; no other unit knows whether the model is hosted or self-run (FR6.4, FR12.3).

```yaml
shared-schema:
  name: AIGateway
  owner: u4-ai-gateway
  operations:
    complete:
      input: "task (extract | answer | summarise | contradiction | scenario | draft), prompt, outputSchema?, timeoutMs (default 30000); the model settings and key used are always the current organisation's (FR12.3); the tier comes from the task (summarise and draft use the light model when one is set); callers never name a model"
      output: "Result"
    testConnection: { output: "ok | error(code, message); codes: address-not-allowed, unreachable, authentication-failed, model-not-found, rate-limited, timeout, invalid-output, provider-error" }
  Result:
    oneOf:
      - { status: ok, output: "validated against outputSchema when given", usage: "optional: inputTokens, outputTokens when the provider reports them" }
      - { status: invalid-output, detail: "validation errors; the call is not retried automatically" }
      - { status: unavailable, reason: "not-configured | timeout | connection | rate-limited | provider-error" }
  rules:
    - "timeout 30 seconds per call (Q5)"
    - "unavailable is a normal result, not an exception: callers degrade (U5 marks contradiction check unavailable; U14 says it cannot answer; U9 defers the job); not-configured means the organisation has no model settings"
    - "provider keys are typed in by the organisation's Admin and stored in the database, encrypted (AES-256-GCM) with AI_KEY_ENCRYPTION_KEYS from the server's environment; they are never returned or logged (supersedes 'keys come from the secret store'; U4 functional spec)"
    - "prompts and outputs are not logged (NFR6)"
    - "the worker's model calls run in api: the worker's gateway client has the same complete signature and posts to POST /internal/ai/complete (internal address only, worker system credential, X-Organisation-Id; JSON Schema body at most 64 KB); the worker holds no key and makes no provider connection (supersedes 'worker reaches the model through the AI adapter')"
  provider_side:
    hosted: "the provider's own HTTP API (Anthropic, OpenAI, Google, Mistral) through the Vercel AI SDK"
    self_run: "an OpenAI-compatible chat completions endpoint configured by the Admin; on the hosted service a public HTTPS address only"
```

**C5 updated by U4's Code Generation (2026-12-01)** from `construction/u4-ai-gateway/functional-design/functional-spec.md` ("Additive changes to contract C5"): key storage and the worker path are superseded as above; `not-configured`, `usage`, the task-to-tier rule, the connection-test codes, the internal route and `GET`/`DELETE /settings/ai-model` are additive.

**C5 updated by U14's Code Generation (2026-12-14)** from `construction/u14-knowledge-query/functional-design/functional-spec.md` and `../nfr-design/performance-design.md` (additive): the task `search-terms` (light tier); `complete` takes an optional `pool: 'ask'`, a second set of 6 call slots per organisation for U14's search-terms, answer and classify calls, so assessments and summaries never take the slots people's questions need; a full ask pool answers `unavailable` with the new reason `busy` at once (the shared pool keeps `rate-limited`). Other callers are unchanged.

**C5 updated by U9's Code Generation (2026-12-15)** from `construction/u9-extraction/functional-design/functional-spec.md` ("Contract changes") (additive): `complete` takes `pool: 'extraction'` (also over the internal route `POST /internal/ai/complete`): at most 2 extraction calls per organisation, each also holding one of the 4 shared slots, so extraction never takes Ask's slots and always leaves 2 shared slots; a full pool answers `unavailable` with reason `busy` at once. The `extract` task gains output shapes used by the worker: the statements of a batch of passages (`kind`, `confidence`, `passage`, `wording`), the comparison of a statement with candidate items (`decision`, `targetItemId`, `related`, `title`, `type`, `content`), and the same-change check among nearby proposals (`same`). Source text and candidates are always in the data section, and ids the model was not sent are dropped (NFR6.6).

### C6 Chat platforms to the chat bot (U16)

Slack and Teams send events to `chatbot`; the platforms own those payloads, so our contract is the adapter rule set rather than a schema.

```yaml
inbound:
  slack: { mechanism: "Events API over HTTPS, or Socket Mode", verification: "signing secret on every request" }
  teams: { mechanism: "Bot Framework activities over HTTPS", verification: "Bot Framework JWT" }
rules:
  - "acknowledge within the platform's limit (Slack 3 seconds), then answer asynchronously in the thread"
  - "call C1 /v1/query/answers on the api internal address with the chatbot system credential, X-Organisation-Id (from the workspace link) and X-Acting-Chat-Identity <platform>:<workspaceId>:<externalUserId>; never cache answers across users or organisations"
  - "an event from a workspace linked to no organisation, or to a suspended one, gets a reply that the workspace is not connected or not available; no knowledge is returned"
  - "unmatched user: reply that they need an invite; no knowledge returned (components: ChatAssistant)"
  - "api unreachable or 30-second timeout: reply that the engine is unavailable (U16)"
  - "replies show the answer, owner, last reviewed date when stale, and a link to the item (FR8)"
```

### C7 In-process interfaces inside `api`

These units share the `api` container (unit-of-work-dependency, integration points), so they call each other as typed TypeScript modules. Each provider exports one interface from its module's `index`; other modules import only that, never internal files or tables. A lint rule enforces this module boundary.

```yaml
shared-schema:
  - interface: KnowledgeGraphWriter
    owner: u3-knowledge-graph
    consumer: u6-proposal-workflow
    operations:
      applyApprovedChange: "proposalId, changes[], approvedBy -> new versionIds; one transaction; refuses if a base version moved"
      currentVersions: "itemIds[] -> versionIds[] (for out-of-date detection)"
      owners: "itemIds[] -> ownerId or null"
  - interface: KnowledgeGraphReader
    owner: u3-knowledge-graph
    consumer: [u5-impact-assessment, u6-proposal-workflow, u7-notifications-freshness, u14-knowledge-query, u17-simulation]
    operations:
      getItems: "itemIds[], atVersion? -> Item[]"
      neighbours: "itemIds[], depth (1 or 2) -> Link[] and Item ids"
      search: "query, filters, role -> results (approved only)"
      staleItems: "asOf -> Item[]"
  - interface: ImpactAssessment
    owner: u5-impact-assessment
    consumer: [u6-proposal-workflow, u14-knowledge-query, u17-simulation]
    operations:
      assess: "subject (proposal | draft | sandbox), subjectRevision?, actorRole, changes[] -> Assessment (with subjectRevision copied back); status contradiction-check-unavailable when C5 is unavailable (FR4); input subjectRevision and actorRole and the result's subjectRevision added by U5 (2026-12-02, additive)"
  - interface: Access
    owner: u2-identity-admin
    consumer: "every unit in api"
    operations:
      organisation: "request (address, credential) -> organisationId | not-found | suspended; sets the organisation on the request's database connection (U1 provides the first, seeded version)"
      check: "principal, action, resource -> allow | deny(reason)"
      approvers: "-> userIds with Approver or Admin role"
      resolveChatIdentity: "platform, externalUserId -> userId or none"
  - interface: Notify
    owner: u7-notifications-freshness
    consumer: [u6-proposal-workflow, u7-notifications-freshness, u8-ingestion-framework]
    operations:
      notify: "trx, recipientId, kind, subjectRef -> notificationId | none; writes the inbox entry and enqueues email.send (kind notification) in the caller's transaction when the recipient gets email; U16 adds notification.deliver for chat"
```

**`Notify` updated by U7's Code Generation (2026-12-02)** from `construction/u7-notifications-freshness/nfr-design/security-design.md` (Notify's boundary): `Notify.notify(trx, recipientId, kind, subjectRef)` keeps its signature. Kinds: `item-stale`, `item.unowned` and `support-session-opened`; any other kind or a malformed `subjectRef` (`item:<uuid>` or `support-session:<uuid>`) throws. The subject must be an active item or a support session of the current organisation, and the recipient an active person or service account of it, otherwise not-found. Same-day rule: one notice per recipient, kind and subject per UTC day; a repeat writes nothing and answers none. It enqueues `email.send` (kind `notification`) in the caller's transaction for `item.unowned` and `support-session-opened` when the recipient is a person who has not switched email off for the kind; `item-stale` email is queued by the daily check under its cap of 10 a person a day. Additive reads on `KnowledgeGraphReader` for U7: `currentOwners`, `expandToPeople`, `itemsOwnedBy`, `groupsOf`.

**`Notify` updated by U8's Code Generation (2026-12-04)** from `construction/u8-ingestion-framework/functional-design/functional-spec.md` ("U7 Notify changes"), made in U7's module under U7's rules; signature unchanged, U8 becomes a consumer. Three kinds: `connection-failed` and `connection-recovered` (subject `connection:<uuid>`, a connection of the current organisation that is not removed; sent to its active Admins) and `upload-unreadable` (subject `source-document:<uuid>`; sent to the uploader). A kind with the wrong subject type throws. Email is on by default for all three and can be switched off per person like any kind; the inbox and email show the connection's name or the document's title, read when shown and never stored in the notification.

**Additive operations added to `Access` by U2's design (2026-11-30, `construction/u2-identity-admin/functional-design/functional-spec.md`):** `organisationForChatWorkspace(platform, externalWorkspaceId) -> organisationId | none` and `activeOrganisations() -> organisationIds[]`, both under the `ce_system` role only; `recordChatIdentity(platform, externalUserId, email)`, which creates or refreshes the chat user's work email in the current organisation; and `canOwn(ownerEntry) -> allow | deny(reason)`. The four operations above keep their signatures.

**Additive operations added by U3's design (2026-11-30, `construction/u3-knowledge-graph/functional-design/functional-spec.md`):** `KnowledgeGraphWriter.approversFor(itemId) -> approver userIds, the approval rule used, and the governing context id or none` (FR1.5, FR3.8; consumer U6); `KnowledgeGraphReader.typeDefinitions() -> active item and link types` (consumers U6, U19); `KnowledgeGraphReader.temporaryContexts(asOf) -> contexts due for a relevance check` (FR1.6; consumers U4, U7); `KnowledgeGraphWriter.recordConfirmation(itemId, userId)` (FR10.4; consumer U7). `approversFor` also accepts, for a create proposal, the proposed owners and context instead of an itemId. Additive changes to existing operations: `owners` returns each item's current owners list or unowned (owners are a list since U1); `getItems` also takes `atTime`; `neighbours` also takes `includeArchived` (default false).

**C7 updated by U14's Code Generation (2026-12-14)** from `construction/u14-knowledge-query/functional-design/functional-spec.md` (additive): U6's ProposalWorkflow exports `createDraftInTransaction(trx, principal, input)` (the person's private draft, on the caller's transaction, with `saveDraft`'s checks; `saveDraft` now wraps it) and `discardDraftsInTransaction(trx, draftIds)` (system use, current organisation only, skips ids that are gone or not ids, returns the count). U3's `knowledge-graph` index also exports `visibleSources(sources, role, policy)`, so U14's search results and citations show restricted sources as U3's item page does. U14 calls U5's `assess` with the time left of its request as the deadline.

**C7 updated by U9's Code Generation (2026-12-15)** from `construction/u9-extraction/functional-design/functional-spec.md` ("Contract changes") (additive, in-process): U6's apply transaction calls U9's `onProposalApplied(trx, proposalId, itemId)` for an approved proposal of origin `extraction`, which moves the proposal's own sources and sightings to the item and recomputes its strength; an error rolls the approval back (BR7.4). U1's item read adds the item's strength inside its own transaction.

### C8 Health and metrics

Every container exposes the same endpoints for the container host, the CI deploy check ("done means healthy", team practice) and monitoring (NFR13).

```yaml
openapi: 3.1.0
info: { title: Container health, version: 1.0.0 }
paths:
  /healthz:
    get: { summary: "Liveness: the process is running", responses: { "200": { description: ok } } }
  /readyz:
    get:
      summary: "Readiness: database reachable (and, for worker, job queue reachable)"
      responses:
        "200": { description: ready }
        "503": { description: not ready, content: { application/problem+json: {} } }
  /metrics:
    get: { summary: "Prometheus text format: error rate, request latency, proposal latency (NFR1), sync status per connection, job queue depth, dead-letter count", responses: { "200": { description: metrics } } }
```

The AI model and connections are deliberately not part of readiness: a failing model or connection must not take the service down (NFR10).

### C9 Operator API (U2 to U19's operator console)

Not part of the public `/v1` API and not served at any organisation's address. Only operator accounts can call it, and only on the hosted service. It follows the C1 rules for errors (problem details), cursor pagination and timeouts. Operators read an organisation's knowledge only here, read-only (Q6): opening support access records the reason, and every read writes its own support log entry (operator, time, item opened, reason) in the same transaction before anything is returned, so a read that cannot be logged returns nothing.

```yaml
openapi: 3.1.0
info: { title: Operator API, version: 1.0.0, description: "Internal; served at the operator console's own address; hosted service only" }
security:
  - operatorSession: []
paths:
  /organisations:
    get: { summary: "List organisations with people, items, storage and status; search by name or address; cursor-paged", operationId: listOrganisations, parameters: [ { name: q, in: query, schema: { type: string } }, { name: cursor, in: query, schema: { type: string } }, { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 200, default: 50 } } ] }
  /organisations/{organisationId}/suspension:
    put: { summary: "Suspend; body { reason }; idempotent: suspending a suspended organisation changes nothing; recorded as a status change", operationId: suspendOrganisation }
    delete: { summary: "Reactivate; body { reason }; idempotent; recorded as a status change", operationId: reactivateOrganisation }
  /organisations/{organisationId}/support-sessions:
    post: { summary: "Open support access; body { reason } (required); returns supportSessionId; valid for 1 hour", operationId: openSupportSession }
  /support-sessions/{supportSessionId}/items:
    get: { summary: "Read-only search of the organisation's approved items; logs one entry naming the search", operationId: supportSearchItems }
  /support-sessions/{supportSessionId}/items/{itemId}:
    get: { summary: "Read-only item with links and sources; logs one entry naming the item before returning it", operationId: supportGetItem }
  /support-sessions/{supportSessionId}/items/{itemId}/versions:
    get: { summary: "Read-only history; logs one entry naming the item's history before returning it", operationId: supportGetItemVersions }
components:
  securitySchemes:
    operatorSession: { type: apiKey, in: cookie, name: operator_session, description: "Operator sign-in; separate from every organisation's sessions; how operators sign in is an open question" }
```

## Contract ownership rules

- **Who owns what.** The provider unit owns its contract and its part of the spec file. For C1, each tag's owner (listed on the tag) owns those paths and schemas; U1 owns the shared parts (problem format, pagination, security schemes, idempotency). For C3, U1 owns the job interface and each publisher owns its job type's payload. U2 owns C9, the operator API.
- **Spec first.** A change to C1, C2 or a C3 job type starts as a change to the spec in the same pull request as the code. CI checks routes against the OpenAPI file and fails on a breaking change inside `/v1` (an OpenAPI diff check).
- **Additive changes are safe.** New optional fields, paths, tools, job types and enum values need only the owner's review. Consumers ignore unknown fields and unknown job types.
- **Breaking changes are agreed.** They need a new major version (`/v2`, a new tool name, or a new job `version`), approval from a tech lead of every consuming unit in the pull request, and the old version kept for at least one release (Q3).
- **In-process interfaces (C4, C5, C7).** Changing them is a code change reviewed by the owner and the consumers' tech leads; the TypeScript compiler and the module-boundary lint rule catch breaks.
- **Contract tests.** Each consumer keeps tests against the spec (C1, C2, C3 payloads, C9), written before the code per the team's tests-first practice, and each provider runs them in CI.

## Open questions

| Contract | Question | Blocks |
|---|---|---|
| C7 | If U3's graph traversal or U5's assessment is written in Rust, these interfaces become a native module binding or a separate service. Decided in the tech-stack choice. | U3, U5 |
| C3 | Which Postgres job-queue library (pg-boss, graphile-worker or another). It must support leases, delayed runs and dead letters, or dead letters built on top. Decided in the tech-stack choice. | U1 |
| C1 | Which authentication library, which fixes the session cookie and token format. | U1, U2 |
| C1 | Rate limits for the public API (per token, per minute). Set in NFR design. | U20 |
| C4 | Whether ChatGPT projects offer automated access; if not, U13 uses file import only (requirements A6). | U13 |
| C6 | Whether Socket Mode (no public inbound URL) is the default for Slack in self-hosted installs. | U16 |
| C9 | How operators sign in (which identity provider, second factor), and whether support access needs the organisation Admin's consent first (requirements Open questions). | U2, U19 |
## Sources

- Initial description: see `<record>/project-description.json`.
- `inception/units-generation/unit-of-work.md`: containers, units and their responsibilities.
- `inception/units-generation/unit-of-work-dependency.md`: the DAG and the integration points table this document formalises.
- `inception/domain-design/components.md`: entity shapes, interaction styles (sync, async, event) and failure behaviour.
- `inception/requirements-analysis/requirements.md`: FR1 to FR14 and NFR1 to NFR15.
- `inception/domain-design/decisions.md` ADR-009 and ADR-010, and `inception/refined-mockups/refined-mockups-questions.md` Q6: organisations, their addresses and workspace binding (2026-11-26).
- `contract-design-questions.md`: Q1 REST with OpenAPI; Q2 public documented API; Q3 path versioning, additive only; Q4 job queue in the main database behind a swappable interface, with a dead-letter queue; Q5 problem details, timeouts, retries and idempotency.
- Project rule (project.md, Corrections): use established, proven libraries.
