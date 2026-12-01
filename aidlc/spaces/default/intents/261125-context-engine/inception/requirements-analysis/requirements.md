# Requirements: Organisational Context Engine

Inputs: `ideation/intent-capture/intent-statement.md` (intent-statement), `ideation/scope-definition/scope-document.md` (scope-document), `inception/practices-discovery/team-practices.md` (team-practices), the rough mockups (`ideation/rough-mockups/wireframes.md`, `user-flow.md`), feasibility (`ideation/feasibility/constraint-register.md`) and the answers in `requirements-analysis-questions.md` (Q1 to Q17).

## Intent analysis

The organisation's knowledge is scattered, its rules change without a record, and AI tools answer without trustworthy company context (intent-statement). The goal is a self-hosted, open-source engine that becomes the organisation's living reference: it captures business rules, processes, the organisational map and decisions from people and from the tools they already use; it makes every change accountable through owner approval and a full history; and it serves that knowledge every day to people and AI agents, often without them noticing (intent-statement, scope-document). The experience must be as frictionless as possible while keeping accountability built in (Q9). The same product is offered two ways: open source for organisations to self-host from containers, and as a hosted service run by the team for many organisations at once, each kept fully separate (Q11 to Q17, added 2026-11-26).

- **Type:** new product (greenfield)
- **Scope:** system-wide; many components
- **Complexity:** complex (several integrations, AI extraction, 3D visualisation)
- **Depth:** Standard

## Glossary

| Term | Meaning |
|---|---|
| Item | One piece of knowledge: a business rule or policy, process, glossary term, person, team, system or decision |
| Link | A typed relationship between two items (for example "rule governs process", "team owns system") |
| Proposal | A suggested change to one or more items that must be approved before it takes effect, like a pull request |
| Owner | The person accountable for an item; approves proposals that change it |
| Source | Where content came from: a connected tool (Drive, SharePoint, Slack, Teams, Meet, ChatGPT projects), a file upload, a person, or an AI agent |
| Blast radius | The set of items a proposal would affect, directly or through links |
| Organisation | One customer of the product; all its people, agents, knowledge, connections and settings. A self-hosted install has one; the hosted service has many |
| Operator | A member of the team that runs the hosted service; manages organisations, not their knowledge |

## Functional requirements

### FR1 Knowledge items and links

- **FR1.1** The system shall store items of these types: business rule or policy, process, glossary term, person, team, system, decision. (intent-statement)
- **FR1.2** Each item shall have a title, content, type, owner (optional), review period, and the sources it came from. (intent-statement, Q7)
- **FR1.3** The system shall store typed links between items, and every item page and every answer shall show an item's links. (Q7 of rough mockups: "how knowledge is linked" is what matters most)
- **FR1.4** An item with no owner shall be visibly marked "unowned" and its proposals routed per FR3.3. (Q9)
- **FR1.5** Items shall be grouped into contexts, which can sit inside other contexts. A context may carry an approval rule (item owners only; item owners or context owners; context owners only); the highest-level context's rule applies to everything inside it. (added 2026-11-30, U3 Functional Design Q3, Q4)
- **FR1.6** A context may be temporary, with an optional end date and a "still relevant while" condition; an AI agent shall check temporary contexts on a schedule and raise a proposal to archive one that no longer holds. (added 2026-11-30, U3 Functional Design Q4)

**Acceptance criteria**
- Given a Contributor creates a business rule linked to a process and a team, when it is approved, then the rule page lists both links and each linked item lists the rule.
- Given an item has no owner, when anyone views it, then it is marked "unowned".

### FR2 History and accountability

- **FR2.1** Every approved change shall record who proposed it, who approved it, when, why (a reason is required), and the before and after content. (intent-statement)
- **FR2.2** Each item shall show a timeline of its changes in plain language, with before and after on demand. (rough mockups Q3)
- **FR2.3** Rejected proposals and requests for changes shall keep the approver's reason in the history. (user-flow)

**Acceptance criteria**
- Given an approved change, when a Reader opens the item's history, then they see the proposer, approver, time, reason and a before/after view.
- Given an approver rejects a proposal without a reason, when they submit, then the system refuses and asks for a reason.

### FR3 Proposals and approval

