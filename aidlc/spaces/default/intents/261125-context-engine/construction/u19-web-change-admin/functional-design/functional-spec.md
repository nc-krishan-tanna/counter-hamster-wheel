# Functional Spec: U19 u19-web-change-admin

U19 is a `ui` unit, so it writes no `entities.md` or `rules.md`. This file specifies the screens' workflows and state changes; the business rules behind them belong to the units that own the API (U2, U4, U5, U6, U7, U8, U13, U14), and U19 only presents them. Components, props, validation and API calls are in `frontend-components.md`.

Stories implemented (from `inception/user-stories/stories.md`): US1.1, US1.2, US1.3, US1.4, US1.5, US1.9, US2.1, US2.2, US2.3, US2.4, US2.7, US2.8, US2.9, US2.10, US2.13, US3.10, US5.1, US6.1, US6.2, US6.3, US6.4, US6.5, US6.6, US6.7, US7.2, US7.3, US7.4, US7.5, US7.7.

## Decisions from the questions

| Question | Answer | Effect |
|---|---|---|
| Q1 App shell | A | U19 builds the whole shell (top bar, navigation, theme switch, notifications bell, account menu). U18 later adds Map, List, My items and Ask into it. [Q1] |
| Q2 Size | A | U19 stays one unit with one pull request. The work is committed in three steps on the branch so it can be reviewed in parts: (1) shell, Reviews, Editor; (2) Settings, notifications, first run, sign-in; (3) hosted screens. [Q2] |
| Q3 Unsaved text | B | Server drafts only. The editor saves a draft about 2 seconds after typing pauses; nothing is kept on the device. At most the last 2 seconds of typing can be lost when a session expires. [Q3] |
| Q4 Usability sessions | A | The sessions with non-technical colleagues run after the unit is built; what they struggle with is fixed or logged as follow-up work. The checkpoint does not wait for them. [Q4] |

## Screens and where they live

The web app keeps one page served at the organisation's own address and moves from U1's address-fragment routing to path routing (for example `/reviews/<proposalId>`). Hosted-only screens appear only when `GET /organisation/public` reports the hosted install (new `hosted` field, see Contract changes).

| Screen | Path | Who sees it | Stories |
|---|---|---|---|
| Shell (all screens) | — | Signed-in people | US3.10 |
| S4 Reviews and proposal detail | `/reviews`, `/reviews/<proposalId>` | Signed-in people | US2.3, US2.4, US2.7, US2.8, US2.9, US2.10, US2.13 |
| S5 Editor | `/items/new`, `/items/<itemId>/edit`, `/drafts/<draftId>` | Contributor and above | US2.1, US2.2, US5.1, US6.1 (AC6.1.3) |
| S9 Settings | `/settings/<tab>` | Admins | US1.1 to US1.5, US1.9, US6.3 to US6.6, US7.7 |
| S11 Notification settings | `/account/notifications` | Signed-in people | (US5.2, US2.7 notices) |
| S12 First-run setup | `/setup` | First Admin | US6.7 |
| Sign-in (S15 on hosted) | `/sign-in` | Everyone signed out | US6.1, US6.2, US7.3 |
| S14 Sign up | `/signup` at the bare service address | Hosted only | US7.2 |
| S16 Organisation suspended | replaces every screen | Everyone in a suspended organisation | US7.4 |
| S17 Support access log | `/settings/support-access` | Admins, hosted only | US7.5 |
| S18 Operator console | the operator address (`operator.<service address>`), page paths other than `/operator/*` (which the operator API uses) | Operators, hosted only | US7.4, US7.5 |

U1's hash links (`#/items/<id>`, `#/proposals/<id>`, `#/signin`) are redirected on load to the matching paths (`/items/<id>`, `/reviews/<id>`, `/sign-in`), so links already shared still work; U1's web tests and the end-to-end tests that use hash links are updated to paths in this unit.

Until U18 is built, the shell's Map, List and My items entries open U1's existing item list and item pages, and Ask is hidden.

## Workflows

### WF1 Starting the app

1. Load `GET /organisation/public`.
   - `not-found` (no organisation at this address): load `GET /signup` (new). If it answers, this is the hosted service's bare address: show S14 (WF8). If it is `not-found` too, show "There is no organisation at this address" with a link to the service's own address when known.
   - status suspended: show S16 and stop.
   - `setupOpen` true (self-hosted, no Admin yet): show S12 from step 1 (create the first Admin) and stop; no session is needed.
