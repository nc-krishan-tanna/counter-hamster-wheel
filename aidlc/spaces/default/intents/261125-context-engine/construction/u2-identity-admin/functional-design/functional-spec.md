# Functional Specification — U2 identity, admin and organisations

The behaviour of U2: the workflows people, agents and operators follow, and the lifecycle of its entities. This file is the source of truth for workflows and state transitions. Data shapes are in `entities.md` and decision logic in `rules.md`; the diagram and rules table below are derived from them.

**Stories this Unit implements** (`inception/user-stories/stories.md`, mapped in `inception/units-generation/unit-of-work-story-map.md`): US4.6, US5.5, US6.1 to US6.5, US7.1 to US7.7. U2 delivers the rules and the API; the screens for them are U19's, the chat replies U16's, item unowning U3's and proposal rerouting U6's.

**Answers** (`functional-design-questions.md`, summary confirmed): invitation-only joining (Q1); groups carry a role (Q2); presets set content handling and turn on personal-data requests (Q3); support access is logged and Admins are notified (Q4); the first visitor to a new self-hosted install becomes Admin (Q5); operators use a password and an authenticator-app code (Q6).

## Interface U2 provides inside `api` (contract C7, `Access`)

U1 created the first, seeded version of this interface; U2 completes it. Every other unit in `api` uses only these operations. The first four are C7's operations with C7's signatures, unchanged. The last four are additive operations U2 adds; under the contract ownership rules an additive change to an in-process interface is owned by its provider, and they are recorded as an additive note under C7 in `inception/contract-design/contract-summary.md` so every consumer sees them.

| Operation | In C7 | Input | Result | Used by | Rules |
|---|---|---|---|---|---|
| organisation | yes | the request's address and credential | organisation id, or not-found, or suspended; sets the organisation on the database connection | every unit in `api` | BR6.3, BR6.5, BR7.1 |
| check | yes | principal, action, resource | allow, or deny with a reason | every unit in `api` | BR2.1, BR2.2, BR2.3 |
| approvers | yes | none | ids of active people whose effective role is Approver or Admin | U6, U7 | BR2.6 |
| resolveChatIdentity | yes | platform, externalUserId (in the organisation already set on the request) | a user id, or none | `api` request handling for the chatbot | BR4.3, BR4.4 |
| organisationForChatWorkspace | added | platform, externalWorkspaceId (system role only) | organisation id, or none | `api` on the internal address, to check `X-Organisation-Id` from the chatbot | BR4.5, BR6.3 |
| recordChatIdentity | added | platform, externalUserId, email (in the organisation already set) | the link, created or refreshed | `api` when the chatbot sends a fresh email | BR4.6 |
| canOwn | added | owner entry (person or group) | allow, or deny "raise their role first" | U3, U6 | BR2.4 |
| activeOrganisations | added | none (system role only) | ids of active organisations | the scheduler (U1 job runner, U7, U8) | BR6.7 |

`organisationForChatWorkspace` and `activeOrganisations` are the only operations that run under the privileged system role, as the contract summary allows for Tenancy's cross-organisation lookups.

## Workflows

### W1 Invite a person and accept the invitation (US6.2, US6.3, US7.3)

