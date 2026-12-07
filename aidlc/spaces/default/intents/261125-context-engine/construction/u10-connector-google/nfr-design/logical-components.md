# Logical Components — U10 Google Workspace connector

Where each NFR design applies, for Infrastructure Design. Designs are in `security-design.md`; workflows in `../functional-design/functional-spec.md`. U10 is a library (kind library): it runs inside U8's `api` and `worker` processes and adds no service, container, table or route.

## Components

| Component | Lives in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| Google connector entry | `connectors/src/google/index.ts`, listed in `connectors/src/registry.ts` | C4 operations; registry entry checked by U8's start-up contract check | Kind refused at start-up if it fails the check; other kinds unaffected |
| Credentials and cursor checks | `credentials.ts`, `cursor.ts` | zod checks of key, email, cursor, subscription id | One call; a bad cursor restarts a full listing of that connection |
| Subject resolution | `subjects.ts` | Who may be acted as, confirmed in the Workspace | One connection's scope option, skipped when unreadable |
| Token minting and cache | `token.ts` | Signed JWT, token exchange, in-memory cache (max 1,000) | One process's cache; a lost cache only costs fresh token requests |
| Google REST client | `client.ts`, `schemas.ts`, `errors.ts` | Fixed hosts over `ctx.fetch`, answer checks, error mapping | One request, mapped to one C4 error for that call |
| Scope listing | `scopes.ts` | Folders, shared drives, people, groups (25 s, 2,000 a kind) | One Admin's scope screen |
| Listing and feeds | `listing.ts`, `meet.ts` | Drive feeds (max 40), full listing, Meet transcripts | One sync page of one connection |
| Document fetch | `fetch-document.ts` | Docs, Sheets, Slides, text; 25 MB and 5,000,000-character caps | One document, refused alone |
| Push | `push.ts` | Drive channels, random secret, constant-time check | That connection's push; U8 falls back to 2-minute checks |
| BR5.7 re-subscribe | U8 `worker/src/ingestion/` push-setup handler | On `renew` not-supported: `plan()` adds a fresh push token and callback; the worker unsubscribes, subscribes afresh and seals the new secret | One connection's push; a failed unsubscribe never blocks the fresh subscribe |

## Shared resources

- **`ctx.fetch` (U8).** The guarded HTTPS fetch U8 passes in; U10 adds no outbound path of its own.
- **Install keyring and push route (U8).** The service-account key and push secret are sealed and stored by U8; pushes arrive on U8's existing push route.
- **Process memory.** The token cache is per `api` or `worker` process, bounded at 1,000 entries.

## What Infrastructure Design needs from U10

- No new container, environment variable, secret or network rule. Google's hosts are public HTTPS, already allowed by `ctx.fetch`.
- One new exact-pinned dependency in `connectors/package.json`: `jose` (the version is named in Code Generation's plan after checking its current release).
- Webhook push needs the existing public push address (`PUBLIC_BASE_DOMAIN`, U8); without it, U10 runs on scheduled checks only.
- Setup help (U19) tells the super admin to create the service account, grant domain-wide delegation for exactly the BR1.4 scopes, and enable the Drive, Sheets, Meet and Admin SDK APIs in the Google Cloud project.

## Sources

- `security-design.md`.
- `../nfr-requirements/security-requirements.md`, `../nfr-requirements/tech-stack-decisions.md` (NFR4.12, NFR10.9, NFR12.7 to NFR12.9).
- `../../u8-ingestion-framework/nfr-design/logical-components.md`.