- **FR3.1** All changes to items shall go through a proposal; nothing changes approved knowledge without approval. (scope-document, Q4)
- **FR3.2** Proposals shall be raised from three origins: a person editing in the web app, extraction from a connected source (FR6), and an AI agent through MCP (FR7). Each proposal shows its origin. (scope-document, Q4)
- **FR3.3** A proposal shall be approved by the owner of each affected item. For an unowned item, any Approver or Admin may approve. (Q3, Q9)
- **FR3.4** The approver shall be able to Approve, Request changes, or Reject. (wireframes S4)
- **FR3.5** If an item changed after a proposal was raised against it, the proposal shall be marked out of date and the approver shall see both versions before deciding. (user-flow Flow 2)
- **FR3.6** Proposals shall appear in a Reviews inbox, filterable to "mine" (proposals waiting for my approval). (wireframes S4)
- **FR3.7** Any member shall be able to support a proposal once, with an optional comment. A proposal shall show its weight: the number of supporters by role and team, and a role-weighted score (Admin 3, Approver 2, others 1). Weight informs the decider and never approves by itself. (added 2026-11-30, U3 Functional Design feedback and Q5)
- **FR3.8** When a proposal is held back or rejected by a higher-level context's approval rule and reaches a support threshold (default: 5 supporters or 10% of active people, whichever is smaller; set by Admins), the system shall raise a proposal to that context's owners to re-assess the context, citing the original proposal and its supporters' comments. (added 2026-11-30, U3 Functional Design feedback and Q6)

**Acceptance criteria**
- Given a proposal changes an item owned by the Finance lead, when a different Approver tries to approve it, then the system refuses.
- Given a proposal changes an unowned item, when an Approver approves it, then the change is applied and the history names that Approver.
- Given an item changed after a proposal was raised, when the owner opens the proposal, then it is marked out of date and shows both versions.

### FR4 Risk and blast-radius assessment

- **FR4.1** Every proposal shall show, before approval, the items it would affect directly and through one further link. (Q10)
- **FR4.2** Every proposal shall show a risk level (Low, Medium, High) with the reasons, based at least on: the type of item changed, the number of affected items, and whether it conflicts with another approved item. (Q10)
- **FR4.3** The assessment shall flag any approved item that the proposed change appears to contradict. (Q10)
- **FR4.4** The what-if sandbox (FR9.6) shall use the same assessment. (rough mockups Q9)

**Acceptance criteria**
- Given a proposal to change a rule linked to 2 processes, 1 system and 1 decision, when the owner opens it, then all 4 items are listed as affected with a risk level and reasons.
- Given a proposal that contradicts an approved rule, when the assessment runs, then the contradiction is flagged and the risk level is at least Medium.
- Given the assessment cannot run (for example the AI model is unavailable), when the owner opens the proposal, then it says "assessment unavailable" and still lists the directly linked items.

### FR5 Connections to sources

- **FR5.1** The system shall provide a standard way to add a new source connection without changing the core. (scope-document)
- **FR5.2** Google Workspace connection: documents and files in Drive, and Meet transcripts. (scope-document)
- **FR5.3** Microsoft 365 connection: documents and files in SharePoint and OneDrive, Teams chat, and Teams meeting transcripts. (scope-document)
- **FR5.4** Slack connection: messages in channels the organisation chooses. (scope-document)
- **FR5.5** ChatGPT projects connection: read project content automatically if access exists; otherwise import an exported file. (scope-document, feasibility)
- **FR5.6** File upload: people can upload documents directly. (scope-document)
- **FR5.7** Settings shall show each connection's status and last successful sync, and a failure shall name the connection and the reason. (wireframes S1, corner checklist)
- **FR5.8** A failing connection shall not stop the others from syncing. (corner checklist)

**Acceptance criteria**
- Given Slack is connected, when the Slack connection fails, then Google and Microsoft keep syncing and Settings shows Slack's error and last good sync time.
- Given a new connection is added through the standard way, when it is enabled, then its content flows into extraction with no change to the core.

### FR6 Extraction into proposals

- **FR6.1** The system shall turn new or changed content from connected sources into proposals that create or change items, with suggested links. (scope-document)
- **FR6.2** Each extracted proposal shall carry the excerpt it was built from and a link to the original. (intent-statement, Q8)
- **FR6.3** Content already captured shall not produce a duplicate proposal. (corner checklist)
- **FR6.4** The AI model used for extraction shall be chosen by the organisation: hosted or self-run. (constraint-register)

**Acceptance criteria**
- Given someone posts a rule change in a connected Slack channel, when extraction runs, then a proposal appears in the owner's inbox within the NFR1 time, with the message excerpt and a link to it.
- Given the same message is synced twice, when extraction runs, then only one proposal exists.

### FR7 AI access through MCP

