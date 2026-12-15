# Functional Design Questions: U19 u19-web-change-admin

Unit: U19, the change and admin screens of the web app (ui, L): S4 Reviews and proposal detail, S5 Editor, S9 Settings, S11 Notification settings, S12 First-run setup, sign-in, the hosted screens S14 to S18, and narrow layouts (`inception/units-generation/unit-of-work.md`). Stories: US1.1 to US1.5, US1.9, US2.1 to US2.4, US2.7 to US2.10, US2.13, US3.10, US5.1, US6.1 to US6.7, US7.2 to US7.5, US7.7 (`unit-of-work-story-map.md`, `inception/user-stories/stories.md`).

Already settled, so not asked: the screens and their states (`inception/refined-mockups/mockups.md`, `interaction-spec.md`), shadcn/ui on Radix with Tailwind, Tiptap for the editor, light and dark themes, organisation brand (`design-system-mapping.md`), WCAG 2.1 AA and 320 px layouts (NFR7, NFR8), several-owner approval rules (U6), and the API routes the earlier units built (`api/openapi/v1.yaml`, `operator.yaml`). The dead-letter list, retry and discard for Admins exist only as an in-process interface (C7); U19 adds the three Admin routes they need, as contract concern R-04 placed the screen here.

## Q1. [Product] Who builds the app shell (top bar, navigation, theme switch, notifications bell, account menu)?

The mockups give the shell to U18 (explore screens), but U18 is built last (B17) and every U19 screen sits inside the shell. Today the web app has only U1's plain pages.

A. U19 builds the whole shell now; U18 later adds its screens (Map, List, My items, Ask) into it
B. U19 builds a minimal shell (top bar with Reviews and Settings, account menu); U18 builds the full one later and U19's screens move into it
X. Other (please specify)

[Answer]: A

## Q2. [Delivery] U19 is the largest unit (about 30 stories, 11 screens). How should it reach `main`?

The team keeps branches to one or two days, while the project rule opens one pull request at the end of each unit.

A. One branch and one pull request at the end of the unit, as for every unit so far
B. Split U19 into three units, each with its own checkpoint and pull request: (1) shell, Reviews and the Editor; (2) Settings, notification settings, first-run setup and sign-in; (3) the hosted screens S14 to S18
X. Other (please specify)

[Answer]: A

## Q3. [Product] When someone's session runs out while they are editing, how is their unsaved text kept (AC6.1.3)?

Drafts already save on the server (U6). A session can expire between two saves.

A. Save the draft to the server a few seconds after each pause in typing, and also keep a copy in the browser until the server has it; after signing in again, the editor offers to restore it
B. Server drafts only, saved every few seconds; at most the last few seconds can be lost
C. Browser copy only, until the person submits
X. Other (please specify)

[Answer]: B

## Q4. [Delivery] The plan's Definition of Done asks for non-technical colleagues to try the approval and editing screens (risk R-5). How does that fit the unit?

A. You run the sessions after this unit is built; what people struggle with is fixed or logged as follow-up work; the unit's checkpoint does not wait for them
B. The sessions happen before the unit's checkpoint, and fixes for what they find go into this unit
X. Other (please specify)

[Answer]: A
