# Entities — U2 identity, admin and organisations

U2 owns three building blocks (`inception/domain-design/components.md`): Tenancy, IdentityAccess and OrgSettings. It extends the entities U1 created in their smallest form (`Organisation`, `User`, `ServiceAccount`, `Group`, in `../../u1-walking-skeleton/functional-design/entities.md`) and adds the rest, following `inception/requirements-analysis/requirements.md` (FR11, FR12, FR14, NFR14, NFR15) and `inception/units-generation/unit-of-work.md` (U2). Rules are in `rules.md`; answers are `Q<n>` in `functional-design-questions.md`.

Every entity except `Organisation` and `OperatorAccount` carries `organisationId` (required, references Organisation) and is kept apart by row-level security (BR6.4). The authentication library keeps its own credential and session records; they are not modelled here, and the product never reads a password from them (BR1.1).

Two entities have no line in the component catalogue and come from this design: `Invitation` (Q1: people join only by invitation) and `AdminActivityEntry` (the settings change history in the catalogue's OrgSettings behaviour, widened to every Admin action, BR5.6). `SupportSession` comes from the operator API contract (C9).

```yaml
entities:
  - name: Organisation
    description: One customer of the product. Extends U1's entity with suspension, hosting region and first-run state.
    attributes:
      - { name: organisationId, type: identifier, required: true, unique: true }
      - { name: name, type: text, required: true, min: 1, max: 120 }
      - { name: address, type: text, required: true, unique: true, min: 3, max: 40, constraints: "lower-case letters, digits, hyphens; starts and ends with a letter or digit; not reserved (BR6.1)" }
      - { name: status, type: enum, required: true, allowed: [active, suspended], default: active }
      - { name: suspendedReason, type: text, required: false, max: 500, constraints: "set while suspended; cleared on reactivation" }
      - { name: hostingRegion, type: text, required: false, constraints: "hosted service only; the service's single region (BR6.10)" }
      - { name: setupCompletedAt, type: timestamp, required: false, constraints: "set when first-run setup finishes; first-run guide hidden afterwards" }
      - { name: createdAt, type: timestamp, required: true }
    relationships:
      - { to: User, cardinality: one-to-many, direction: Organisation has people }
      - { to: OrganisationSettings, cardinality: one-to-one, direction: Organisation has settings }
      - { to: OrganisationStatusChange, cardinality: one-to-many, direction: Organisation has status changes }

  - name: User
    description: A person's account in one organisation. Extends U1's entity with sign-in method and erasure.
    attributes:
      - { name: userId, type: identifier, required: true, unique: true }
      - { name: email, type: email, required: false, constraints: "required until erased; unique across the whole service, case-insensitive, '+tag' kept (BR1.6)" }
      - { name: displayName, type: text, required: false, max: 120, constraints: "required until erased; shown as 'former member' after" }
      - { name: role, type: enum, required: true, allowed: [Reader, Contributor, Approver, Admin], default: Reader }
      - { name: status, type: enum, required: true, allowed: [active, deactivated], default: active }
      - { name: authProviders, type: list<enum>, required: true, allowed: [google, microsoft, password], constraints: "methods this account has used; informational" }
      - { name: deactivatedAt, type: timestamp, required: false }
      - { name: erasedAt, type: timestamp, required: false, constraints: "only when status is deactivated (BR3.7)" }
    constraints:
      - "at least one active User with role Admin per organisation once setup is complete (BR3.2)"
    relationships:
      - { to: Group, cardinality: many-to-many, direction: User is a member of Groups }
      - { to: ChatIdentityLink, cardinality: one-to-many, direction: User has chat identities }

  - name: Invitation
    description: An Admin's invitation for an email to join the organisation with a role (Q1).
    attributes:
      - { name: invitationId, type: identifier, required: true, unique: true }
      - { name: email, type: email, required: false, constraints: "required until the invited person is erased; cleared then (BR3.7)" }
      - { name: role, type: enum, required: true, allowed: [Reader, Contributor, Approver, Admin] }
      - { name: status, type: enum, required: true, allowed: [pending, accepted, cancelled], default: pending, constraints: "expired is derived: pending and past expiresAt" }
      - { name: invitedBy, type: identifier, required: true, references: User }
      - { name: createdAt, type: timestamp, required: true }
      - { name: expiresAt, type: timestamp, required: true, constraints: "7 days after creation or the last resend (BR3.1)" }
      - { name: acceptedUserId, type: identifier, required: false, references: User }
    constraints:
      - "at most one pending invitation per email in an organisation"

  - name: Group
    description: An organisation-defined set of people. Extends U1's entity with a role (Q2).
    attributes:
      - { name: groupId, type: identifier, required: true, unique: true }
      - { name: name, type: text, required: true, max: 80, constraints: "unique within its organisation" }
      - { name: role, type: enum, required: true, allowed: [Reader, Contributor, Approver, Admin], default: Reader }
      - { name: memberUserIds, type: list<identifier>, required: true, references: User, min: 1, constraints: "people of this organisation; a member must be active when added; a deactivated member stays listed but grants nothing (BR2.5); the last member cannot be removed (BR2.7)" }

  - name: ServiceAccount
    description: An AI agent's or tool's account in one organisation. Extends U1's entity with creator and revocation.
    attributes:
      - { name: serviceAccountId, type: identifier, required: true, unique: true }
      - { name: name, type: text, required: true, max: 120 }
      - { name: role, type: enum, required: true, allowed: [Reader, Contributor], default: Contributor }
      - { name: tokenRef, type: secret-reference, required: true, constraints: "token never stored in plain text; shown once (BR4.2)" }
      - { name: status, type: enum, required: true, allowed: [active, deactivated], default: active }
      - { name: purpose, type: enum, required: true, allowed: [agent, extraction], default: agent, constraints: "one extraction account per organisation, created with it (BR6.2)" }
      - { name: createdBy, type: identifier, required: false, references: User, constraints: "empty for the extraction account" }
      - { name: createdAt, type: timestamp, required: true }

  - name: ChatWorkspaceLink
    description: A Slack or Teams workspace linked to exactly one organisation (BR4.5).
    attributes:
      - { name: chatWorkspaceLinkId, type: identifier, required: true, unique: true }
      - { name: platform, type: enum, required: true, allowed: [slack, teams] }
      - { name: externalWorkspaceId, type: text, required: true, constraints: "opaque; unique per platform across all organisations" }
      - { name: linkedBy, type: identifier, required: true, references: User }
      - { name: linkedAt, type: timestamp, required: true }

  - name: ChatIdentityLink
    description: A chat user's work email as the chat platform reported it, recorded by the chat assistant (BR4.6) and matched to an account at each request (BR4.3). A lookup, not history; deleted when the person is erased (BR3.7).
    attributes:
      - { name: chatIdentityLinkId, type: identifier, required: true, unique: true }
      - { name: chatWorkspaceLinkId, type: identifier, required: true, references: ChatWorkspaceLink }
      - { name: externalUserId, type: text, required: true, constraints: "opaque; unique within its workspace" }
      - { name: email, type: email, required: true, constraints: "from the chat platform" }
      - { name: refreshedAt, type: timestamp, required: true, constraints: "refreshed from the platform when more than 24 hours old (BR4.6)" }

  - name: OrganisationSettings
    description: One organisation's settings, changed only by its Admins (BR5.7).
    attributes:
      - { name: settingsId, type: identifier, required: true, unique: true }
      - { name: privacyPreset, type: enum, required: true, allowed: [none, gdpr, uk-gdpr], default: none }
      - { name: securityClassifications, type: list<text>, required: true, default: [], constraints: "labels the organisation uses (for example Internal, Confidential); recorded only in U2" }
      - { name: sensitiveContentPolicy, type: enum, required: true, allowed: [keep-raw-admin-only, discard-raw-keep-excerpt], default: keep-raw-admin-only }
      - { name: rawContentRetentionDays, type: integer, required: false, min: 1, constraints: "empty means no time limit" }
      - { name: personalDataRequests, type: boolean, required: true, default: false }
      - { name: defaultReviewPeriodDays, type: integer, required: true, min: 1, max: 3650, default: 90 }
      - { name: logoRef, type: file-reference, required: false }
      - { name: primaryColour, type: colour, required: false, constraints: "contrast at least 4.5:1 against both theme backgrounds (BR5.5)" }
      - { name: updatedBy, type: identifier, required: true, references: User }
      - { name: updatedAt, type: timestamp, required: true }

  - name: AdminActivityEntry
    description: An unchangeable record of an Admin change (BR5.6). Holds ids and setting names, never content.
    attributes:
      - { name: entryId, type: identifier, required: true, unique: true }
      - { name: actorId, type: identifier, required: true, references: User }
      - { name: action, type: enum, required: true, allowed: [invite, invite-cancel, role-change, deactivate, reactivate, group-change, service-account-create, service-account-revoke, workspace-link, workspace-unlink, settings-change, personal-data-export, personal-data-erase] }
      - { name: subjectRef, type: text, required: true, constraints: "kind and id of what changed; never a name or email" }
      - { name: changedFields, type: list<text>, required: false, constraints: "names and before/after values of settings or roles; never a name, an email, item content or source content" }
      - { name: occurredAt, type: timestamp, required: true }

  - name: OperatorAccount
    description: A member of the team running the hosted service. Outside every organisation (BR7.8).
    attributes:
      - { name: operatorId, type: identifier, required: true, unique: true }
      - { name: email, type: email, required: true, unique: true }
      - { name: displayName, type: text, required: true, max: 120 }
      - { name: status, type: enum, required: true, allowed: [active, deactivated], default: active }
      - { name: secondFactorEnrolled, type: boolean, required: true, default: false, constraints: "sign-in refused until true" }

  - name: OrganisationStatusChange
    description: An unchangeable record of a suspension or reactivation (BR7.2).
    attributes:
      - { name: statusChangeId, type: identifier, required: true, unique: true }
      - { name: operatorId, type: identifier, required: true, references: OperatorAccount }
      - { name: fromStatus, type: enum, required: true, allowed: [active, suspended] }
      - { name: toStatus, type: enum, required: true, allowed: [active, suspended] }
      - { name: reason, type: text, required: true, min: 1, max: 500 }
      - { name: changedAt, type: timestamp, required: true }

  - name: SupportSession
    description: An operator's one-hour, read-only access to one organisation's knowledge (BR7.4).
    attributes:
      - { name: supportSessionId, type: identifier, required: true, unique: true }
      - { name: operatorId, type: identifier, required: true, references: OperatorAccount }
      - { name: reason, type: text, required: true, min: 1, max: 500 }
      - { name: openedAt, type: timestamp, required: true }
      - { name: expiresAt, type: timestamp, required: true, constraints: "openedAt plus 1 hour" }

  - name: SupportAccessEntry
    description: An unchangeable record of one support read (BR7.5).
    attributes:
      - { name: supportAccessId, type: identifier, required: true, unique: true }
      - { name: supportSessionId, type: identifier, required: true, references: SupportSession }
      - { name: operatorId, type: identifier, required: true, references: OperatorAccount }
      - { name: subjectRef, type: text, required: true, constraints: "what was opened: a search, an item, or an item's history" }
      - { name: reason, type: text, required: true }
      - { name: openedAt, type: timestamp, required: true }
```

## Summary

| Entity | Building block | New or extended | Purpose |
|---|---|---|---|
| Organisation | Tenancy | Extended | Suspension, region, first-run state |
| User | IdentityAccess | Extended | Sign-in methods, erasure |
| Invitation | IdentityAccess | New | Invitation-only joining |
| Group | IdentityAccess | Extended | A group's role |
| ServiceAccount | IdentityAccess | Extended | Purpose, creator |
| ChatWorkspaceLink, ChatIdentityLink | IdentityAccess | New | Chat workspaces and matched chat users |
| OrganisationSettings | OrgSettings | New | Presets, sensitive content, review period, brand |
| AdminActivityEntry | OrgSettings | New | Unchangeable record of Admin changes |
| OperatorAccount, OrganisationStatusChange, SupportSession, SupportAccessEntry | Tenancy | New | Operators, suspension, support access |
