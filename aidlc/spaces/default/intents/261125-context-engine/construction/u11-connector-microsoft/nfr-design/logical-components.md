# Logical Components — U11 Microsoft 365 connector

Where each NFR design applies, for Infrastructure Design. Designs are in `security-design.md`; workflows in `../functional-design/functional-spec.md`. U11 is a library (kind library): it runs inside U8's `api` and `worker` processes. It adds no service or container; its only storage change is two columns on U8's `push_subscriptions` table (NFR5.24).

## Components

| Component | Lives in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| Microsoft connector entry | `connectors/src/microsoft/index.ts`, listed in `connectors/src/registry.ts` | C4 operations; registry entry checked by U8's start-up contract check | Kind refused at start-up if it fails the check; other kinds unaffected |
| Credentials and cursor checks | `credentials.ts`, `cursor.ts` | zod checks of tenant, client, secret, cursor, subscription id; cursor size limit | One call; a bad cursor restarts a full listing of that connection |
| Token minting, permissions and cache | `token.ts`, `manifest.ts` | MSAL client credentials over `ctx.fetch`; `roles` claim against BR1.4; in-memory cache (max 1,000) | One process's cache; a lost cache only costs fresh token requests |
| Graph client | `client.ts`, `schemas.ts`, `errors.ts` | Fixed hosts over `ctx.fetch`, page-link host check, answer checks, the shared 403 fresh-token check, C4 error mapping | One request, mapped to one C4 error for that call |
| Scope listing | `scopes.ts` | Sites, libraries, OneDrives, folders, teams, channels, group chats, people, groups (25 s, 2,000 a kind) | One Admin's scope screen |
| Drive feeds | `drives.ts` | Delta per library or OneDrive (max 20), full listing | One sync page of one connection |
| Teams passes | `chats.ts`, `meetings.ts`, `html.ts`, `vtt.ts` | Channel and group-chat messages by time; transcripts (max 200 conversations) | One sync page; a refused Teams scope fails that connection's whole check, named (security design, Refused scopes) |
| Document fetch | `fetch-document.ts` | Files (text, or raw-only Office/PDF), threads, chat days, transcripts; 25 MB and 5,000,000-character caps | One document, refused alone |
| Push | `push.ts` | Drive-root subscriptions (max 10 feeds), random secret, constant-time check, validation echo | That connection's push; U8 falls back to 2-minute checks |
| U8 pending push token | migration `0019_push_pending.ts`, `push-service.ts`, `push-intake.ts`, `routes.ts` | Pending token column with 10-minute life; handshake answered before the subscription is stored; query passed to `verifyPush` | One connection's push setup; an active subscription is never touched by a failed renew |
| U8 raw-only documents | U8 sync handler, upload extractor | Office and PDF bytes extracted in U8's sandbox, kept only per policy | One document, skipped and counted |

## Shared resources

- **`ctx.fetch` (U8).** The guarded HTTPS fetch U8 passes in, also used by MSAL through U11's network adapter; U11 adds no outbound path of its own.
- **Install keyring and push route (U8).** The client secret and push secret are sealed and stored by U8; pushes arrive on U8's existing push route and its rate limits.
- **`push_subscriptions` (U8).** Gains `pending_token_hash` and `pending_since`; `token_hash` becomes nullable. Shared with every push kind; Google's rows are unaffected.
- **Process memory.** The token cache is per `api` or `worker` process, bounded at 1,000 entries.

## What Infrastructure Design needs from U11

- No new container, environment variable, secret or network rule. `login.microsoftonline.com`, `graph.microsoft.com` and Graph's download hosts are public HTTPS, already allowed by `ctx.fetch`.
- One database migration (`0019_push_pending.ts`), run by the existing migration step.
- Two new exact-pinned dependencies in `connectors/package.json`: `@azure/msal-node` and `html-to-text` (versions named in Code Generation's plan after checking their current releases).
- Webhook push needs the existing public push address (`PUBLIC_BASE_DOMAIN`, U8); without it, U11 runs on scheduled checks only.
- Setup help (U19) tells the Global Administrator to register an app, grant admin consent for exactly the BR1.4 application permissions, give the secret a short expiry, and, for Teams scopes, to have Microsoft's approval for the protected Teams APIs first.

## Sources

- `security-design.md`.
- `../nfr-requirements/security-requirements.md`, `../nfr-requirements/tech-stack-decisions.md` (NFR4.13, NFR10.10, NFR12.11 to NFR12.16).
- `../../u8-ingestion-framework/nfr-design/logical-components.md`; `../../u10-connector-google/nfr-design/logical-components.md`.
