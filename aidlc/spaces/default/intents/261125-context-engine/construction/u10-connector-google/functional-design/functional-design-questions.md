# Functional Design Questions — U10 Google Workspace connector

U10 is the Google Workspace connector: it reads Drive documents and Meet transcripts in the folders and meetings an Admin chose, through the standard connector contract U8 built (C4). Story: US1.1 (FR5.2, FR12.4). The Settings screens are U19; extraction into proposals is U9.

Already settled and carried forward, not asked again:
- The connector follows C4 as built in U8 (`connectors/docs/connector-contract.md`): `describeScopes`, `testConnection` (returns the provider's tenant id), `listChanges` with an opaque cursor and deletions, `fetchDocument` returning plain text and optional raw bytes, and, for push, `subscribe`, `renew`, `unsubscribe`, `verifyPush`. It makes network calls only through U8's guarded `fetch`, never logs, and never touches the database or the API.
- Credentials are fields an Admin types into Settings (`credentialFields`); U8 stores them sealed and passes them in. There is no sign-in redirect in the core.
- U8 owns scheduling, the 15-minute safety check (2 minutes where push is impossible), "Sync now", health and failure rules (refused access fails at once; three passing failures in a row fail), content hashing, de-duplication by hash, deletions kept as marked, and the sensitive-content policy for raw bytes.
- One Google tenant belongs to one organisation; a tenant already connected elsewhere is refused (U8, `externalAccountId`).
- A document fetch that fails, or breaks the contract (text over 5,000,000 characters, raw bytes over 25 MB), is skipped and counted; the sync goes on.

## Q1. [Product owner] How the organisation gives the engine access to Google Workspace

Google offers two ways for a server to read a whole organisation's Drive and Meet content. The engine's Settings can only take typed-in fields (no "Sign in with Google" button for connections), and it must work on a self-hosted copy with no public address. Which way should the Admin connect?

A. A Google service account with domain-wide delegation: a Google Workspace super admin creates it in the Google console, allows it read-only access, and pastes its key file and their own admin email into Settings. Works without a public address; reads every file the chosen folders hold, whoever owns it
B. A person's own Google sign-in (OAuth consent): the engine reads what that one person can see. Needs a new sign-in redirect in the core (a change to U8 and U2) and a public address for the redirect
C. Offer both: A by default, B for organisations that cannot create a service account
X. Other (please specify)

[Answer]: A

## Q2. [Product owner] What "a folder" covers in Drive

AC1.1.2 says only documents in the chosen Drive folders are read. Folders hold subfolders, and organisations also keep files in shared drives. What does choosing a folder include?

A. The folder and everything under it, at any depth; whole shared drives can be chosen like folders
B. Only the files directly in the folder (subfolders must be chosen one by one); shared drives as above
C. As A, but shared drives are not offered (My Drive folders only)
X. Other (please specify)

[Answer]: A

## Q3. [Product owner] Which kinds of Drive files are read

The connector has to hand over plain text. Google Docs, Sheets and Slides can be exported as text by Google itself. Uploaded files (PDF, Word, PowerPoint, Excel) need their text pulled out; U8 already has a sandboxed extractor for uploads, but connectors cannot use it today without a small change to the core. Which files should U10 read?

A. Google Docs, Sheets and Slides, plus plain-text and Markdown files, in this unit; PDFs and Office files are skipped and counted, and taking them through U8's extractor is a follow-up change to U8
B. All of the above including PDFs and Office files now: U10 hands over the raw file and U8 runs its extractor on it (U8's contract changes: text becomes optional when raw bytes are given)
C. Google Docs only
X. Other (please specify)

[Answer]: A

## Q4. [Product owner] Which meetings' transcripts are read

FR12.4 says Admins choose which meetings each connection reads. Google keeps a Meet transcript as a Google Doc in the organiser's Drive and also lists it through the Meet API by meeting. How does the Admin choose meetings?

A. By organiser: the Admin picks people (or groups) whose meetings' transcripts are read; every meeting they organise is included
B. By Drive folder only: transcripts are read when they land in a chosen folder (no separate meeting choice; simplest, but transcripts sit in each organiser's own "Meet Recordings" folder)
C. Every meeting in the organisation that has a transcript
X. Other (please specify)

[Answer]: A

## Q5. [Product owner] Who may see knowledge taken from a Drive file

The engine reads every file in a chosen folder through the service account, including files the file's owner shared with only a few people. Once content becomes a proposal and then an approved item, the organisation's readers see it (excerpts behind items follow the item's visibility, FR12.2). Should Drive sharing limit what is read?

A. No: the Admin's choice of folder is the decision; everything in a chosen folder is read. Settings warns the Admin when choosing a folder
B. Read only files shared with the whole organisation (or more widely); files shared with named people only are skipped and counted
C. As B, but the Admin can switch a folder to "read everything" when choosing it
X. Other (please specify)

[Answer]: A

## Q6. [Developer] Instant updates from Google

U8 lets a connector add push so changes arrive in seconds instead of at the next safety check. Drive can call the engine's public address when files change (subscriptions expire after about a day and must be renewed); a self-hosted copy without a public address falls back to checking every 2 minutes. Meet transcripts have no simple push. What should U10 do?

A. Drive push (webhook) where the install has a public address, renewed by U8; Meet transcripts found by the regular check
B. No push in this unit: Drive and Meet are both found by the regular check (every 2 minutes); push is a later change
C. Drive push as A, and Meet through Google's Workspace Events API (needs a Google Cloud Pub/Sub topic the organisation sets up)
X. Other (please specify)

[Answer]: A
