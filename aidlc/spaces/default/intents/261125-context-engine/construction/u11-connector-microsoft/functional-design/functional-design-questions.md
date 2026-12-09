# Functional Design Questions — U11 Microsoft 365 connector

U11 is the Microsoft 365 connector: it reads SharePoint and OneDrive documents, Teams chat and Teams meeting transcripts in the scopes an Admin chose, through the standard connector contract U8 built (C4). Story: US1.2 (FR5.3, FR12.4). The Settings screens are U19; extraction into proposals is U9.

Already settled and carried forward, not asked again:
- The connector follows C4 as built in U8 and extended in U10 (`connectors/docs/connector-contract.md`): `describeScopes`, `testConnection` (returns the provider's tenant id), `listChanges` with an opaque cursor and deletions, `fetchDocument` returning plain text and optional raw bytes, and, for push, `subscribe`, `renew` (throwing `not-supported` means "subscribe afresh"), `unsubscribe`, `verifyPush`. It makes network calls only through U8's guarded `fetch`, never logs, and never touches the database or the API.
- Credentials are fields an Admin types into Settings (`credentialFields`); U8 stores them sealed and passes them in. There is no sign-in redirect in the core.
- U8 owns scheduling, the 15-minute safety check (2 minutes where push is impossible), "Sync now", health and failure rules (refused access fails at once; three passing failures in a row fail), content hashing, de-duplication by hash, deletions kept as marked, and the sensitive-content policy for raw bytes.
- One Microsoft 365 tenant belongs to one organisation; a tenant already connected elsewhere is refused (U8, `externalAccountId`).
- A document fetch that fails, or breaks the contract (text over 5,000,000 characters, raw bytes over 25 MB), is skipped and counted; the sync goes on.
- As for Google (U10 Q5 A): everything in a chosen scope is read whatever its own sharing; the Admin's choice is the decision, and Settings warns them when they choose.
- As for Google (U10 Q6 A): instant updates where the install has a public address, for the sources Microsoft can push simply; everything else is found by U8's regular check.

## Q1. [Product owner] How the organisation gives the engine access to Microsoft 365

AC1.2.1 says Alex connects with tenant admin consent. Settings can only take typed-in fields (no "Sign in with Microsoft" button for connections), and it must work on a self-hosted copy with no public address. Which way should the Admin connect?

A. An app registration in Microsoft Entra with read-only application permissions, which a Global Administrator consents to for the whole tenant; the Admin pastes the tenant id, the app's client id and a client secret into Settings. Works without a public address; reads everything in the chosen scopes, whoever owns it
B. As A, but with a certificate (its private key pasted into Settings) instead of a client secret: no secret that expires every year or two, a little more setup
C. A person's own Microsoft sign-in (delegated consent): reads only what that one person can see. Needs a new sign-in redirect in the core (a change to U8 and U2) and a public address for the redirect
X. Other (please specify)

[Answer]: A

## Q2. [Product owner] What a SharePoint or OneDrive "folder" covers

FR12.4 says Admins choose the folders each connection reads. SharePoint holds sites, each with document libraries and folders; every person also has a OneDrive. What can the Admin choose?

A. SharePoint sites, document libraries, or folders inside them, and a person's OneDrive or a folder in it; each choice includes everything under it, at any depth
B. Whole SharePoint sites or document libraries, and whole OneDrives only (no single folders)
C. SharePoint only, as in A; OneDrive is not offered
X. Other (please specify)

[Answer]: A

## Q3. [Product owner] Which Teams chat is read

FR5.3 says "Teams chat", and AC1.2.2 says only the chosen Teams channels are read. Teams also has one-to-one and group chats, which people treat as private. Which chat should U11 read?

A. Messages in the team channels the Admin picks, with their replies; one-to-one and group chats are never read
B. Channels as in A, plus group chats the Admin picks by name
C. Channels as in A, plus every chat of people the Admin picks
X. Other (please specify)

[Answer]: B

## Q4. [Product owner] Which kinds of files are read

The connector has to hand over plain text. Unlike Google, almost everything in SharePoint and OneDrive is a Word, PowerPoint, Excel or PDF file, and Microsoft gives no plain-text export for them. U8 already has a sandboxed extractor for uploads, but connectors cannot use it today (Google skips these files for the same reason, U10 BR4.4). Which files should U11 read?

A. Word, PowerPoint, Excel and PDF files, plus plain-text and Markdown files: U11 hands over the raw file and U8 runs its upload extractor on it. This needs a small additive change to U8 and C4 in this unit's Code Generation (text becomes optional when raw bytes are given); Google can then use it later too
B. Plain-text and Markdown files only, as for Google; Office and PDF files are skipped and counted until a separate U8 change (little of a typical SharePoint would be read)
C. As A, but without PDFs
X. Other (please specify)

[Answer]: A

## Q5. [Product owner] Which meetings' transcripts are read

FR12.4 says Admins choose which meetings each connection reads. Microsoft keeps a Teams transcript with the meeting's organiser; meetings held in a team channel also belong to that channel. For Google the Admin chose meetings by organiser (U10 Q4 A). How does the Admin choose meetings here?

A. By organiser, as for Google: the Admin picks people (or groups) whose meetings' transcripts are read
B. By channel: transcripts of meetings held in the chosen Teams channels only
C. Both: meetings organised by chosen people or groups, and meetings held in chosen channels
X. Other (please specify)

[Answer]: C
