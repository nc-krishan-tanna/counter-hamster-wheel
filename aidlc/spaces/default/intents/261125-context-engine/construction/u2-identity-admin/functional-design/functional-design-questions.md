# Functional Design Questions — U2 identity, admin and organisations

U2 covers sign-in, people and roles, service accounts, chat identity matching, organisation settings and the hosted service's organisations, operators and support access (`inception/units-generation/unit-of-work.md`, U2). Its stories are US4.6, US5.5, US6.1 to US6.5 and US7.1 to US7.7 (`unit-of-work-story-map.md`).

Most of U2's behaviour is already settled by the requirements, the contracts (C1, C3, C7, C9) and the team's ownership model (`knowledge/aidlc-shared/ownership-model.md`). These questions cover only what those leave open. The answers I will assume unless you say otherwise are listed in the summary at the end.

## Q1. [Product owner] How does a person get an account in an organisation?

The stories say people are "invited" (US6.2, US6.3) but also that a Google or Microsoft account "belonging to the organisation" gets in (US6.1). This decides whether an Admin must add every person by hand.

A. Invitation only. An Admin invites each email address with a role. Single sign-on and password sign-in both work only for invited addresses.
B. Invitation, plus automatic joining for the organisation's email domains. An Admin lists the domains (for example `acme.com`); anyone signing in with Google or Microsoft from one of those domains gets an account with the Reader role. Everyone else needs an invitation.
C. Automatic joining only for listed domains, no invitations. People outside those domains cannot get an account.
X. Other (please specify)

[Answer]: A

## Q2. [Product owner] What does a group's "role and permission matrix" let its members do?

The ownership model says groups (techLead, SquadLead, product, ...) carry "a role and permission matrix" alongside the four system roles. The requirements also put "fine-grained permissions beyond the four roles" out of scope. These need one meaning.

A. A group grants no permissions. It names people for ownership and for "applies to". What a member can do is decided only by their own role.
B. A group carries one of the four roles. A member acts with the higher of their own role and the role of any group they are in.
C. A group carries a list of allowed actions (for example "approve for items in this context") on top of the four roles. This adds fine-grained permissions, which the requirements currently put out of scope.
X. Other (please specify)

[Answer]: B

## Q3. [Product owner] What does choosing a privacy preset actually change?

US6.4 says picking a preset such as GDPR "applies the settings it implies". The requirements do not say which settings those are.

A. A preset sets the sensitive-content policy and how long raw source content is kept. The Admin sees the settings it applied and can still change each one.
B. A preset is a label recorded for compliance only. It changes no behaviour; the Admin sets each setting by hand.
C. As A, and a preset also turns on personal-data requests: an Admin can export everything held about a person, and can erase a departed person's name from history by replacing it with "former member" (history stays otherwise unchanged).
X. Other (please specify)

[Answer]: C

## Q4. [Product owner] Does an operator need the organisation's consent before opening its knowledge for support?

The requirements leave this open (FR14.5, Open questions). Either way, every access is logged with operator, time, item and reason, and Admins can see the log.

A. Logging only. An operator gives a reason and opens the knowledge straight away.
B. Consent first. An Admin of the organisation must grant support access (for example for 24 hours) before an operator can open anything.
C. Logging only, and every Admin of the organisation is notified as soon as an operator opens a support session.
X. Other (please specify)

[Answer]: C

## Q5. [Tech lead] How is the first Admin of a new self-hosted install created?

On a self-hosted install there is no sign-up, and first-run setup creates the first Admin (US7.6, AC7.6.1). If whoever opens the new install first becomes Admin, anyone who reaches it before the installer could take it over.

A. A one-time setup code. The install prints a code in its log at first start (or reads one from the environment); first-run setup asks for it before creating the Admin. The code stops working once the Admin exists.
B. The first Admin's email comes from the environment. Only that address can complete first-run setup.
C. The first person to open the install becomes Admin. Simple, and acceptable on a private network.
X. Other (please specify)

[Answer]: C

## Q6. [Tech lead] How do operators sign in to the operator console?

Operator accounts sit outside every organisation (C9). The contracts leave the sign-in method and second factor open.

A. Email and password through the same authentication library, with a required second factor (an authenticator app code).
B. Google single sign-on restricted to the team's own domain, with a required second factor.
C. Email and password only, with no second factor.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Your answers:
- Joining (Q1): invitation only. An Admin invites each email with a role; Google, Microsoft and password sign-in all work only for invited addresses.
- Groups (Q2): a group carries one of the four roles; a member acts with the higher of their own role and their groups' roles.
- Privacy presets (Q3): a preset sets the sensitive-content policy and how long raw source content is kept, and turns on personal-data requests (export everything held about a person; erase a departed person, shown as "former member").
- Support access (Q4): logging only, and every Admin of the organisation is notified when an operator opens a support session.
- First self-hosted Admin (Q5): the first person to open a new self-hosted install becomes its Admin.
- Operator sign-in (Q6): email and password through the same authentication library, with a required authenticator-app code.

What I will assume unless you say otherwise:
- Invitations expire after 7 days; an Admin can resend or cancel one.
- 5 wrong passwords within 15 minutes block password sign-in for that account for 15 minutes.
- A role change or deactivation applies from the person's next request; deactivation also ends their sessions, so their chat identity gets no knowledge.
- The organisation's last active Admin cannot be demoted or deactivated.
- Service accounts can be Reader or Contributor only (agents never approve); the token is shown once at creation, does not expire, and an Admin can revoke it.
- Groups contain people only; a group with the Reader role cannot be an item's owner.
- Erasing a person clears their name and email from their account; history keeps their id and shows "former member"; item content is not changed (an owner proposes that change if needed).
- With no preset chosen, raw content is kept, visible only to Admins, with no time limit. The GDPR and UK GDPR presets keep raw content for 90 days.
- The organisation's default review period starts at 90 days.
- A brand colour needs a contrast ratio of at least 4.5:1 against both the light and the dark theme.
- First-run setup on a self-hosted install is open only while the organisation has no Admin.
- A suspended organisation is refused from its next request, and its background work is skipped.
- An Admin links a Slack or Teams workspace; a workspace already linked to another organisation is refused.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