- **FR7.1** The system shall expose an MCP server that lets AI agents search and read items, their links, owners, freshness and sources. (scope-document)
- **FR7.2** Answers through MCP shall distinguish approved knowledge from pending proposals. (Q4)
- **FR7.3** AI agents shall be able to raise proposals through MCP, which a person must approve. (Q4)
- **FR7.4** An agent's access shall be tied to a user or service account and limited by that account's role. (corner checklist)

**Acceptance criteria**
- Given Claude is connected through MCP, when it asks "what is our discount limit?", then it receives the approved rule with its owner and source.
- Given an agent raises a proposal through MCP, when it is submitted, then it appears in the owner's inbox marked as from an AI agent and nothing changes until approved.

### FR8 Asking from Slack and Teams

- **FR8.1** People shall be able to ask questions in Slack and in Microsoft Teams and receive an answer from approved knowledge with its source and approval details. (scope-document, wireframes S8)
- **FR8.2** When nothing approved matches, the assistant shall say so and offer to raise the gap for an owner. (user-flow Flow 3)
- **FR8.3** When the source item is stale, the answer shall say when it was last reviewed. (user-flow Flow 3)

**Acceptance criteria**
- Given an approved rule exists, when someone asks about it in Slack, then the reply quotes it, names its owner and links to it in the web app.
- Given nothing matches, when someone asks, then the reply says so and offers to raise a gap.

### FR9 Web app

- **FR9.1** The home screen shall be a 3D, tree-like, neuron-style map of items and links. People can rotate, zoom, and select a node to open it. (rough mockups Q1, Q8)
- **FR9.2** The map shall support filtering and colouring by type, team and owner, and search that jumps to a node. (rough mockups Q8)
- **FR9.3** A timeline shall replay how the map changed over time and highlight recent and stale items. The replay can be paused. (rough mockups Q8)
- **FR9.4** A side panel kept in sync with the map, plus a full list or tree view, shall give all the same information and actions without the 3D view. (rough mockups Q10)
- **FR9.5** The item page shall show content, why, sources, links, owner, freshness, and an AI-generated summary of the item's life. (rough mockups Q8)
- **FR9.6** A simulate screen shall let a person try a change in a sandbox, see its blast radius (FR4), and run AI scenarios through a process; nothing changes until they turn it into a proposal. (rough mockups Q9)
- **FR9.7** People shall create and edit items, choose links, and submit proposals from the web app. (scope-document)
- **FR9.8** The web app shall look clean and neutral. (rough mockups Q4)

**Acceptance criteria**
- Given 2,000 items, when a person filters by Team = Finance, then only Finance items stay highlighted on the map and in the side panel.
- Given a keyboard-only user, when they use the list view, then they can find, open and propose a change to any item.
- Given a person runs a what-if change, when they exit without converting it, then no item or proposal is created.

### FR10 Freshness

- **FR10.1** Each item shall have its own review period, set when it is created. (Q7)
- **FR10.2** When an item passes its review period, it shall be marked stale and its owner reminded. Unowned stale items go to Approvers and Admins. (Q7, Q9)
- **FR10.3** Owners shall see a list of their items that are stale or due soon. (scope-document, freshness tracking)
- **FR10.4** Re-confirming an item without changing it shall reset its review date and be recorded in the history. (assumption: see Assumptions)

**Acceptance criteria**
- Given an item with a 30-day review period last reviewed 31 days ago, when the daily check runs, then the item is marked stale and its owner is reminded.

### FR11 Sign-in and roles

- **FR11.1** People shall sign in with Google Workspace or Microsoft 365 single sign-on, or with email and password. (Q1)
- **FR11.2** Email and password sign-in shall use an established authentication library or service, not custom-built authentication. (Q1)
- **FR11.3** The system shall have four roles. (Q2, Q9)

| Role | Can do |
|---|---|
| Reader | View, search, ask |
| Contributor | Reader, plus propose changes |
| Approver | Contributor, plus approve proposals for unowned items, and be made an owner |
| Admin | Everything, plus manage connections, privacy, AI model, people and roles |

- **FR11.4** Any role may be made an item's owner except Reader. (assumption: see Assumptions)
- **FR11.5** Role checks shall apply to every read and write, including search, MCP and the chat assistants. (corner checklist)
- **FR11.6** Roles are held within one organisation: an account's role applies only in the organisation it belongs to (FR14.2). (Q14)

**Acceptance criteria**
- Given a Reader, when they try to raise a proposal through the web app or MCP, then the system refuses.

### FR12 Organisation settings

Every setting below belongs to one organisation and is changed only by that organisation's Admins. (Q11)

