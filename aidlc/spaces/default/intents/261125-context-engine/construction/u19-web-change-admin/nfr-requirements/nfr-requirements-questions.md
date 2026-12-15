# NFR Requirements Questions: U19 u19-web-change-admin

Context: U19 builds most of the web app's screens and 14 small API additions (`functional-design/functional-spec.md`). The project's NFRs already fix accessibility (NFR7, WCAG 2.1 AA), screen sizes (NFR8, 320 px up), security (NFR5), privacy (NFR6), isolation (NFR14) and tests first with 80% coverage (NFR11). These questions settle only what the web app adds.

## Q1. [Product] Which browsers must the web app support?

A. The latest two versions of Chrome, Edge, Firefox and Safari, on desktop and on phones (iOS Safari, Android Chrome)
B. A above, plus older versions up to three years back
C. Chrome and Edge only
X. Other (please specify)

[Answer]: A

## Q2. [Quality] How is WCAG 2.1 AA (NFR7) checked for U19's screens?

A. An automated accessibility check (axe) on every screen and state in the test suite, failing the build on any violation, plus a manual keyboard and screen-reader pass on each screen before the unit's checkpoint
B. Automated check only
C. Manual pass only
X. Other (please specify)

[Answer]: A

## Q3. [Product] How quickly must screens load?

A. The first screen is usable within 3 seconds on a mid-range phone over 4G and within 1.5 seconds on a laptop over broadband (95% of loads); the first download is at most 300 KB compressed, with the editor and the operator console loaded only when opened
B. No fixed target; keep it reasonable
C. Stricter: 1.5 seconds on a phone over 4G
X. Other (please specify)

[Answer]: B
