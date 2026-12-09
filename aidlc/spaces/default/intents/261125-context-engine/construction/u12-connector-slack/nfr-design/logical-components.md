# Logical Components — U12 Slack connector

Where each NFR design applies, for Infrastructure Design. Designs are in `security-design.md`; workflows in `../functional-design/functional-spec.md`. U12 is a library (kind library): it runs inside U8's `api` and `worker` processes. It adds no service or container; its only storage change is one new U8 table, `push_pending_changes` (BR5.7, NFR12.22).

## Components

| Component | Lives in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| Slack connector entry | `connectors/src/slack/index.ts`, `manifest.ts`, listed in `connectors/src/registry.ts` | C4 operations; `pushSetup: 'manual'`; frozen BR1.4 permission list; checked by U8's start-up contract check | Kind refused at start-up if it fails the check; other kinds unaffected |
| Credentials and cursor checks | `credentials.ts`, `cursor.ts` | zod checks of bot token, signing secret and cursor; cursor size limits | One call; a bad cursor restarts a full listing of that connection |
| Web API client | `client.ts`, `schemas.ts`, `errors.ts` | `https://slack.com/api/<method>` over `ctx.fetch` for seven allowed methods; answer checks; `x-oauth-scopes` read; C4 error mapping | One request, mapped to one C4 error for that call |
| Channel listing | `scopes.ts` | Public and invited private channels, shared ones marked, never direct messages (25 s, 2,000) | One Admin's scope screen |
| History pass | `history.ts` | 30-day then 7-day window per chosen channel, join on `not_in_channel`, resumable position (45 s, max 50 channels) | One sync page of one connection; a vanished channel fails that connection's checks, named |
| Thread fetch | `thread.ts`, `markup.ts` | Thread replies to plain text with names, permalink; 5,000,000-character cap | One document, refused alone |
| Events | `events.ts` | Signature and age check, `url_verification` echo, one change per message event | That event; an invalid one changes nothing |
| U8 push limit for hand-set-up kinds | `api/src/access/rate-limits.ts`, `push-intake.ts` | `connectorPushTokenManual` (600 a minute) for `pushSetup: 'manual'` kinds | One connection's events; excess answered 429 and retried by Slack |
| U8 pending push changes | migration `0020_push_changes.ts`, `push-intake.ts`, `sync-handler.ts` | Per-connection store of ids from events (max 1,000), organisation-scoped, applied by the next sync run | One connection; a full store drops its oldest change, counted |

## Shared resources

- **`ctx.fetch` (U8).** The guarded HTTPS fetch U8 passes in; U12 adds no outbound path of its own.
- **Install keyring and push route (U8).** The bot token, signing secret and push secret are sealed and stored by U8; events arrive on U8's existing push route, with its per-address limit unchanged.
- **`push_pending_changes` (U8).** New; written only by the push intake and read and cleared only by the sync run. Only kinds whose verification returns `changes` use it.
- **Slack's per-workspace allowances.** Each method is limited per workspace (about 50 history reads a minute); the 50-channel cap keeps a check to about half of it (BR2.2).

## What Infrastructure Design needs from U12

- No new container, environment variable, secret or network rule. `slack.com` is public HTTPS, already allowed by `ctx.fetch`.
- One database migration (`0020_push_changes.ts`), run by the existing migration step.
- No new dependency.
- Instant events need the existing public push address (`PUBLIC_BASE_DOMAIN`, U8); without it, U12 runs on 2-minute checks only.
- Two new operator signals for the existing alerting: `ingestion_push_changes_dropped_total{kind}` and the existing `pushRejected{reason: 'rate-limited'}`, alerting when either rises for a hand-set-up kind.
- Setup help (U19) links the published app manifest, says to paste the push address into the app's Event Subscriptions page, to re-enable event delivery if Slack disables it, and to clear the address when the connection is removed.

## Sources

- `security-design.md`.
- `../nfr-requirements/security-requirements.md`, `../nfr-requirements/tech-stack-decisions.md` (NFR4.14, NFR10.11, NFR12.17 to NFR12.22, NFR13.12).
- `../../u11-connector-microsoft/nfr-design/logical-components.md`; `../../u8-ingestion-framework/nfr-design/logical-components.md`.
