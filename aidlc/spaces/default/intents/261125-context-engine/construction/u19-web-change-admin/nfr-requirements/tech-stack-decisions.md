# Tech Stack Decisions: U19 u19-web-change-admin

Project rule: use established, proven libraries instead of building our own. The web app already uses React, Vite and the authentication library's React client (`web/package.json`); the design system is settled in `inception/refined-mockups/design-system-mapping.md`.

| ID | Decision | Choice | Why | Alternatives rejected |
|---|---|---|---|---|
| NFR12.1 | Page routing | React Router, path routing | Proven; needed for the path routes and deep links in the functional design | Keep hash routing (no deep links that look like the design's addresses); write our own router (project rule) |
| NFR12.2 | Components and styling | shadcn/ui on Radix primitives, Tailwind | Settled in the design-system mapping; Radix gives keyboard handling and ARIA | — (settled upstream) |
| NFR12.3 | Rich-text editor and @-mentions | Tiptap with its mention extension | Settled in the design-system mapping | — (settled upstream) |
| NFR12.4 | SVG logo sanitising (server) | DOMPurify run on the server with a DOM implementation | Widely used, maintained sanitiser | Hand-written filter (project rule); refusing SVG (the mockup allows a logo, SVG is the common format) |
| NFR12.5 | Everything served from our containers | Fonts and icons bundled into the web build; no CDN at run time | NFR12 portability, NFR6.2 | Public CDNs |
| NFR8.1 | Browsers [Q1] | The latest two versions of Chrome, Edge, Firefox and Safari, on desktop and phones (iOS Safari, Android Chrome) | Person's choice | Older versions (more work), Chrome and Edge only |
| NFR8.2 | Screen sizes | 320 px to large desktop with no sideways scrolling; 200% zoom works | NFR8; AC3.10.1, AC3.10.3 | — |
| NFR7.1 | Accessibility standard | WCAG 2.1 AA on every U19 screen and state | NFR7 | — |
| NFR7.2 | Automated accessibility check [Q2] | axe-core run in the component tests on every screen and state; any violation fails the build | Person's choice; proven checker | Automated only, manual only |
| NFR7.3 | Manual accessibility pass [Q2] | Keyboard-only and screen-reader pass (VoiceOver on Safari, NVDA on Firefox or Chrome) on each screen, at 320 px, 768 px and 1280 px, before the unit's checkpoint; results recorded in a checklist with the unit | Person's choice; catches what automated checks miss | — |
| NFR11.1 | Tests first | Vitest with Testing Library and jsdom for the screens (already in the repository); Vitest for the server routes; each failing test written before its code | NFR11, team practice | — |
| NFR11.2 | Coverage | At least 80% line coverage for the web package and for U19's server code; CI blocks the merge below it | NFR11 | — |

## Sources

- `inception/requirements-analysis/requirements.md` (NFR7, NFR8, NFR11, NFR12).
- `inception/refined-mockups/design-system-mapping.md`, `accessibility-checklist.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md`, `frontend-components.md`.
- Answers in `nfr-requirements-questions.md` [Q1] [Q2].
