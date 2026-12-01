# Business Rules — U2 identity, admin and organisations

The decision logic for sign-in, people and roles, service accounts, chat identities, organisation settings and the hosted service (Tenancy). Rule IDs are local to this Unit. Answers are cited as `Q<n>` from `functional-design-questions.md`; assumptions confirmed in its summary are cited as `summary`. U1's rules (`../../u1-walking-skeleton/functional-design/rules.md`) still apply; where a U2 rule widens a U1 rule, it says so.

```yaml
rules:
  # BR1 Sign-in and accounts
  - id: BR1.1
    statement: People sign in only through the established authentication library; the product stores no passwords or password hashes in its own code.
    category: policy
    applies_to: [User, OperatorAccount]
    trigger: any sign-in, password set or password reset
    logic: IF a sign-in, password set or reset happens THEN the authentication library performs it and holds the credential.
    violation: not applicable; there is no other sign-in path
    source: [FR11.2, NFR5]
  - id: BR1.2
    statement: A person signs in with Google, Microsoft or email and password, at their organisation's own address, and holds the role recorded for their account in that organisation.
    category: authorization
    applies_to: [User]
    trigger: sign-in
    logic: IF the sign-in succeeds for an active account of the address's organisation THEN a session for that account and organisation starts, carrying no role of its own; the role is read on every request (BR3.3).
    violation: sign-in refused with "unauthenticated"
    source: [FR11.1, FR14.2]
  - id: BR1.3
    statement: Only an email with an account or a pending invitation in the address's organisation can sign in there; any other email is refused, whichever sign-in method it uses.
    category: authorization
    applies_to: [User, Invitation]
    trigger: sign-in
    logic: IF the email has an active account in this organisation THEN BR1.2; ELSE IF it has a pending, unexpired invitation THEN the account is created from the invitation (BR3.1); ELSE refuse.
    violation: access refused, with the same message whether or not the email exists elsewhere
    source: [FR11.1, FR14.2, Q1]
  - id: BR1.4
    statement: An invited person who uses email and password sets their password through the authentication library when they accept the invitation; the email must be verified before first sign-in.
    category: validation
    applies_to: [Invitation, User]
    trigger: invitation accepted with the password method
    logic: IF the invitation is pending and unexpired AND the email is verified THEN the password is set by the library and the account becomes active.
    violation: the invitation stays pending; the person is told to verify the email or ask for a new invitation
    source: [FR11.1, FR11.2]
  - id: BR1.5
    statement: 5 wrong passwords for one account within 15 minutes block password sign-in for that account for 15 minutes.
    category: policy
    applies_to: [User, OperatorAccount]
    trigger: a failed password sign-in
    logic: IF the account has 5 failed password attempts within the last 15 minutes THEN password sign-in for it is refused until 15 minutes after the fifth failure; single sign-on is not blocked.
    violation: refused with "rate-limited" and a Retry-After time; the message does not say whether the password was right
    source: [FR11.2, NFR5, summary]
  - id: BR1.6
    statement: An account belongs to exactly one organisation, and an email has an account in at most one organisation on the whole service. A third party who works with several organisations is invited with a distinct address in each (for example name+hostorg@domain).
    category: constraint
    applies_to: [User, Invitation]
    trigger: invitation, sign-up, account creation, sign-in, any request
    logic: IF an email already has an account or a pending invitation in another organisation THEN the invitation or sign-up is refused with the same message as any other refusal, never naming that organisation. Emails are compared exactly as written apart from letter case; a "+tag" is never stripped. An account's session is never accepted at another organisation's address.
    violation: "conflict" with a message that does not say where the email is used; a session or token presented at another organisation's address is answered "not-found"
    source: [FR14.2, FR11.6, NFR Q3]

  # BR2 Roles, groups and permission checks
  - id: BR2.1
    statement: Each role allows a fixed set of actions; each role includes everything the role below it allows.
    category: authorization
    applies_to: [User, ServiceAccount, Group]
    trigger: every request
    logic: Reader may view, search and ask. Contributor may also propose. Approver may also approve proposals for unowned items and be named an owner. Admin may also manage people, roles, groups, service accounts, chat workspaces, settings, connections and the AI model. Owners may decide proposals on their items whatever their role (U1 BR rules), except Readers, who cannot be owners (BR2.4).
    violation: refused with "forbidden"
    source: [FR11.3, FR11.4, FR11.5]
  - id: BR2.2
    statement: A group carries one of the four roles; a person acts with the higher of their own role and the roles of every active group they belong to.
    category: calculation
    applies_to: [User, Group]
    trigger: every permission check for a person
    logic: effective role = the highest of (the person's own role, the role of each group they are a member of). Order Reader < Contributor < Approver < Admin.
    violation: not applicable
    source: [FR11.3, Q2]
  - id: BR2.3
    statement: Every read and write is checked against the caller's effective role on the server, including search, MCP and the chat assistants.
    category: authorization
    applies_to: [User, ServiceAccount]
    trigger: every request
    logic: IF the effective role (BR2.2; a service account's own role) does not allow the action (BR2.1) THEN refuse before any data is read or changed.
    violation: "forbidden"
    source: [FR11.5, FR7.4, NFR5]
  - id: BR2.4
    statement: A Reader cannot be named an item's owner, and neither can a group whose role is Reader.
    category: validation
    applies_to: [OwnerRef, User, Group]
    trigger: a proposal naming owners
    logic: IF an owner entry is a person whose effective role is Reader, or a group with the Reader role, THEN refuse and ask for the role to be raised first.
    violation: "validation-failed" naming the owner entry, with the message that their role must be raised first
    source: [FR11.4, Q2]
  - id: BR2.5
    statement: Groups contain people only; members belong to the group's organisation.
    category: constraint
    applies_to: [Group]
    trigger: adding a member
    logic: IF the member being added is not an active person of this organisation THEN refuse. A member who is later deactivated stays listed but grants nothing (BR3.4).
    violation: "validation-failed" naming the member
    source: [FR14.1, summary]
  - id: BR2.7
    statement: Only an Admin creates, renames, changes the role of, or deletes a group; a group always has at least one member, and a group named as an owner of any current item cannot be deleted.
    category: constraint
    applies_to: [Group]
    trigger: group create, rename, role change, member removal, delete
    logic: IF the actor is not an Admin THEN refuse. IF removing a member would leave the group empty THEN refuse (delete the group instead). IF deleting a group that the knowledge graph reports as an owner of a current item THEN refuse until those items have other owners.
    violation: "forbidden" for a non-Admin; "conflict" naming the reason
    source: [FR11.3, Q2]
  - id: BR2.6
    statement: The approvers of an organisation are its active people whose effective role is Approver or Admin.
    category: calculation
    applies_to: [User, Group]
    trigger: a request for approvers (for unowned items, reminders, rerouting)
    logic: approvers = active people in this organisation with effective role (BR2.2) of Approver or Admin.
    violation: not applicable; an empty list is returned as empty
    source: [FR3.3, FR10.2]

  # BR3 People lifecycle
  - id: BR3.1
    statement: Only an Admin invites people; an invitation names an email and a role, and expires after 7 days unless accepted. An Admin can resend or cancel it.
    category: policy
    applies_to: [Invitation]
    trigger: invite, resend, cancel, accept
    logic: IF the email already has an active account in this organisation THEN refuse. Resending sets a new 7-day expiry. Accepting a pending, unexpired invitation creates the account with the invited role.
    violation: "conflict" for an existing account; an expired or cancelled invitation cannot be accepted
    source: [FR11.3, Q1, summary]
  - id: BR3.2
    statement: Only an Admin changes a person's role, and the organisation's last active Admin cannot be demoted or deactivated.
    category: authorization
    applies_to: [User]
    trigger: role change or deactivation
    logic: IF the actor is not an Admin THEN refuse. IF the change would leave no active person whose own role is Admin THEN refuse. Admin roles granted only through a group do not count, so removing a group's role or members never needs this check.
    violation: "forbidden" for a non-Admin; "conflict" naming the last-Admin rule
    source: [FR11.3, summary]
  - id: BR3.3
    statement: A role change, a group membership change or a deactivation applies from the person's next request.
    category: policy
    applies_to: [User, Group]
    trigger: every request
    logic: The effective role is read at the start of every request, never cached in the session.
    violation: not applicable
    source: [FR11.5, summary]
  - id: BR3.4
    statement: Deactivating a person ends all their sessions, stops their chat identity from getting knowledge, and keeps everything they did in history.
    category: policy
    applies_to: [User, ChatIdentityLink]
    trigger: deactivation
    logic: IF a person is deactivated THEN their sessions are ended, every request from them or their chat identity is refused, and no history naming them changes.
    violation: not applicable
    source: [FR11.5, NFR9]
  - id: BR3.5
    statement: Deactivating a person publishes one "user deactivated" event in the same transaction as the deactivation.
    category: policy
    applies_to: [User]
    trigger: deactivation
    logic: IF a person is deactivated THEN enqueue user.deactivated with the user id and time in the same transaction; U3 unowns their items and U6 reroutes their waiting proposals.
    violation: if the event cannot be written, the deactivation is not saved either
    source: [FR1.4, FR3.3, NFR10]
  - id: BR3.6
    statement: When personal-data requests are on, an Admin can export everything held about a person.
    category: policy
    applies_to: [User]
    trigger: export request by an Admin
    logic: IF personal-data requests are on (BR5.4) AND the actor is an Admin THEN produce the person's account details, roles, groups, chat identities, the invitations sent to their email, the Admin activity entries about them, and the ids of the items, proposals and decisions that name them; record the export (BR5.6).
    violation: "forbidden" when off or not an Admin
    source: [FR12.1, Q3]
  - id: BR3.7
    statement: When personal-data requests are on, an Admin can erase a deactivated person; the account's name and email are cleared and history shows them as "former member".
    category: policy
    applies_to: [User]
    trigger: erasure request by an Admin
    logic: IF personal-data requests are on AND the person is deactivated THEN, in one transaction, clear every place U2 holds their name or email - User.displayName and User.email; the authentication library's credentials and sessions for the account; Invitation.email on every invitation sent to that email in this organisation; and delete their ChatIdentityLink rows (links are lookups, not history) - keep their id, and record the erasure (BR5.6). AdminActivityEntry holds ids and role or setting values only (BR5.6), so it holds nothing to clear. Every other unit refers to people by id only, so history shows "former member". Item content is not changed.
    violation: "conflict" when the person is still active; "forbidden" when off or not an Admin
    source: [FR12.1, NFR9, Q3, summary]

  # BR4 Service accounts and chat identities
  - id: BR4.1
    statement: Only an Admin creates or revokes a service account; it holds the Reader or Contributor role and belongs to one organisation.
    category: authorization
    applies_to: [ServiceAccount]
    trigger: create or revoke
    logic: IF the actor is not an Admin THEN refuse. IF the role asked for is Approver or Admin THEN refuse (agents never approve). Revoking disables its token at once.
    violation: "forbidden" for a non-Admin; "validation-failed" for a role above Contributor
    source: [FR7.4, FR11.5]
  - id: BR4.2
    statement: A service account's token is shown once, when it is created, is never stored in plain text and does not expire.
    category: policy
    applies_to: [ServiceAccount]
    trigger: create
    logic: Return the token in the creation response only; keep only what the library needs to verify it.
    violation: not applicable
    source: [NFR5, summary]
  - id: BR4.3
    statement: A chat user is matched to an account by work email within the organisation that their Slack or Teams workspace is linked to, and gets answers within that account's effective role.
    category: authorization
    applies_to: [ChatIdentityLink, ChatWorkspaceLink, User]
    trigger: a chat question
    logic: The organisation is already set from the workspace link (BR6.3). IF the chat user's ChatIdentityLink (BR4.6) exists AND its email matches an active account in this organisation THEN act as that account (BR2.3). The match is made at each request, so a deactivated or changed account stops matching at once.
    violation: see BR4.4
    source: [FR11.5, FR7.4]
  - id: BR4.6
    statement: The chat assistant reads a chat user's work email from the chat platform and records it in a ChatIdentityLink the first time that user asks; it refreshes the email when the link is more than 24 hours old.
    category: policy
    applies_to: [ChatIdentityLink]
    trigger: a chat question from a user with no link, or with a link older than 24 hours
    logic: IF no link exists, or it is older than 24 hours, THEN the chat assistant fetches the email from the platform and U2 creates or updates the link in the current organisation. IF the platform returns no email THEN no link is made and BR4.4 applies.
    violation: no link; the user gets no knowledge
    source: [FR11.5, FR7.4]
  - id: BR4.4
    statement: A chat user with no matching active account gets no knowledge and is told they need an account.
    category: authorization
    applies_to: [ChatIdentityLink]
    trigger: a chat question
    logic: IF no active account matches THEN refuse with "forbidden"; the chat assistant replies that they need an invitation.
    violation: "forbidden"
    source: [FR11.5]
  - id: BR4.5
    statement: An Admin links a Slack or Teams workspace to their organisation; a workspace already linked to another organisation is refused.
    category: constraint
    applies_to: [ChatWorkspaceLink]
    trigger: link request
    logic: IF the workspace is linked to any other organisation THEN refuse, without naming that organisation.
    violation: "conflict"
    source: [FR14.1, summary]

  # BR5 Organisation settings
  - id: BR5.1
    statement: Choosing a privacy preset applies the settings it implies, shows them, and leaves each one changeable by an Admin.
    category: policy
    applies_to: [OrganisationSettings]
    trigger: preset chosen
    logic: GDPR and UK GDPR set sensitive content to "keep raw, Admins only", raw-content retention to 90 days and personal-data requests on. "None" keeps the current settings. The saved settings are shown with the preset that set them.
    violation: not applicable
    source: [FR12.1, Q3, summary]
  - id: BR5.2
    statement: A new organisation starts with no preset, raw content kept and visible only to Admins with no time limit, personal-data requests off, and a 90-day default review period.
    category: policy
    applies_to: [OrganisationSettings]
    trigger: organisation created (sign-up or first run)
    logic: Create the settings with these values in the same transaction as the organisation.
    violation: not applicable
    source: [FR12.2, FR10.1, summary]
  - id: BR5.3
    statement: The sensitive-content policy is either "keep raw content, visible only to Admins" or "discard raw content, keep the excerpt and a link"; excerpts follow the item's visibility.
    category: policy
    applies_to: [OrganisationSettings]
    trigger: content is stored or read (enforced by U8)
    logic: IF keep THEN raw content is stored and returned only to Admins; IF discard THEN content extracted from then on keeps only the excerpt and its link. A retention period, when set, removes raw content older than it.
    violation: a non-Admin asking for raw content is refused with "forbidden"
    source: [FR12.2, NFR6]
  - id: BR5.4
    statement: Personal-data requests (export and erasure) are available only while the setting is on.
    category: constraint
    applies_to: [OrganisationSettings]
    trigger: export or erasure request
    logic: IF personalDataRequests is off THEN BR3.6 and BR3.7 refuse.
    violation: "forbidden"
    source: [FR12.1, Q3]
  - id: BR5.5
    statement: A brand colour is refused unless it has a contrast ratio of at least 4.5:1 against both the light and the dark theme background.
    category: validation
    applies_to: [OrganisationSettings]
    trigger: settings saved
    logic: IF contrast(colour, light background) < 4.5 OR contrast(colour, dark background) < 4.5 THEN refuse.
    violation: "validation-failed" naming primaryColour and the failing theme
    source: [NFR7, summary]
  - id: BR5.6
    statement: Every settings change and every Admin action on people, groups, service accounts, workspaces and personal data is recorded with who, what and when, and the record cannot be changed or deleted.
    category: policy
    applies_to: [AdminActivityEntry]
    trigger: any Admin change
    logic: Write the entry in the same transaction as the change; entries hold ids, role values and setting names and values only, never a name, an email, item content or source content (an invitation is referred to by its invitationId).
    violation: if the entry cannot be written, the change is not saved
    source: [FR12.1, NFR9]
  - id: BR5.7
    statement: Only the organisation's Admins change its settings, and settings belong to one organisation.
    category: authorization
    applies_to: [OrganisationSettings]
    trigger: settings read or change
    logic: Any member may read the branding and default review period; only Admins read or change the rest.
    violation: "forbidden"
    source: [FR12, NFR5]
  - id: BR5.8
    statement: No log line, whatever the settings, contains item content, source content or a credential.
    category: policy
    applies_to: [OrganisationSettings, User, ServiceAccount]
    trigger: any log write
    logic: Logs carry ids, codes and counts only.
    violation: a test that finds content in logs fails CI
    source: [NFR6, NFR5]

  # BR6 Organisations and isolation
  - id: BR6.1
    statement: An organisation address is 3 to 40 lower-case letters, digits and hyphens, starting and ending with a letter or digit, not reserved and not taken.
    category: validation
    applies_to: [Organisation]
    trigger: sign-up
    logic: IF the address breaks the pattern or is on the reserved list (for example www, api, admin, operator, mail, status) THEN refuse as reserved or invalid; IF taken THEN refuse as taken; nothing is created.
    violation: "address-reserved", "validation-failed" or "address-taken"
    source: [FR14.3]
  - id: BR6.2
    statement: Sign-up on the hosted service creates the organisation, its first Admin, its default settings and its extraction service account in one transaction, then starts first-run setup.
    category: policy
    applies_to: [Organisation, User, OrganisationSettings, ServiceAccount]
    trigger: sign-up
    logic: All four are created or none is. The person becomes an Admin after verifying their email and signing in at the new address.
    violation: nothing is kept if any part fails
    source: [FR14.3, FR13.2]
  - id: BR6.3
    statement: Each request's organisation comes from the address it arrived at; on the internal address it comes from X-Organisation-Id with a system credential. It never comes from a path or body field.
    category: authorization
    applies_to: [Organisation]
    trigger: every request
    logic: Resolve the organisation, refuse an unknown one with "not-found" and a suspended one per BR7.1, then set it on the request's database connection.
    violation: "not-found"
    source: [FR14.1, NFR14]
  - id: BR6.4
    statement: Every table holding an organisation's data is protected by row-level security on the organisation, so no query returns or changes another organisation's rows.
    category: constraint
    applies_to: [all organisation-owned entities]
    trigger: every query
    logic: Every U2 table except Organisation, OperatorAccount and the authentication library's own tables carries the organisation and its policy. Cross-organisation lookups run only inside Tenancy under the privileged system role.
    violation: the database returns no row
    source: [NFR14, FR14.1]
  - id: BR6.5
    statement: A session or token used at another organisation's address, or naming another organisation's id, gets "not-found", revealing nothing.
    category: authorization
    applies_to: [User, ServiceAccount]
    trigger: every request
    logic: IF the credential's organisation differs from the request's organisation THEN "not-found".
    violation: "not-found"
    source: [FR14.1, FR14.2]
  - id: BR6.6
    statement: Every route, MCP tool, search, job type and export U2 adds has an isolation test that acts as organisation B on A's data and expects nothing back and nothing changed; U2 owns the shared isolation test harness.
    category: policy
    applies_to: [all U2 operations]
    trigger: CI
    logic: A new route, tool or job type without such a test fails CI.
    violation: CI fails
    source: [NFR14]
  - id: BR6.7
    statement: Scheduled work is enqueued once per active organisation, through Tenancy's list of active organisations; every job runs with its own organisation set.
    category: policy
    applies_to: [Organisation]
    trigger: scheduler run
    logic: List active organisations through Tenancy; enqueue one job each; a job whose organisation is suspended completes without work.
    violation: not applicable
    source: [FR14.1, FR14.4]
  - id: BR6.8
    statement: A self-hosted install runs exactly one organisation with sign-up and the operator console switched off; the same images run as the hosted service with both on.
    category: constraint
    applies_to: [Organisation]
    trigger: start-up and requests to sign-up or operator routes
    logic: IF the install mode is self-hosted THEN sign-up and operator routes answer "not-found" and a second organisation cannot be created.
    violation: "not-found"
    source: [FR14.6, FR13.1]
  - id: BR6.9
    statement: On a new self-hosted install, the first person to open first-run setup becomes its Admin; first-run setup is open only while the organisation has no Admin.
    category: policy
    applies_to: [Organisation, User]
    trigger: first-run setup
    logic: The claim is atomic - one transaction locks the organisation, checks that no person's own role is Admin, and creates the Admin. IF two people complete setup at once THEN exactly one becomes Admin; the other is refused and nothing is created for them. Once any person's own role is Admin, first-run setup is refused.
    violation: "not-found" once an Admin exists
    source: [FR13.2, FR14.6, Q5]
  - id: BR6.10
    statement: On the hosted service, the organisation's hosting region is shown in its settings; it is the service's single region, set in the install configuration.
    category: policy
    applies_to: [Organisation]
    trigger: organisation read
    logic: Every hosted organisation carries the service's region; a self-hosted install shows none.
    violation: not applicable
    source: [NFR15]

  # BR7 Suspension, operators and support access
  - id: BR7.1
    statement: A suspended organisation's people and agents are refused from their next request, before authentication, and its background work is skipped; its data is kept unchanged.
    category: authorization
    applies_to: [Organisation]
    trigger: every request and every job
    logic: IF the organisation is suspended THEN answer "organisation-suspended"; jobs complete without work.
    violation: "organisation-suspended"
    source: [FR14.4]
  - id: BR7.2
    statement: Only an operator suspends or reactivates an organisation, with a reason; each change is recorded, and repeating it changes nothing.
    category: authorization
    applies_to: [OrganisationStatusChange]
    trigger: suspend or reactivate
    logic: IF no reason THEN refuse. IF already in the target status THEN change nothing and record nothing. ELSE change status and record operator, from, to, reason and time.
    violation: "reason-required"
    source: [FR14.4]
  - id: BR7.3
    statement: The operator console lists each organisation with its people, items and storage used and its status, and nothing of its knowledge.
    category: policy
    applies_to: [Organisation]
    trigger: console list
    logic: Counts and sizes only; no titles or content.
    violation: not applicable
    source: [FR14.4]
  - id: BR7.4
    statement: An operator opens an organisation's knowledge only through a support session that names a reason; the session lasts 1 hour and is read-only.
    category: authorization
    applies_to: [SupportSession]
    trigger: open support session, support read
    logic: IF no reason THEN refuse. Reads are allowed only within an unexpired session and never change data.
    violation: "reason-required"; an expired session is "forbidden"
    source: [FR14.5]
  - id: BR7.5
    statement: Every support read writes one support log entry (operator, time, what was opened, reason) before anything is returned; a read that cannot be logged returns nothing.
    category: policy
    applies_to: [SupportAccessEntry]
    trigger: support read
    logic: Support reads run only inside Tenancy's support interface. It checks the operator's session and the support session under the privileged system role, then sets the support session's organisation on the database connection, exactly as for an ordinary request, and runs read-only. The log entry is written in that organisation's context, in the same transaction, before the data is returned. So row-level security applies to the read and the entry belongs to the organisation whose Admins read it.
    violation: the read fails
    source: [FR14.5]
  - id: BR7.6
    statement: Support log entries and status changes cannot be changed or deleted by anyone through the product; the organisation's Admins can read their own log.
    category: constraint
    applies_to: [SupportAccessEntry, OrganisationStatusChange]
    trigger: any change attempt
    logic: No operation exists to change or delete them; the database refuses updates and deletes.
    violation: refused
    source: [FR14.5, NFR9]
  - id: BR7.7
    statement: When an operator opens a support session, every Admin of that organisation is notified.
    category: policy
    applies_to: [SupportSession]
    trigger: support session opened
    logic: In the same transaction, call Notify once per active Admin with kind "support-session-opened" and subjectRef the supportSessionId; the notice shows the operator's name and the reason by reading that SupportSession, which the organisation's Admins may read.
    violation: if the notification cannot be written, the session is not opened
    source: [FR14.5, Q4]
  - id: BR7.8
    statement: Operators sign in with email and password through the authentication library and a required authenticator-app code; operator sessions are separate from every organisation's sessions.
    category: authorization
    applies_to: [OperatorAccount]
    trigger: operator sign-in
    logic: IF the password and the second factor are both correct THEN start an operator session valid only at the operator console's address.
    violation: "unauthenticated"
    source: [FR14.4, NFR5, Q6]
```

## Rules summary

| Group | Rules | What they decide |
|---|---|---|
| Sign-in and accounts | BR1.1 to BR1.6 | Library-only credentials, invited-only sign-in, verified email, lockout, one account per organisation |
| Roles and groups | BR2.1 to BR2.7 | What each role may do, group roles, server-side checks, who may own, who the approvers are, group lifecycle |
| People lifecycle | BR3.1 to BR3.7 | Invitations, role changes, last Admin, deactivation and its event, personal-data export and erasure |
| Service accounts and chat | BR4.1 to BR4.6 | Agent roles, one-time token, chat matching by email, workspace linking, how chat emails are recorded |
| Settings | BR5.1 to BR5.8 | Presets, defaults, sensitive content, contrast, admin history, no content in logs |
| Organisations and isolation | BR6.1 to BR6.10 | Addresses, sign-up, organisation per request, row-level security, isolation tests, self-hosted mode, first Admin, region |
| Suspension, operators, support | BR7.1 to BR7.8 | Suspension, operator console, support sessions, the log, Admin notice, operator sign-in |