1. An Admin enters an email and a role. Not an Admin: refused (BR3.1).
2. If the email already has an active account here: refused as a conflict. If it has an account or a pending invitation in any other organisation: refused with the same conflict message, never saying where (BR1.6; checked by Tenancy under the system role, since another organisation's rows are invisible). If a pending invitation exists here, it is replaced (one pending invitation per email). A third party working with several organisations is invited with a distinct address in each, for example name+hostorg@domain.
3. The invitation is saved as pending with a 7-day expiry, the action is recorded (BR5.6), and an invitation email with a link to the organisation's address is sent.
4. The person opens the link at the organisation's address and chooses Google, Microsoft or email and password.
5. Password: the library verifies the email and sets the password (BR1.4). Google or Microsoft: the provider must return the invited email, verified.
6. If the invitation is still pending and unexpired, the account is created with the invited role, the invitation becomes accepted, and the person is signed in (BR1.2).
7. Expired or cancelled: the person is told to ask an Admin for a new invitation; no account is created.

An Admin can resend (new 7-day expiry) or cancel a pending invitation at any time.

### W2 Sign in (US6.1, US6.2, US7.3)

1. The person opens their organisation's address. A suspended organisation shows the suspended notice and goes no further (BR7.1).
2. They sign in with Google, Microsoft or email and password through the authentication library (BR1.1).
3. If the email has no active account and no pending invitation in this organisation: refused with the same message in every case (BR1.3). An email has an account in at most one organisation (BR1.6). Google and Microsoft return the person's main address, so someone invited with a "+tag" address signs in with email and password.
4. Password only: 5 wrong passwords within 15 minutes block password sign-in for 15 minutes (BR1.5). Single sign-on is not blocked.
5. On success, a session for this account and this organisation starts. The session carries no role; the role is read on each request (BR3.3).
6. When a session expires mid-edit, the next request is answered "unauthenticated"; the web app keeps the unsaved text and resubmits after sign-in (U19, AC6.1.3).

### W3 Every request: organisation, identity, role (US7.1, US6.3, US4.6)

1. Resolve the organisation from the address (or, on the internal address with a system credential, from `X-Organisation-Id`). Unknown: "not-found". Suspended: "organisation-suspended", before authentication (BR6.3, BR7.1).
2. Identify the caller: a session, a service-account token, or a system credential acting for a chat identity (`X-Acting-Chat-Identity`, BR4.3).
3. The credential's organisation must be the request's organisation, or the answer is "not-found" (BR6.5). A deactivated person or service account: "unauthenticated".
4. Set the organisation on the database connection; from here row-level security limits every query to it (BR6.4).
5. Work out the effective role: a person's own role and the roles of their groups, highest wins (BR2.2); a service account's own role.
6. Check the action against the role before any data is read or changed (BR2.1, BR2.3). Denied: "forbidden".

### W4 Change a person's role, or manage groups (US6.3)

1. An Admin changes a person's role, or creates, renames, deletes or changes the role or members of a group (BR2.7).
2. Refused if it would leave no active person whose own role is Admin (BR3.2), if an added member is not an active person here (BR2.5), if it would remove a group's last member, or if it deletes a group that owns a current item (BR2.7).
3. The change and its record are saved together (BR5.6).
4. It applies from the person's next request (BR3.3). Ownership already given is not changed; a new owner entry is checked with `canOwn` (BR2.4).

### W5 Deactivate a person (US5.5, US4.6)

1. An Admin deactivates a person. Refused for the last active Admin (BR3.2).
2. In one transaction: status becomes deactivated, their sessions end, the action is recorded, and a `user.deactivated` job is enqueued (BR3.4, BR3.5).
3. From the next request, everything from them or their chat identity is refused.
4. U3 consumes the event and marks their items unowned, notifying approvers; U6 moves their waiting proposals to approvers (contract C3).
5. An Admin may reactivate them later; their role and groups are as they were, and items stay unowned until an owner is set through a proposal.

### W6 Personal-data export and erasure (US6.4)

1. Available only while personal-data requests are on (BR5.4), only to Admins.
2. Export: produce the person's account details, roles, groups, chat identities, the invitations sent to their email, the Admin activity entries about them, and the ids of items, proposals and decisions that name them; record the export (BR3.6).
3. Erasure: only for a deactivated person. In one transaction, clear every place U2 holds their name or email: User display name and email, the authentication library's credentials and sessions, the email on every invitation sent to them, and their chat identity links (deleted). Keep the id, set erasedAt and record it (BR3.7). Admin activity entries never hold a name or email (BR5.6), and other units refer to people by id only, so nothing else needs clearing.
4. History is not changed. Wherever history names an erased person, it shows "former member". Item content is not changed; an owner proposes a change if it names them.

### W7 Service accounts (US7.1, US4.6 for agents)

1. An Admin creates a service account with a name and the Reader or Contributor role (BR4.1).
2. The token is shown once in the response; only its verifier is kept (BR4.2). The action is recorded.
3. The agent calls MCP or the API with the token at its organisation's address; W3 applies.
4. An Admin revokes it; the token stops working on its next use.

Each organisation also has one extraction service account (Contributor), created with the organisation (BR6.2) and used by the worker.

### W8 Chat workspaces and chat users (US4.6)

1. An Admin links a Slack or Teams workspace. Already linked to another organisation: refused without naming it (BR4.5).
2. A chat user asks a question. The chat assistant calls `api` on the internal address with its system credential, `X-Organisation-Id` and `X-Acting-Chat-Identity` (contract C1). `api` checks with `organisationForChatWorkspace` that the workspace is linked to that organisation; not linked, or suspended: no knowledge (contract C6).
3. If the chat assistant has no record of this user, or its record is more than 24 hours old, it first reads the user's work email from the chat platform and sends it; `api` records it with `recordChatIdentity` (BR4.6). The platform gives no email: no link, step 4 answers "forbidden".
4. `resolveChatIdentity` matches the link's email to an active account in the organisation at this request (BR4.3). Match: the question runs as that person, with their effective role. No match, or a deactivated account: "forbidden"; the reply says they need an invitation (BR4.4).

### W9 Organisation settings (US6.4, US6.5)

1. An Admin opens settings. Members may read the branding and default review period only (BR5.7).
2. Choosing a preset fills in the settings it implies (BR5.1) and shows them; the Admin may change any of them before or after saving.
3. On save: a brand colour that fails contrast in either theme is refused (BR5.5); otherwise the settings and their record are saved together (BR5.6).
4. A changed sensitive-content policy applies to content extracted after the change (BR5.3, enforced by U8).

### W10 Hosted sign-up (US7.2)

1. A visitor opens the bare service address. On a self-hosted install there is no sign-up page (BR6.8).
2. They enter the organisation name, address, their name and email.
3. The address is checked (BR6.1). Taken or reserved: they are asked for another; nothing is created.
4. In one transaction: the organisation, its default settings (BR5.2), its first Admin account and its extraction service account are created (BR6.2).
5. The visitor verifies their email, signs in at the new address and first-run setup starts (FR13.2).

### W11 Self-hosted first run (US7.6)

1. A new self-hosted install creates its single organisation and default settings at first start.
2. While no person's own role is Admin, opening the install shows first-run setup; the first person to complete it becomes Admin. The claim is one transaction that locks the organisation, so if two people complete it at once exactly one becomes Admin and the other is refused (BR6.9).
3. Once an Admin exists, first-run setup is gone; everyone else joins by invitation (W1).

### W12 Suspend and reactivate an organisation (US7.4)

1. An operator chooses an organisation in the console (BR7.3) and gives a reason (BR7.2).
2. Suspend: status becomes suspended and the change is recorded. From the next request, its people and agents are refused and its jobs complete without work (BR7.1). No data is changed.
3. Reactivate: status becomes active and the change is recorded; everything is as it was.
4. Repeating either changes nothing and records nothing.

### W13 Operator sign-in and support access (US7.5)

1. An operator signs in at the operator console's address with password and authenticator-app code (BR7.8).
2. They open a support session for an organisation with a reason; no reason: refused (BR7.4). In the same transaction every active Admin of that organisation is notified through `Notify`, with the support session as the subject; the notice reads the operator's name and reason from it (BR7.7).
3. Each search, item or history read goes through Tenancy's support interface: it checks the operator and the session under the system role, then sets the session's organisation on the database connection and runs read-only, so row-level security applies. It writes a support log entry in that organisation before the data is returned (BR7.5). The session ends after 1 hour.
4. The organisation's Admins read the log on their settings page; nobody can change or delete it (BR7.6).

## State machines

```mermaid
stateDiagram-v2
    state "User" as U {
        [*] --> active: invitation accepted / sign-up / first run
        active --> deactivated: Admin deactivates (not last Admin)
        deactivated --> active: Admin reactivates
        deactivated --> erased: Admin erases (personal-data requests on)
    }
    state "Invitation" as I {
        [*] --> pending: Admin invites
        pending --> pending: Admin resends (new expiry)
        pending --> accepted: person accepts before expiry
        pending --> cancelled: Admin cancels
        pending --> expired: 7 days pass
    }
    state "Organisation" as O {
        [*] --> active: sign-up or self-hosted first start
        active --> suspended: operator suspends with reason
        suspended --> active: operator reactivates with reason
    }
    state "ServiceAccount" as S {
        [*] --> sa_active: Admin creates / organisation created
        sa_active --> sa_deactivated: Admin revokes
    }
    state "Group" as G {
        [*] --> g_exists: Admin creates with at least one member
        g_exists --> g_exists: Admin renames, changes role or members (never empty)
        g_exists --> [*]: Admin deletes (not while it owns a current item)
    }
    state "SupportSession" as SS {
        [*] --> open: operator opens with reason
        open --> ended: 1 hour passes
    }
```

<!-- Text fallback: User: active after an accepted invitation, sign-up or first run; an Admin can deactivate (never the last Admin) and reactivate; a deactivated person can be erased when personal-data requests are on, which is final. Invitation: pending when sent; a resend keeps it pending with a new expiry; it ends accepted, cancelled, or expired after 7 days. Organisation: active from creation; operators move it between active and suspended, each with a reason. ServiceAccount: active from creation until an Admin revokes it. Group: exists from creation with at least one member; an Admin can rename it or change its role or members but never empty it, and deletes it only when it owns no current item. SupportSession: open from when an operator opens it with a reason until 1 hour later. -->

| Entity | From | To | Trigger | Rule |
|---|---|---|---|---|
| User | active | deactivated | Admin deactivates | BR3.2, BR3.4, BR3.5 |
| User | deactivated | active | Admin reactivates | BR3.2 |
| User | deactivated | erased (erasedAt set; final) | Admin erases | BR3.7 |
| Invitation | pending | accepted, cancelled, expired | accept, cancel, 7 days | BR3.1 |
| Organisation | active | suspended | operator, with reason | BR7.2 |
| Organisation | suspended | active | operator, with reason | BR7.2 |
| ServiceAccount | active | deactivated | Admin revokes | BR4.1 |
| Group | exists | deleted | Admin deletes, only when it owns no current item | BR2.7 |
| SupportSession | open | ended | 1 hour | BR7.4 |

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    Organisation ||--o{ User : has
    Organisation ||--|| OrganisationSettings : has
    Organisation ||--o{ Invitation : has
    Organisation ||--o{ Group : has
    Organisation ||--o{ ServiceAccount : has
    Organisation ||--o{ ChatWorkspaceLink : has
    Organisation ||--o{ AdminActivityEntry : records
    Organisation ||--o{ OrganisationStatusChange : records
    Organisation ||--o{ SupportSession : has
    Group }o--o{ User : contains
    ChatWorkspaceLink ||--o{ ChatIdentityLink : has
    User |o--o{ ChatIdentityLink : "matched by email"
    OperatorAccount ||--o{ OrganisationStatusChange : makes
    OperatorAccount ||--o{ SupportSession : opens
    SupportSession ||--o{ SupportAccessEntry : logs
```

<!-- Text fallback: An Organisation has people (User), one OrganisationSettings, invitations, groups, service accounts and chat workspace links, and records Admin activity, status changes and support sessions. Groups contain many people and people can be in many groups. A chat workspace link has many chat identity links, each matched to at most one person. Operator accounts make status changes and open support sessions; each support session logs many support access entries. -->

## Rules summary (derived from `rules.md`)

| Area | Rules |
|---|---|
| Sign-in and accounts | BR1.1 to BR1.6 |
| Roles, groups, permission checks | BR2.1 to BR2.7 |
| People lifecycle, personal data | BR3.1 to BR3.7 |
| Service accounts and chat identities | BR4.1 to BR4.6 |
| Organisation settings | BR5.1 to BR5.8 |
| Organisations and isolation | BR6.1 to BR6.10 |
| Suspension, operators, support access | BR7.1 to BR7.8 |

## Errors

All errors use the C1 problem codes. U2 uses: `unauthenticated`, `forbidden`, `not-found`, `validation-failed`, `conflict`, `rate-limited`, `reason-required`, `organisation-suspended`, `address-taken`, `address-reserved`. No message says whether an email exists in another organisation (BR1.3, BR6.5).

## Left to other units

- Screens for every workflow above: U19. Chat replies: U16. Unowning items on deactivation: U3. Rerouting waiting proposals: U6. Delivering the Admin notice for support sessions: U7 (U2 writes it through `Notify`). Raw-content storage and retention under the policy: U8.
- Backups kept in the same region as the hosted data (AC7.7.2): Infrastructure Design.