- **FR12.1** Admins shall choose which privacy laws and security classifications apply, from presets. (constraint-register RC-1)
- **FR12.2** Admins shall configure how sensitive content from chat and transcripts is handled. The default keeps all raw content, visible only to Admins; excerpts behind items follow the item's visibility. (constraint-register RC-2, Q8)
- **FR12.3** Admins shall configure the AI model: a hosted provider or a self-run endpoint. (constraint-register TC-3)
- **FR12.4** Admins shall choose which channels, folders and meetings each connection reads. (feasibility R-2)

### FR13 Self-hosting

- **FR13.1** The engine shall be delivered as container images that run on any container host. A self-hosted installation serves exactly one organisation; the hosted service runs the same images for many organisations (FR14). (constraint-register TC-1, TC-2; Q12)
- **FR13.2** A first run with no data shall guide an Admin through sign-in setup, the AI model and the first connection. On the hosted service, this runs for each new organisation after sign-up. (corner checklist; Q13)

### FR14 Organisations and the hosted service

- **FR14.1** The system shall serve many organisations from one running copy and one database. No person, agent, page, search, answer, MCP call, job, notification, export or log line shall show or change one organisation's data on behalf of another. (Q11)
- **FR14.2** Every account, person or service account, belongs to exactly one organisation, and signing in names the organisation. An email address has an account in at most one organisation on the whole service; a third party who works with several organisations is invited with a distinct address in each (for example name+hostorg@domain). (Q14; changed 2026-11-30, U2 NFR Requirements Q3)
- **FR14.3** On the hosted service, anyone can sign up to create a new organisation and becomes its first Admin. A self-hosted install has no sign-up; its first Admin is created at first run (FR13.2). (Q13)
- **FR14.4** Operators shall have a console to list organisations with their usage (people, items, storage) and to suspend or reactivate an organisation. A suspended organisation's people and agents cannot sign in or call the API or MCP; its data is kept unchanged. (Q13, Q16)
- **FR14.5** Operators may open an organisation's knowledge for support. Every such access shall record the operator, the time, what was opened and the reason given, shall be visible to that organisation's Admins, and cannot be edited or deleted. (Q17)
- **FR14.6** A self-hosted install runs the same product with exactly one organisation; sign-up and the operator console are switched off. (Q12)

**Acceptance criteria**
- Given organisations A and B on the hosted service, when a person or agent in A searches, reads, proposes, asks or exports, then nothing from B is returned or changed, and a direct request for a B item id returns "not found".
- Given the same email address has accounts in A and B, when the person signs in to A, then they see only A and hold only their A role.
- Given a new visitor on the hosted service, when they sign up with a new organisation name, then the organisation exists, they are its Admin, and the first-run setup starts.
- Given an operator suspends organisation A, when a person or agent in A tries to sign in or call MCP, then they are refused, and when A is reactivated, then all its data is unchanged.
- Given an operator opens an item in A for support with a reason, when A's Admin views the access log, then the operator, time, item and reason are listed.

## Non-functional requirements

| ID | Requirement | Measure | Source |
|---|---|---|---|
| NFR1 | New or changed content in a connected source becomes a proposal quickly | 95% of proposals appear within 5 minutes of the content being saved in the source | Q6 |
| NFR2 | Answers through MCP, Slack and Teams are quick | 95% of answers return within 5 seconds | intent-statement (everyday use), assumption |
| NFR3 | The 3D map stays usable | At least 30 frames per second on a standard desktop browser with 10,000 items; list view loads in under 2 seconds | rough mockups, assumption |
| NFR4 | Sized for small organisations, ready to grow | Runs for an organisation of 100 people on one host; the web and API services hold no local state, so a second copy can run alongside without code changes | Q5 |
| NFR5 | Security | All traffic encrypted in transit; secrets read from the environment or a secret store, never from the repository; role checks enforced on the server for every request | constraint-register, project rules |
| NFR6 | Privacy | Raw source content visible only to Admins by default; logs never contain item or source content | Q8 |
| NFR7 | Accessibility | Web app meets WCAG 2.1 AA; every map function is available in the list or side panel | rough mockups Q6, Q10 |
| NFR8 | Responsive | Web app works on screens from 320 px wide to large desktop | rough mockups Q5 |
| NFR9 | Accountability | History cannot be edited or deleted by any role through the product | intent-statement, Q9 |
| NFR10 | Reliability | No approved change is lost if a service stops mid-write; a failing connection or AI model does not stop approvals, browsing or answering from approved knowledge | corner checklist |
| NFR11 | Quality | Tests written first; at least 80% line coverage; CI runs tests on every change and a failure blocks the merge | team-practices |
| NFR12 | Portability | All parts run as containers; no dependency on one cloud provider | constraint-register TC-2 |
| NFR13 | Observability | Each service has a health check; error rate, sync status per connection and proposal latency are measurable | team-practices (done means healthy) |
| NFR14 | Organisation isolation | Every table holding an organisation's data has PostgreSQL row-level security keyed on the organisation; automated tests prove that for every API route, MCP tool, search, job type and export, a caller in one organisation can neither read nor change another organisation's data | Q11 |
| NFR15 | Data location | All hosted organisations' data, including backups, is stored in one hosting region, named publicly | Q15 |

