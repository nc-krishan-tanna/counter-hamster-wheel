# Functional Design Questions: u17-simulation

Unit U17 is the "Simulate" back end: a person tries a change in a sandbox, sees what it would affect and how risky it is, runs AI scenarios through a process, and can turn the sandbox into a proposal. Nothing touches real knowledge until then (FR9.6, FR4.4; US3.8: AC3.8.1, AC3.8.2, AC3.8.3; US3.9: AC3.9.1, AC3.9.2, AC3.9.3).

**What is already settled (not asked again):**
- The sandbox uses U5's assessment unchanged, with subject `sandbox`; U5 returns the result and stores nothing for it, and does not retry when the AI model is down (U5 BR4.2, BR4.3, BR5.3).
- Scenario runs go through U4's AI gateway (task `scenario`); "unavailable" is a normal answer that the screen shows (C5, AC3.9.3).
- The routes are `POST /sandboxes`, `POST /sandboxes/{sandboxId}/scenarios` and `POST /sandboxes/{sandboxId}/draft` under the `simulation` tag (C1).
- A sandbox change has the same shape and limits as U5's live preview: 1 to 20 changes, title at most 200 and content at most 20,000 characters.
- Everything stays inside the request's organisation, with row-level security and isolation tests (NFR14).

**What is not built yet:** drafts and the full proposal workflow belong to U6, which comes later. Today the product can already raise a proposal (U1's path, which needs a reason).

---

## Q1. [Product owner] Who can use the sandbox
The sandbox reads approved knowledge and spends AI calls, and only Contributors and above may raise proposals. Who may open a sandbox and run scenarios?

A) Contributors, Approvers and Admins, the same people who can use the live impact preview. Readers do not see Simulate (Recommended)
B) Everyone, Readers included. Readers can try changes and run scenarios but cannot turn a sandbox into a proposal
X) Other (please specify)

[Answer]: A

## Q2. [Product owner] How long a sandbox is kept
A sandbox holds a hypothetical change, its assessment and its scenario runs. It is never real knowledge. How long should it be kept?

A) Saved for 24 hours from its last use, so a person can come back to it, then deleted for good. Only its creator can open it (Recommended)
B) Not saved at all: the screen holds the change and sends it with every request, so leaving the screen loses it
C) Saved until its creator deletes it
X) Other (please specify)

[Answer]: A

## Q3. [Product owner] "Turn this into a proposal"
The story says the proposal must carry the same assessment the sandbox showed (AC3.8.3). Drafts are built later in U6. What should the button do in this Unit?

A) Raise a real proposal straight away through today's proposal path. The person must give a reason, the proposal gets the sandbox's assessment as its first assessment, and the sandbox is then closed. When U6 adds drafts, the button can open a draft first instead (Recommended)
B) Do nothing in this Unit: build the button's back end in U6 together with drafts
C) Raise the proposal, but run a fresh assessment instead of copying the sandbox's one
X) Other (please specify)

[Answer]: A

## Q4. [Developer] What the AI reads for a scenario
A scenario is "how does this process play out under our rules". The AI must cite the rules it used (AC3.9.1) and must use the sandbox's changed rule instead of the approved one (AC3.9.2). What should the AI be given?

A) The chosen process item plus every approved item linked directly to it and one link further (the same reach as the blast radius), with the sandbox's changed items swapped in for their approved versions. Citations to anything outside that set are dropped (Recommended)
B) Only the process and the items linked directly to it
C) The process plus a text search for items that match the scenario prompt
X) Other (please specify)

[Answer]: A
