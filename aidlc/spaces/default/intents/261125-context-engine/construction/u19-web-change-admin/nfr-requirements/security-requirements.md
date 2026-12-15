# Security Requirements: U19 u19-web-change-admin

| ID | Requirement | Pass criterion | Source |
|---|---|---|---|
| NFR5.1 | The server decides every permission; the screens only hide what a role cannot use | Each new route (CC1 to CC14) has tests for every refused role (`401`, `403`) written before the route; no screen relies on hiding a control for safety | NFR5 |
| NFR5.2 | Sign-in stays with the established authentication library U2 uses | No password, token or session handling in U19's code; the session cookie stays `HttpOnly`, `Secure`, `SameSite=Lax`; U2's origin check covers every new state-changing route | NFR5; AC6.2.2; project rule (proven libraries) |
| NFR5.3 | No secret reaches the browser or the repository | No key, token or credential in the web bundle or in source; AI keys and connection credentials are write-only fields, never shown again ("set on <date>"); a test asserts no answer U19 renders contains a key value | NFR5; AC6.6.3; project rule |
| NFR5.4 | The web pages refuse injected script | Served with a Content-Security-Policy allowing scripts only from the page's own origin (no inline script, no `eval`), `frame-ancestors 'none'`, and `X-Content-Type-Options: nosniff`; item text is rendered as text, never as HTML | NFR5 |
| NFR5.5 | Uploaded logos cannot carry script | CC7 accepts PNG, WebP and SVG up to 512 KB, checks the file's real type, sanitises SVG with an established sanitiser and refuses one it cannot clean; logos are served as images with their own type and a sandboxing CSP | NFR5; CC7 |
| NFR5.6 | Public sign-up routes reveal nothing about other organisations | CC10 and CC11 answer only "available or not" with a suggestion; 60 calls a minute per client address, then `429`; sign-in never says whether an email exists in another organisation | NFR5, NFR14; AC7.3.1; CC10, CC11 |
| NFR5.7 | Inputs are checked at every boundary | Each new route validates its body and query with the API's schema validation and refuses unknown fields with `422` | NFR5; CC1 to CC14 |
| NFR5.8 | The operator console is a separate place | It is served only at the operator address, calls only the operator API, and customer sessions cannot reach it; every support view shows the "Support access: recorded" banner | NFR5; AC7.4, AC7.5 |
| NFR6.1 | Raw content stays with Admins | The screens show the full raw source only from the Admin-only answer; others see the excerpt | NFR6; AC6.5.1 |
| NFR6.2 | Nothing of an organisation's knowledge leaves the app | No third-party scripts, fonts, analytics or error reporting; the browser console never logs item or source content | NFR6 |
| NFR6.3 | Nothing is kept on the device | Only the person's theme choice is stored in the browser; drafts stay on the server (functional design Q3) | NFR6 |
| NFR9.1 | History and logs stay read-only | No screen offers edit or delete for history, the support access log or the Admin activity record; retry and discard of a dead letter are recorded in the Admin activity record | NFR9; AC7.5.3 |
| NFR14.1 | Organisation separation holds for every new route | Every new route reads and writes through row-level security, and each has an isolation test proving one organisation cannot read or change another's data | NFR14 |

## Threats considered

| Threat | Where | Control |
|---|---|---|
| Script injected through item text, a mention or an SVG logo | Editor, proposal view, Brand | NFR5.4, NFR5.5 |
| Cross-site request on a decision or a settings change | All state-changing routes | NFR5.2 (cookie and origin check) |
| Guessing which organisations exist from the sign-up check | CC11 | NFR5.6 (rate limit, nothing returned beyond availability) |
| A Contributor reaching Admin data by calling routes directly | CC1 to CC14 | NFR5.1 |
| People's emails gathered from the owner picker | CC5 | Names only, no emails (CC5) |

## Sources

- `construction/u19-web-change-admin/functional-design/functional-spec.md` (WF2, WF5, WF8, WF10, CC1 to CC14).
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14).
- `inception/contract-design/contract-summary.md` (origin check, operator API).