## Constraints

- Open source; self-hosted as containers with one organisation per installation, and a hosted multi-organisation service from the same images. (constraint-register; Q11, Q12)
- TypeScript and Rust; GitHub, GitHub Actions and GitHub Container Registry. (team-practices)
- Pluggable AI models: hosted or self-run. (constraint-register)
- Simple roles only; no fine-grained permissions. (intent-statement)
- Project rules: NEVER commit secrets, keys or real organisation content; NEVER commit straight to main. (project rules)

## Assumptions

| ID | Assumption | Reason |
|---|---|---|
| A1 | "Fairly quick, like raising a PR" means within 5 minutes for 95% of proposals (NFR1) | A testable threshold is required; 5 minutes matches "a few minutes" |
| A2 | Answer and map performance targets (NFR2, NFR3) are reasonable defaults, not stated by you | Inception requires measurable targets |
| A3 | Re-confirming an unchanged item resets its review date (FR10.4) | Owners need a quick way to say "still true" without a fake edit |
| A4 | Contributors, Approvers and Admins can be owners; Readers cannot (FR11.4) | An owner must be able to propose; follows the role model you left to me |
| A5 | Metric targets from the intent statement stay unset for this MVP | You said they are not important at this stage |
| A6 | ChatGPT projects automated access is unconfirmed; file import is the fallback (FR5.5) | Feasibility hypothesis |
| A7 | Signing in names the organisation (for example by its own address or a name entered first) (FR14.2). Since 2026-11-30 an email has an account in only one organisation; third parties use a distinct address per organisation | Needed for "one account per organisation" (Q14) |
| A8 | Each hosted organisation has the same size target as NFR4 (100 people); the hosted service's total capacity target is set before the hosted service launches | Not stated; see Open questions |

## Out of scope

- Fine-grained permissions beyond the four roles. (intent-statement)
- Payment, plans or billing inside the product; hosted contracts are handled outside it. (Q16)
- A choice of hosting region per organisation; an organisation needing another region self-hosts. (Q15)
- One account across several organisations. (Q14)
- Fixed success-metric targets. (scope-document)
- Live activity animation of the map ("neurons firing"); deprioritised. (rough mockups Q9)

## Open questions

- Which parts are written in Rust. (team-practices) To settle in design.
- Whether GitHub branch protection enforces "never commit straight to main". (practices evidence)
- The exact rules behind the risk level (FR4.2) are set in functional design.
- The hosted service's total capacity (how many organisations and people on one copy) before it launches (A8).
- Whether an operator's support access needs the organisation Admin's consent first, or only logging (FR14.5).
- Which hosting region the hosted service uses (NFR15).

## Change log

- 2026-11-30: FR1.5 and FR1.6 (contexts, approval rules, temporary contexts) and FR3.7 and FR3.8 (proposal support, weight, and the context review loop) added from `construction/u3-knowledge-graph/functional-design/functional-design-questions.md` (Q3 to Q6 and the requested-changes feedback). U3 stores contexts, rules and temporary-context data; U6 builds support, weight and the review loop; U4 and U7 build the scheduled temporary-context check; U19 shows them.
- 2026-11-30: FR14.2 changed: an email address has an account in at most one organisation on the whole service; third parties are invited with a distinct address per organisation (for example name+hostorg@domain). Decided in `construction/u2-identity-admin/nfr-requirements/nfr-requirements-questions.md` Q3. US7.3 AC7.3.1 updated to match.
- 2026-11-26: hosted multi-organisation service added (FR14, FR11.6, NFR14, NFR15; FR12, FR13.1, FR13.2 and Constraints updated; "one shared hosted service for many organisations" removed from Out of scope). Decided during U1 Infrastructure Design (`construction/u1-walking-skeleton/infrastructure-design/infrastructure-design-questions.md` Q1, Q2) and detailed in Q11 to Q17 here.
