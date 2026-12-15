# Security Design: U19 u19-web-change-admin

Implements `nfr-requirements/security-requirements.md` for the screens in `functional-design/functional-spec.md` and the API additions CC1 to CC14. No new trust model: the api's existing request pipeline (organisation from the address, session from the authentication library, origin check, role check, rate limits) is reused for every new route.

## Permission checks (NFR5.1, NFR5.7, NFR14.1)

- Each new route is declared with its route class and minimum role in the api's existing route table, so the pipeline refuses wrong roles (`401`, `403`) before the handler runs. CC10 and CC11 use the existing `public` class at the bare service address only; CC14 uses the `operator` class.
- Bodies and queries are validated with the api's schema validation built from `api/openapi/v1.yaml` (unknown fields `422`).
- Reads and writes go through the organisation-scoped database transaction, so row-level security applies; CC14 reads storage across organisations only through the operator API, as U2's console routes already do.
- Tests written first, per route: one per refused role, one per validation error, one isolation test (organisation A cannot read or change B's rows); the isolation check script (`scripts/check-isolation.ts`) is extended with the new routes.

## Sign-in and sessions (NFR5.2)

- Unchanged: the authentication library's cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, 7 days, renewed daily by use) and the origin check on every state-changing request, multipart included (CC7 is a POST through the same pipeline; a test sends it with a foreign `Origin` and expects `403`).
- The session-ended banner (WF2) opens `/sign-in?close=1` in a new tab; after sign-in that page closes itself. The original tab learns of the new session from `GET /me`, never from shared browser storage.

## Secrets (NFR5.3)

- Write-only fields: AI keys and connection credentials are sent in requests and never read back; answers carry only "set" and a date (the existing U4 and U8 shapes). The web build has no environment secrets: its only configuration is the page's own origin.
- A test renders AI model and Connections settings with answers that contain every field the API returns and asserts no field named like a secret value is shown.

## Security headers (NFR5.4, NFR5.8)

The headers move from the shared `(routes)` snippet into a `(security-headers)` snippet that both `(routes)` and the operator site block in `deploy/Caddyfile.hosted` import, so the operator console gets the same protection:

| Header | Value |
|---|---|
| Content-Security-Policy | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| X-Content-Type-Options | `nosniff` |
| Referrer-Policy | `same-origin` |
| Strict-Transport-Security | deployed copies only (unchanged) |

- **Scripts:** only the page's own files; no inline script and no `eval` (Vite's production build needs neither).
- **Styles:** `'unsafe-inline'` for styles only. Radix's scroll lock and the Tiptap editor insert `<style>` elements at run time. Tiptap is set to `injectCSS: false` and styled from our own CSS; the scroll lock cannot be configured. Inline styles cannot run code, so this trade-off is accepted, and script stays strict.
- **Item text** is rendered as text by React; the editor stores the type's fields, never HTML, and mentions become links by id.
- A deploy test loads one page and one API answer through Caddy and checks each header, on both the organisation address and the operator address.

## Logo upload and serving (NFR5.5)

| Step | Design |
|---|---|
| Upload (CC7) | Admin only, multipart, at most 512 KB. The real type is read from the file's first bytes (PNG and WebP signatures, or an XML root `<svg>`), never from the name or the sent type. |
| SVG cleaning | DOMPurify with its SVG profile, run on the server over jsdom (jsdom moves from a development dependency to a dependency of `api`). Removed: `script`, `foreignObject`, `style` elements, every `on*` attribute, and every `href` or `xlink:href` not starting with `#`. If DOMPurify reports anything removed, the upload is refused with `422` ("This SVG contains parts we cannot accept") rather than stored altered. |
| Storage | Object store key `organisations/<organisationId>/logo/<random id>`; a row in `organisation_logos` (organisation, key, type, size, created) under row-level security. |
| Saving the choice | `PUT /settings/organisation` accepts a `logoRef` only when it is a row of this organisation's `organisation_logos`; anything else is `422`. Older logo rows are deleted by the same request (object removal by job). |
| Serving | `GET /organisation/logo` (signed-in people of the organisation) streams the current logo with its stored type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, `Cache-Control: private, max-age=300`. The screens show it with `<img>`, which never runs script in an SVG. |

This is one more additive route; it is listed with CC7 as CC7b in the functional design's contract changes at Code Generation.

## Public sign-up routes (NFR5.6)

- CC10 and CC11 answer only at the bare service address and only on the hosted service.
- CC11 reveals only whether an address is taken, which `POST /signup` already reveals. It never says which organisation holds it.
- A new limit, `signupCheckIp`: 60 a minute per client address, kept in the shared `rate_limit_counters` table like the others. The client address is the one the pipeline already derives: Caddy's forwarded-for header, believed only from `TRUSTED_PROXIES`. Over the limit: `429` with `Retry-After`.

## Directory (CC5)

Names and ids only, at most 20, active people and groups of the caller's organisation; no email, no role beyond `canOwn`. Readers and service accounts are refused.

## Privacy (NFR6.1 to NFR6.3)

- The raw source is shown only when the API answer contains it (Admins).
- No third-party script, font, analytics or error reporting; the CSP blocks other origins anyway.
- ESLint's `no-console` rule is turned on for `web/src`. The single allowed logger writes only the problem code and request id. CI enforces both.
- Browser storage holds only the theme choice (`localStorage` key `ce.theme`); a test asserts nothing else is written.

## Read-only records (NFR9.1)

The support access log and the Admin activity record are rendered without edit or delete controls. The API has no such routes. Dead-letter retry and discard write Admin activity entries (`dead-letter.retried`, `dead-letter.discarded` with the reason).

## Sources

- `construction/u19-web-change-admin/nfr-requirements/security-requirements.md`, `performance-requirements.md`, `tech-stack-decisions.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (WF2, WF5, WF8, CC1 to CC14, deployment change).
- `inception/contract-design/contract-summary.md` (route classes, operator API, origin rules).
- Existing code checked: `deploy/caddy-routes.caddy`, `deploy/Caddyfile.hosted`, `api/src/access/rate-limits.ts`, `api/src/access/pipeline.ts`, `api/src/auth.ts`.
