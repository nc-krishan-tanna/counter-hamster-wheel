# Accessibility Check: U19 u19-web-change-admin (manual pass, NFR7.3)

For the person to fill in before the unit's checkpoint. The automated check (axe-core, NFR7.2) already runs in the component tests on every U19 screen and state and blocks the build on any violation; it cannot judge colour contrast (jsdom has no layout), reading order as heard, or how a screen feels by keyboard. That is what this pass covers.

**How to run it**

- Build and start the stack (`docker compose up -d --wait`), sign in at `https://acme.localhost` as each role the screen needs, and use the operator address for S18 in the hosted shape.
- Screen readers: VoiceOver on Safari (macOS) and NVDA on Firefox or Chrome (Windows).
- Widths: 320 px, 768 px and 1280 px (browser responsive mode). Check both light and dark themes once per screen.
- Mark each cell `pass`, `fail` (with a note) or `n/a`. Record failures as follow-ups before the checkpoint.

## Global checks (once, at each width)

| Check | 320 px | 768 px | 1280 px | Notes |
|---|---|---|---|---|
| "Skip to content" is the first Tab stop and moves focus to the main area | | | | |
| Every control is reachable by Tab in visual order, with a visible focus ring | | | | |
| No keyboard traps; dialogs and the menu panel trap focus, close on Escape and return focus to the control that opened them | | | | |
| Text contrast 4.5:1, controls 3:1, in light and dark themes and with a brand colour set | | | | |
| Risk, status and states are given in words as well as colour or icon | | | | |
| No horizontal scrolling at 320 px; works at 200% and 400% zoom | | | | |
| Touch targets at least 44 × 44 px on narrow screens | | | | |
| Saves, checks and results are announced (polite live regions); errors are announced and linked to their fields | | | | |
| Session ended: the banner is announced, "Sign in again" opens a new tab, the typed text is still there on return | | | | |
| Theme switch: follows the device, the manual choice is kept, menu items announce their checked state | | | | |

## Per screen

Each screen is checked with keyboard only and with a screen reader, at each width.

| Screen | What to check | Keyboard 320 / 768 / 1280 | Screen reader 320 / 768 / 1280 | Notes |
|---|---|---|---|---|
| Shell (top bar, navigation) | Organisation name link, navigation landmark "Main"; below 768 px the "Menu" button opens the panel; Settings only for Admins; Upload a file only for Contributors and above | | | |
| S4 Reviews list | h1 "Reviews"; filter buttons announce pressed state; each row reads risk in words, title, origin, date and status; "Show more" | | | |
| S4 Proposal detail | Before and after read as "Before"/"After" (wide) or "Removed"/"Added" (narrow); Impact first on narrow screens; decision is a radio group with a legend; reason required named; out-of-date version choice; reject and override confirmations; already-decided message announced | | | |
| S5 Editor (new, change, revise) | Focus moves to the first error on submit; owner picker follows the combobox pattern (arrows, Enter, Escape) and reads why a Reader cannot be picked; @ mention list works by arrows, Enter and Escape; suggested links are checkboxes; impact preview and draft status are announced; "May be out of date" read out | | | |
| Upload dialog | File field labelled; processing, current and unreadable (with reason) announced; too-large refusal read out | | | |
| S9 Settings: tabs | Tabs follow the tabs pattern (arrows move between tabs); each panel has its heading order right | | | |
| S9 Connections | Each connection's state read in words with its last sync; "Failing for over an hour" banner announced; buttons name their connection; scopes and reconnect dialogs; remove confirmation | | | |
| S9 People and roles | Table with row and column headers; role selects name their person; deactivate confirmation reads what the person owns; invitations resend and cancel name their email | | | |
| S9 Privacy | Preset radios and the preview text; switching to excerpts asks about stored raw content, with the error linked | | | |
| S9 AI model | Key field is write-only and reads "Key set on ..."; the connection test result is announced | | | |
| S9 Brand | Logo file field and current logo alt text; colour contrast refusal read under the field | | | |
| S9 Background jobs | Table with headers; Retry and Discard name their job; discard needs a reason | | | |
| S17 Support access (hosted) | Read-only list; no controls | | | |
| Admin activity record | h1, back link, entries readable in order | | | |
| S11 Notifications | Grid as a table with row and column headers; web app checkbox announced as always on; email switches announced; save failure announced and the switch put back | | | |
| S12 First-run setup | "Step N of 4" in text; step list reads done, skipped, current, to do; Back, Skip, Continue and Finish; first Admin form errors linked | | | |
| S15 Sign in | h1 names the organisation; Google, Microsoft and email; refusal reason read out; "Wrong organisation?" only on the hosted service | | | |
| S14 Sign up (hosted) | Address suggested from the name; availability announced; errors under each field and focus on the first | | | |
| S16 Suspended | Heading names the organisation; message is text; no dead-end controls | | | |
| No organisation | Heading and message readable; no controls | | | |
| S18 Operator console | Sign-in with code; organisations table with row headers, storage and status in words; Suspend, Reactivate and Open for support name their organisation and need a reason; support banner announced in the read-only view | | | |

## Result

- Date of the pass:
- Who ran it:
- Failures found and their follow-ups:
