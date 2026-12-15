# Frontend Components: U19 u19-web-change-admin

Workflows and state changes are in `functional-spec.md`. Components come from shadcn/ui on Radix with Tailwind; the editor uses Tiptap (`inception/refined-mockups/design-system-mapping.md`). Behaviour and accessibility follow `inception/refined-mockups/interaction-spec.md` and NFR7 (WCAG 2.1 AA) and NFR8 (320 px).

## Hierarchy

```
App
├── OrganisationGate            (public organisation, suspended check: S16)
│   ├── SuspendedNotice         (S16)
│   ├── SignUpPage              (S14, hosted, bare service address)
│   ├── SignInPage              (S15)
│   └── SessionShell            (signed in)
│       ├── AppShell
│       │   ├── TopBar          (brand, search, Ask slot for U18, Reviews count, theme switch, NotificationBell, AccountMenu)
│       │   ├── NavMenu         (Map, List, My items, Reviews, Settings for Admins; Sheet below 768 px)
│       │   ├── ConnectionBanner(connections failing over an hour, Admins)
│       │   └── SessionEndedBanner (session expired: keeps the screen, signs in in a new tab)
│       ├── ReviewsPage         (S4)
│       │   ├── ReviewFilter
│       │   ├── ProposalList → ProposalRow (RiskBadge, OriginLabel)
│       │   └── ProposalDetail
│       │       ├── PartiesLine
│       │       ├── OutOfDateBanner → VersionCompare (DiffView)
│       │       ├── DiffView, SourceExcerpt, ReasonBlock
│       │       ├── BlastRadiusPanel (RiskBadge, ContradictionList, AffectedList x2)
│       │       └── DecisionForm   (+ OverrideDialog, WithdrawButton, ReviseButton)
│       ├── EditorPage          (S5)
│       │   └── ItemEditor
│       │       ├── MetaFields  (Type, Owner picker, Review period)
│       │       ├── FieldList   (type's fields; RichTextField with MentionPicker)
│       │       ├── WhyField
│       │       ├── SuggestedLinks
│       │       ├── ImpactPreview
│       │       └── DraftStatus + SubmitBar
│       ├── UploadDialog        (from the New menu, Contributors)
│       ├── SettingsPage        (S9, S17; Admins)
│       │   ├── ConnectionsTab  (ConnectionRow, ConnectionForm, ScopePicker, ExportImports)
│       │   ├── PeopleTab       (PeopleTable, InviteForm, InvitationList, GroupsList, DeactivateDialog)
│       │   ├── PrivacyTab      (PresetPicker, SensitiveContentSetting, HostingRegion)
│       │   ├── AiModelTab      (AiModelForm, ConnectionTestResult)
│       │   ├── BrandTab        (LogoUpload, ColourPicker)
│       │   ├── BackgroundJobsTab (DeadLetterTable, DiscardDialog)
│       │   └── SupportAccessTab (SupportAccessLog; hosted)
│       ├── NotificationSettingsPage (S11)
│       └── SetupWizard         (S12: Stepper, reuses AiModelForm, ConnectionForm, InviteForm)
└── OperatorApp                 (S18, own address)
    ├── OperatorSignIn
    ├── OrganisationTable (ReasonDialog for Suspend, Reactivate, Open for support)
    └── SupportSessionView (read-only items and history, SupportBanner)
```

## Shared building blocks

| Component | Props | Notes |
|---|---|---|
| `ApiClient` (extends U1's `api.ts`) | — | Adds `put`, `patch`, `delete`, ETag `If-Match`, cursor paging. Maps problem codes: `unauthenticated` shows SessionEndedBanner, keeps the request, and repeats it once when the session is back (functional-spec WF2 step 4); `organisation-suspended` shows S16; `rate-limited` shows "Try again shortly"; others go to the caller. |
| `useResource(path)` | path | Load, loading skeleton, error with Retry. No new data library: plain `fetch` and React state, as U1 does. |
| `RiskBadge` | level: LOW, MEDIUM, HIGH | Text, icon and colour together. |
| `OriginLabel` | origin | person, extraction (with source), AI agent. |
| `DiffView` | before, after | Side by side; one column with inline "removed" and "added" markers on narrow screens. |
| `ReasonDialog` | title, names, onConfirm(reason) | Alert Dialog; confirm disabled until a reason is typed. Used by Reject, override, deactivate, discard, suspend, reactivate, open for support. |
| `FieldError` | id, message | Linked to its input with `aria-describedby`; focus moves to the first error on submit. |
| `LiveStatus` | message | Polite live region for saves, results and checks. |
| `ThemeSwitch` | — | Follows the device; a manual choice is stored per person in the browser. |

## Key components

### ReviewsPage
- **Calls:** `GET /proposals` with `mine=true` (Waiting for me), `proposer=me` (Raised by me, new) or none (All); cursor-paged.
- **Row fields:** risk from `assessment.riskLevel` ("Assessing" while null), title from the item or the proposed title, origin, created time, status.


### ProposalDetail
- **Props:** `proposalId`.
- **State:** proposal and its ETag, assessment (assessing, ready, unavailable), chosen version when out of date, the decision form.
- **Calls:** `GET /proposals/{id}` (carries the stored assessment; reloaded every 5 s while it is null, up to 1 minute), `POST /proposals/{id}/decisions` (If-Match), `POST /proposals/{id}/withdrawal`. Revise opens ItemEditor with `proposalId`.
- **Validation:** a decision is required; a reason is required for Request changes, Reject and override; out of date needs a version chosen before Approve.
- **Layout:** two columns; stacked below 768 px with Impact first.

### BlastRadiusPanel
- **Props:** `assessment | unavailable`, `directLinks` (from the proposal, so they show when the assessment fails).
- **Shows:** risk and reasons, contradictions (each a link to the item), Directly affected and One link further as two lists under headings.

### ItemEditor
- **Props:** `itemId?`, `draftId?`, `proposalId?` (revise), `initialDraft?` (from Ask or Simulate), `onSubmitted(proposalId)`.
- **State:** form values, draft id, save status, validation errors, assessment preview, suggested links ticked.
- **Calls:** `GET /item-types`, `GET /items/{id}`, `GET /proposals/{id}` (revise), `GET /query/search` (mentions), `GET /directory?q=` (new; owner picker), `POST /assessments` (3 s after a pause, only on a changed title, content, type or links; paused until `Retry-After` after a 429), `POST /drafts` / `PUT /drafts/{id}` (2 s after a pause, with `proposalId` in revise mode, CC13) [Q3], `POST /drafts/{id}/submission` in every mode.
- **Validation (client, before sending):** Title 1 to 200 characters; Type chosen; Why required when changing an item; review period a whole number of days, 1 to 3650, or empty for the default; required fields of the item type. The server's field errors are shown the same way.
- **Unsaved changes:** a leave confirmation while a save is pending or failed.
- **Keyboard:** @ opens a combobox (arrows, Enter, Escape); suggested links are checkboxes.

### ConnectionsTab
- **Calls:** `GET /connections`, `GET /connector-kinds`, `POST /connections`, `PATCH /connections/{id}`, `DELETE /connections/{id}`, `GET /connections/{id}/scope-options`, `POST /connections/{id}/sync`, `POST` and `GET /connections/{id}/exports`, `GET /exports/{id}`, `PUT /exports/{id}/projects`.
- **Shows:** state as text (Connected, Failed, Disabled, Import only), last sync or last good sync, the error reason, failing-over-an-hour marker.
- **Credentials:** write-only fields; never shown after saving, only "set".

### PeopleTab
- **Calls:** `GET /users`, `PATCH /users/{id}`, `GET /users/{id}/ownership` (new), `POST /invitations`, `GET /invitations` (new), `POST /invitations/{id}/resend`, `DELETE /invitations/{id}`, groups routes.
- **Validation:** email format; role chosen. Deactivate opens ReasonDialog listing owned items and waiting proposals.

### PrivacyTab, AiModelTab, BrandTab
- **Calls:** `GET/PUT /settings/organisation`, `POST /settings/organisation/logo` (new), `GET /organisation` (region), `GET/PUT/DELETE /settings/ai-model`, `POST /settings/ai-model/test`.
- **AI model:** provider and key, or endpoint URL (https, or http only for a local address as U4 allows); Save shows "Testing…" then the result and reason.
- **Brand:** colour as hex; the server's contrast refusal and suggestion shown under the field.

### BackgroundJobsTab
- **Calls (new):** `GET /dead-letters`, `POST /dead-letters/{id}/retry`, `POST /dead-letters/{id}/discard`.
- **Shows:** job type, error, failed at, attempts; Retry; Discard with a reason.

### SetupWizard
- **Props:** `mode`: self-hosted (step 1 creates the Admin with `POST /setup`) or hosted (step 1 done).
- **State:** current step, done and skipped steps, from `GET /settings/organisation` (new setup fields) so a reload resumes.
- **Finishing:** `PUT /settings/organisation` with `setupCompletedAt`.

### SignUpPage
- **Calls:** `GET /signup` (new, CC10: shown only when it answers), `GET /signup/address-availability` (new, CC11, 300 ms after a pause), `POST /signup`.
- **Validation (early feedback only; the server's 422 decides):** name 1 to 120 characters; address matching `^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$` (contract summary `POST /signup` and U2's `validateAddress`), reserved names shown as taken; email format.

### SignInPage and SessionEndedBanner
- **Calls:** `GET /organisation/public` (`hosted`, `setupOpen`: new fields), the authentication library's social and email sign-in.
- **Shows:** the organisation's name; the server's refusal reason in text; "Wrong organisation?" only on the hosted service.

### NotificationSettingsPage
- **Calls:** `GET/PUT /notification-preferences`.
- **Grid:** a table with row and column headers; Web app column checked and disabled; Email per kind; Chat column note (see `functional-spec.md` Assumptions).

### OperatorApp
- **Calls:** `operator.yaml` routes only, under `/operator/*` at the operator address; it never calls `/v1`. Its pages use paths outside `/operator/*`.
- **Table:** organisation, address, people, items, storage (new field), status as text; actions through ReasonDialog.

## Accessibility and layout rules (every component)

- Visible labels on every field; errors in text linked to fields; nothing shown by colour alone.
- Tables have row and column headers and become stacked cards below 768 px; no sideways scrolling at 320 px.
- Dialogs trap focus and return it to the control that opened them.
- Buttons are disabled while a submission is in flight; "Still working…" after 5 seconds.
- Motion at most 300 ms and none with reduced motion.

## Sources

- `functional-spec.md` (this stage), `inception/refined-mockups/mockups.md`, `interaction-spec.md`, `design-system-mapping.md`, `accessibility-checklist.md`.
- `inception/contract-design/contract-summary.md`, `api/openapi/v1.yaml`, `api/openapi/operator.yaml`.
- `inception/domain-design/components.md`, `inception/requirements-analysis/requirements.md` (NFR7, NFR8).
- Answers [Q1] to [Q4] in `functional-design-questions.md`.