2. Load the session. Without one, show sign-in (WF2), keeping the path the person asked for.
3. Load `GET /me`. Show the shell; Settings appears for Admins only; Propose and New item appear for Contributors and above.
4. If first-run setup is not finished for this organisation (`setupCompletedAt` empty), an Admin is taken to S12 at the step they left (AC6.7.3: it never shows once finished). Organisations that existed before U19 are marked finished by U19's migration, so no existing Admin is sent to S12.
5. Narrow screens (below 768 px) collapse the navigation into the menu button; home is the list, not the map (AC3.10.1).

### WF2 Signing in (S15)

1. The heading names the organisation from `/organisation/public`.
2. The person picks Google, Microsoft, or email and password (through the authentication library U2 uses; no password handling in our code, AC6.2.2).
3. Success returns them to the path they asked for (Google and Microsoft sign-in get it as their return address, so a redirect lands back on the same path). A refused sign-in shows the server's reason in text: no account here (never naming another organisation, AC7.3.1), outside the organisation (AC6.1.2), or temporarily blocked after repeated wrong passwords (AC6.2.3).
4. Session expiry mid-work (AC6.1.3). Sessions last 7 days and are renewed by use (U2's settings), so expiry mid-edit is rare; when a request is refused as signed out:
   - The current screen and everything typed stay in memory; nothing is thrown away and leaving the page asks for confirmation.
   - A banner says "Your session ended. Sign in again to keep working; your changes are still here" with Sign in again, which opens the sign-in page in a new tab (Google, Microsoft or email all work there, since they share the browser's session cookie). That tab closes itself after sign-in.
   - The original tab notices the new session (on focus, and every 5 seconds while the banner shows), then repeats the refused request once. In the editor that is the draft save, so the text is saved to the server. Nothing is written to the device.

### WF3 Reviews inbox and proposal detail (S4)

1. The inbox loads `GET /proposals` with the filter Waiting for me (the default, `mine=true`), Raised by me (`proposer=me`, new, see Contract changes), or All. Each row shows risk (the stored assessment's `riskLevel`, or "Assessing" while it is null), title (the item's title, or the proposed title for a new item), origin (person, extraction, AI agent, AC2.3.3) and age (created time). Empty: "Nothing waiting for you." (AC2.3.2).
2. Opening a proposal loads `GET /proposals/{id}` (keeping its ETag). Its stored assessment comes with it (U6 runs it as a job when the proposal is raised); while it is still null the panel shows "Assessing impact…" and reloads after a few seconds. U19 never calls `POST /assessments` for a proposal that already exists, so opening proposals never uses up the assessment limit.
3. The detail shows before and after, the source excerpt (full raw content only for Admins, AC6.5.1), the reason, the parties with who has approved, and the impact panel: risk level and reasons, contradictions with a link to each conflicting item, directly affected items and items one link further (AC2.9.1, AC2.9.2, AC2.10.1, AC2.10.3). When the assessment fails the panel says "Impact assessment unavailable right now" and still lists the directly linked items (AC2.9.3).
4. Out of date: a banner says the item changed after the proposal was raised, with Compare versions; the person must pick which version wins before Approve can be submitted (AC2.8.1, AC2.8.3).
5. Deciding: Approve, Request changes or Reject. A reason is required for Request changes and Reject, checked before sending (AC2.4.2). Reject asks for confirmation. The decision is sent to `POST /proposals/{id}/decisions` with the ETag.
6. Server answers: approved, partly approved (waits for other owners), already decided (banner "Already decided by <name>", form disabled, AC2.8.2), forbidden (not an owner and not an Admin, AC2.4.4), validation failed (field named).
7. Admin override: an Admin viewing a proposal that waits on another owner sees Decide as Admin (override), which needs a reason and a confirmation naming the owner who will be told (AC2.7.1 to AC2.7.3).
8. Withdraw: on Raised by me, each undecided proposal has Withdraw, with a confirmation; decided ones and other people's have none, and the server refuses them anyway (AC2.13.1 to AC2.13.3).
9. Changes requested or out of date: the proposer sees the comment and Revise, which opens the editor on the proposal (WF4, revise mode).

### WF4 Editing (S5)

Three modes: new item, change to an item, and revise a proposal (changes requested or out of date). Drafts carry the form in every mode. In revise mode the draft carries the proposal's id (`proposalId`, a new optional `DraftInput` field, see Contract changes), so a reopened draft is still known to be a revision, and `POST /drafts/{id}/submission` of such a draft replaces that proposal's changes (the `PUT /proposals/{id}` path, rebasing it) instead of raising a new one.

1. New item: empty form with Type, Owner, Review every N days (empty means the organisation's default, AC5.1.2), Title, the type's fields from `GET /item-types`, and Why. Changing an item: the form starts from the item's current version, and Why is required (AC2.2.2). Readers never see the editor; a direct visit shows "You can read but not propose changes" (AC2.2.3, AC1.5.3 for uploads).
2. Typing @ opens a list of matching items from `GET /query/search`; choosing one inserts a mention and adds a link. The Owner field picks a person or group from `GET /directory?q=` (new, see Contract changes); a Reader cannot be picked as an owner and the list says why (AC6.3.2).
3. Suggested links come from the assessment's affected items; each is a checkbox the person ticks or unticks.
4. Impact preview: about 3 seconds after typing pauses, and only when the title, content, type or links changed since the last preview, `POST /assessments` runs; it shows risk and the number of items affected. When refused for the rate limit, no new preview is asked for until the `Retry-After` time passes, and the last preview stays shown, marked "May be out of date". When it fails, the preview says "Impact preview unavailable" and editing carries on.
5. Draft saving [Q3]: about 2 seconds after typing pauses, the form is saved to `POST /drafts` (first time) or `PUT /drafts/{id}`, showing "Saving…" then "Draft saved hh:mm". A failed save shows "Not saved yet" and retries on the next pause. A session expiry goes through WF2 step 4, which keeps the text and saves it once the person is signed in again.
6. Leaving with unsaved changes asks for confirmation.
7. Submit: required fields are checked first (Title, Type, Why for a change); missing ones are named under each field, focus moves to the first, and the text is kept (AC2.1.2). Submit sends `POST /drafts/{id}/submission` in every mode. Success opens the new proposal (S4) with the note that nothing is live until approved (AC2.1.1). A refusal shows the server's reason and the draft stays (for example a Reader made owner, AC6.3.2).
8. A blank owner is allowed and the proposal shows "will be unowned" (AC2.1.3).

### WF5 Settings (S9, S17), Admins only

Tabs: Connections, People and roles, Privacy, AI model, Brand, Background jobs, and Support access (hosted only). On narrow screens the tabs become a dropdown.

- **Connections** (`GET /connections`): each connection shown as Connected (`health` ok), Waiting for first sync, Failed (`health` failed, with `lastError.message` and the last good `lastSyncAt`), Disabled (`state` disabled), or Import only (a kind that takes exports and has no automatic access); last sync time (AC1.9.1, AC1.9.2). Add opens a form per kind (`GET /connector-kinds`); credentials are tested by the server first and a refusal shows the reason with nothing stored (AC1.1.3). Edit chooses scopes from `scope-options` (AC1.1.2, AC1.2.2, AC1.3.1). Reconnect replaces credentials. Sync now, Disable and Remove (confirmation, final). The ChatGPT connection offers Upload export and shows each import's report: parts imported and what was refused (AC1.4.2, AC1.4.3). The banner for connections failing over an hour is shown here and in the shell (AC1.9.3).
- **Uploads** (in the shell's New menu for Contributors): choose a file; the upload shows processing, then current or unreadable with the reason (AC1.5.1, AC1.5.2).
- **People and roles** (`GET /users`, `/invitations`, `/groups`): invite by email and role; change role (takes effect on the person's next request, AC6.3.3); deactivate, with the confirmation naming how many items and waiting proposals become unowned, from `GET /users/{id}/ownership` (new, see Contract changes); resend or cancel invitations; groups.
- **Privacy** (`GET/PUT /settings/organisation`): regulation and security-classification presets; choosing one shows the settings it implies before saving (AC6.4.1); sensitive-content handling with the default "keep raw content, Admins only" (AC6.5.1, AC6.5.2); the hosting region on the hosted service (AC7.7.1); a link to the Admin activity record, where preset changes are listed (AC6.4.3).
- **AI model** (`/settings/ai-model`): hosted provider and key, or a self-run endpoint; Save runs the connection test and shows its result and reason (AC6.6.1, AC6.6.2). A saved key is never shown again, only "Key set on <date>" with Replace (AC6.6.3).
- **Brand**: logo upload through `POST /settings/organisation/logo` (new; PNG, SVG or WebP up to 512 KB) which returns the `logoRef` saved with `PUT /settings/organisation`, and the primary colour; a colour that fails contrast is refused with the server's suggestion.
- **Background jobs** (dead letters, contract concern R-04): failed background jobs of this organisation with type, error and time; Retry, and Discard with a required reason. The bolt plan gave these Admin routes to U8 (B5); U8 shipped the in-process JobQueue operations but no `/v1` routes (none are in `api/openapi/v1.yaml`), so U19 adds the routes as well as the screen, listed under "Contract changes".
- **Support access** (S17, hosted only): the read-only log, newest first, cursor-paged; empty state "The service team has not opened any of your knowledge." (AC7.5.1).

### WF6 Notification settings (S11)

A grid of notification kinds against channels. Web app is always on and cannot be switched off. Email is switched per kind through `/notification-preferences`. The Chat column is shown only when the person's chat account is linked; until the API offers chat preferences it shows "Chat notifications follow your chat app's settings" (see Assumptions).

### WF7 First-run setup (S12)

1. Steps: 1 Sign-in, 2 AI model, 3 First connection, 4 Invite people; a step counter and Back, Skip and Continue.
2. Self-hosted: step 1 creates the first Admin through `POST /setup`, then signs them in. Hosted: step 1 is already done by sign-up.
3. Steps 2 to 4 reuse the Settings forms (AI model, Connections, People).
4. Any step can be skipped. Skipping the connection leads to the empty state "Connect a source" (AC6.7.2).
5. Finishing records setup as complete, so the guide never appears again (AC6.7.3). Where it is recorded is in "Contract changes".

### WF8 Hosted sign-up (S14)

1. Only at the bare service address, only when the install is hosted: the app learns it from `GET /signup` (new), which a self-hosted install answers with 404 (no sign-up, AC7.2.3).
2. Organisation name (1 to 120 characters), address (suggested from the name; 3 to 40 characters matching `^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$`, the rule in `inception/contract-design/contract-summary.md` and U2's `validateAddress`, which also refuses reserved names such as `www` and `api` with `address-reserved`), the person's name and work email. The browser checks the same pattern for early feedback; the server's 422 stays the authority. After the organisation is created, the person signs in at the new address with Google, Microsoft, or email and password for that email.
3. Address availability is checked about 300 ms after typing pauses and shown as text ("Available" or "Taken, try acme-ltd").
4. Submit sends `POST /signup`; a taken address is named under the field and nothing is created (AC7.2.2). Success moves to the new address and opens S12 at step 2 (AC7.2.1).

### WF9 Suspended organisation (S16)

Shown instead of sign-in, and to anyone signed in as soon as any request is refused with the suspended code (AC7.4.1). It names the organisation and says knowledge is kept unchanged.

### WF10 Operator console (S18)

1. Separate address (`operator.<service address>`) and sign-in (`operator.yaml`: password and authenticator code in one step); customer accounts cannot reach it.
2. Table of organisations: name, address, people, items, storage used, status as text (AC7.4.3).
3. Suspend and Reactivate open a confirmation naming the organisation; confirm stays disabled until a reason is typed.
4. Open for support asks for a reason first (AC7.5.2), opens a 1-hour read-only session, and shows the organisation's items and history with the banner "Support access: recorded and visible to <organisation>'s Admins".

## State machines

### Proposal detail (as the screen shows it)

```mermaid
stateDiagram-v2
    [*] --> Loading
    Loading --> Waiting: open
    Loading --> Decided: already decided or withdrawn
    Waiting --> PartlyApproved: another owner approved
    Waiting --> OutOfDate: item changed after raising
    PartlyApproved --> OutOfDate: item changed after raising
    OutOfDate --> Waiting: version chosen
    Waiting --> Submitting: decision sent
    PartlyApproved --> Submitting: decision sent
    Submitting --> PartlyApproved: approved, others pending
    Submitting --> Decided: approved by all, or rejected
    Submitting --> ChangesRequested: changes requested
    Submitting --> AlreadyDecided: someone decided first
    Submitting --> Waiting: refused with a reason shown
    Waiting --> Withdrawn: proposer withdraws
    ChangesRequested --> Waiting: proposer revises
    AlreadyDecided --> [*]
    Decided --> [*]
    Withdrawn --> [*]
```

Text fallback: Loading leads to Waiting (or straight to Decided). Waiting can become Partly approved or Out of date; Out of date returns to Waiting once a version is chosen. A sent decision ends as Partly approved, Decided, Changes requested, Already decided, or back to Waiting with the refusal shown. The proposer can withdraw while Waiting; Changes requested returns to Waiting after a revision.

### Editor

```mermaid
stateDiagram-v2
    [*] --> Editing
    Editing --> Mentioning: types @
    Mentioning --> Editing: picks or escapes
    Editing --> SavingDraft: typing pauses 2 s
    SavingDraft --> Editing: saved or not saved
    Editing --> Validating: submit with missing fields
    Validating --> Editing: fields named, text kept
    Editing --> Submitting: submit
    Submitting --> Submitted: proposal created
    Submitting --> Editing: refused, draft kept
    Editing --> SignInDialog: session expired
    SignInDialog --> Editing: signed in again
    Submitted --> [*]
```

Text fallback: the editor moves from Editing to Mentioning and back, to Saving draft and back, to Validating and back, and to Submitting, which ends in Submitted or returns to Editing with the draft kept. A session expiry opens the sign-in dialog and returns to Editing.

### First-run setup

Steps 1 to 4 in order; each step is Done, Skipped or Current; Back moves one step back; finishing marks setup complete and the guide never returns.

## Contract changes (additive)

U19 adds these to the API, as server work inside this unit. Each is written test first (route, role check, organisation separation, the error cases below) before the screen that uses it. `api/openapi/v1.yaml`, `api/openapi/operator.yaml` and `inception/contract-design/contract-summary.md` are updated in this unit, and the API-compatibility check must show additions only. Every route refuses unknown body fields with `422 validation-failed`, answers `401 unauthenticated` without a session, and works on the current organisation only (row-level security and an isolation test for each). Admin-only routes answer `403 forbidden` to anyone else.

| # | Change | Builds on (owner) | Request | Answer | Errors | Why |
|---|---|---|---|---|---|---|
| CC1 | `GET /dead-letters` (Admin) | JobQueue `deadLetters` (U1); R-04 gave the routes to U8, which did not ship them | query `type?`, `cursor?`, `limit?` | `{ deadLetters: [{ deadLetterId, type, error, attempts, failedAt }], nextCursor }`; never the job payload | — | R-04 |
| CC2 | `POST /dead-letters/{id}/retry` (Admin) | JobQueue `retryDeadLetter` | none | `202 {}`; recorded in the Admin activity record | `404` unknown or another organisation's | R-04 |
| CC3 | `POST /dead-letters/{id}/discard` (Admin) | JobQueue `discardDeadLetter` | `{ reason }` 1 to 500 characters | `204`; recorded in the Admin activity record | `404`; `422 reason-required` | R-04 |
| CC4 | `proposer=me` on `GET /proposals` | U6 | query `proposer` = `me` only | as today | `422` for any other value | S4 Raised by me, Withdraw |
| CC5 | `GET /directory` (Contributor and above, people only) | U2 users and groups | query `q` 1 to 100 characters | `{ entries: [{ kind: person \| group, id, name, canOwn }] }`, at most 20, active only, no emails | `422` blank `q`; `403` Reader or service account | Owner picker, AC6.3.2 |
| CC6 | `GET /users/{id}/ownership` (Admin) | U3 items, U6 proposals | none | `{ itemCount, items: [{ itemId, title }] (first 20), waitingProposalCount }` | `404` unknown person | Deactivate confirmation |
| CC7 | `POST /settings/organisation/logo` (Admin) | U2 settings, U8 object store | multipart, one part `file`: PNG, WebP or SVG, at most 512 KB; SVG is sanitised by an established SVG sanitiser and refused when it cannot be | `201 { logoRef }`, saved with `PUT /settings/organisation` | `413` too large; `422 validation-failed` wrong type or unsafe SVG; `503` object store down | Brand tab |
| CC8 | `setupCompletedAt` (time or null) and `setupStep` (1 to 4) on `GET/PUT /settings/organisation` (Admin may set) | U2 settings | `{ setupStep?, setupCompleted?: true }` | the settings with both fields | `422` step outside 1 to 4 | AC6.7.3 |
| CC9 | `hosted` and `setupOpen` on `GET /organisation/public` | U2 | — | `{ name, status, hosted, setupOpen }` | — | Start-up and sign-in (WF1) |
| CC10 | `GET /signup` (hosted, bare service address only, no session) | U2 sign-up | — | `{ serviceAddress }` | `404` self-hosted or any organisation's address | S14 knows it is at the sign-up address |
| CC11 | `GET /signup/address-availability` (hosted, bare address, no session) | U2 sign-up | query `address` | `{ available, suggestion? }`; a reserved name answers `available: false`; nothing about the organisation holding an address is returned | `422` address not matching the sign-up pattern; `429` past 60 a minute per client address; `404` self-hosted | S14 as-you-type check |
| CC12 | `GET /invitations` (Admin) | U2 invitations | `cursor?`, `limit?` | `{ invitations: [{ invitationId, email, role, sentAt, expiresAt }], nextCursor }`, pending only | — | People and roles |
| CC13 | `proposalId` (optional) on `DraftInput`; submitting such a draft revises that proposal | U6 drafts and revise | `proposalId` of an open proposal the caller raised, in changes-requested or out-of-date | the revised proposal | `404` not the caller's proposal; `409` proposal no longer revisable (draft kept) | Revise mode (WF4) |
| CC14 | `storageBytes` on operator `GET /organisations` | U2 operator API, U8 object store | — | adds `storageBytes` (database and stored files, measured daily) | — | AC7.4.3 |

The contract summary already places sign-up at the bare service address; CC10 and CC11 are two more read-only operations there.

**Migration:** one forward-only migration adds the CC8 columns and sets `setupCompletedAt` to the migration time for every organisation that already has an Admin, so no existing Admin is sent to first-run setup. New organisations start with it empty (hosted sign-up, self-hosted setup).

## Deployment change

Path routing needs the web server to answer every page path with the app: in `deploy/caddy-routes.caddy` and the operator block of `deploy/Caddyfile.hosted`, the static `handle` falls back to `index.html` for paths with no file (`try_files {path} /index.html`). API paths (`/v1/*`, `/mcp`, `/api/auth/*`, and `/operator/*` with `/api/operator-auth/*` at the operator address) keep going to the api first, so the fallback never hides an API 404. The operator console's pages therefore use paths outside `/operator/*`.

## Narrow screens (US3.10)

Every U19 screen works at 320 px with no sideways scrolling (AC3.10.3): two columns stack (on S4 the Impact panel comes above Before and after), tables become stacked cards, tabs become a dropdown, and the editor's side panel moves below the form.

## Sources

- Initial description: `<record>/project-description.json` [desc].
- `inception/units-generation/unit-of-work.md` (U19), `unit-of-work-story-map.md`, `inception/delivery-planning/bolt-plan.md` (B10, R-04).
- `inception/user-stories/stories.md` (the stories listed above).
- `inception/requirements-analysis/requirements.md` (NFR7, NFR8).
- `inception/refined-mockups/mockups.md`, `interaction-spec.md`, `design-system-mapping.md`.
- `inception/domain-design/components.md`.
- `inception/contract-design/contract-summary.md` (C1, C7 JobQueue), `api/openapi/v1.yaml`, `api/openapi/operator.yaml`.
- Answers Q1 to Q4 in `functional-design-questions.md` [Q1] [Q2] [Q3] [Q4].

## Assumptions & Open Questions

- [assumption] Notification preferences cover email only today; the Chat column in S11 shows a fixed note until a chat-preference API exists. Logged as follow-up, not built here.
- Desktop map with side panel (AC3.10.2) and the map banner (AC1.9.3 on the map) are U18's; U19 shows the banner in the shell and Settings.
