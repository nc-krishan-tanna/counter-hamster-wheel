# Functional Design Questions — U7 notifications and freshness

U7 builds notifications (an inbox in the web app plus delivery to Slack, Teams and email, with limited retries and per-person preferences) and freshness (the daily stale check, reminders, "still correct" confirmations and each owner's stale-and-due list). Stories: US5.2, US5.3, US5.4 (FR10.2 to FR10.4).

Already settled and carried forward, not asked again:
- Stale means the time since the last review is longer than the item's review period, counted in UTC days (U3 BR7.2, `staleItems`). Review periods and the organisation default are U3 and U2.
- A confirmation is recorded by U3's `recordConfirmation`, which resets the review date and writes the history (AC5.4.1, AC5.4.2).
- Owners are a list of people, groups and AI agents. Agents are notified like an owner but never approve (ownership model 1, 5). Unowned stale items go to Approvers and Admins (FR10.2, AC5.2.2).
- Delivery uses the job queue: `notification.deliver` with up to 3 attempts, backoff, then the dead-letter queue. A failed delivery never blocks what caused it. The web inbox entry is written directly, never through the queue (C3).
- The daily check runs once a day per active organisation (`freshness.daily-check`, C3).
- Logs and job payloads hold ids, never item content (NFR6).

## Question 1
How often should an owner be reminded about an item that stays stale?

A. Once, when it first becomes stale; after that it only appears in their stale list
B. When it first becomes stale, then once a week until it is confirmed or changed
C. Every day until it is confirmed or changed
X. Other (please specify)

[Answer]: B

## Question 2
Who can confirm an item is "still correct"? Readers never can (AC5.4.3).

A. Only the item's human owners (named directly or through a group); for an unowned item, Approvers and Admins
B. Its human owners, plus Approvers and Admins for any item
C. Anyone with Contributor role or above
X. Other (please specify)

[Answer]: A

## Question 3
Delivering to Slack and Teams needs the chat app (U16) installed in each workspace, and U16 is not built yet. Nothing stores a Slack or Teams bot token today. How should U7 handle chat delivery?

A. U7 builds the chat delivery path against a small sender interface and ships it switched off; U16 provides the real Slack and Teams senders and switches it on. Until then reminders go to the web inbox and email
B. U7 builds its own Slack and Teams senders now, with an Admin entering a bot token per workspace
C. Leave chat delivery out of U7 entirely; U16 adds it later
X. Other (please specify)

[Answer]: C

## Question 4
With chat delivery left to U16, delivery is the web inbox plus email. What should each person be able to choose in their notification preferences?

A. Per kind of notification (for example "stale reminder"), turn email on or off; the web inbox is always on; U16 adds chat as another switch
B. One email switch for all notifications; the web inbox is always on
C. Per kind and per channel, including turning off the web inbox
X. Other (please specify)

[Answer]: A

## Question 5
FR1.6 says an AI agent checks temporary contexts on a schedule and raises a proposal to archive one that no longer holds. Proposals are U6, which is not built yet. What should U7 do now?

A. U7's daily check finds temporary contexts past their end date and reminds their owners; the AI relevance check and the archive proposal come with U6
B. Leave temporary contexts out of U7; U6 builds the whole check
C. U7 builds the AI relevance check now and only reminds owners; U6 later turns the reminder into an archive proposal
X. Other (please specify)

[Answer]: B

## Question 6
What counts as "due soon" in the stale-and-due list? AC5.3.1 uses 7 days.

A. Fixed at 7 days
B. 7 days by default; each person can change it
C. 7 days by default; an Admin can change it for the organisation
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation
Does this all look correct before I generate the artifact?

- Reminders: an owner is reminded when an item first becomes stale, then once a week until it is confirmed or changed (Q1).
- Who is reminded: every human owner, directly or through a group's members, and agent owners like an owner; for an unowned item, the organisation's Approvers and Admins (carried forward).
- Confirming "still correct": only the item's human owners, directly or through a group; for an unowned item, Approvers and Admins; Readers never (Q2). A confirmation resets the review date and records who and when through U3.
- Chat: no Slack or Teams delivery in U7; U16 adds it. AC5.2.1's chat reminder is handed to U16 (Q3).
- Delivery: every notification lands in the web inbox; email per kind, which each person can switch on or off; the web inbox cannot be switched off (Q4). Email goes through the job queue with up to 3 attempts, then the dead-letter queue, and never blocks what caused it.
- Temporary contexts (FR1.6): not in U7; U6 builds the whole check (Q5).
- Stale-and-due list: an owner's stale items plus those due within a fixed 7 days, in date order; "you're up to date" when none; never another owner's items (Q6).
- Daily check: once a day per active organisation; notifications and job payloads carry ids, never item content.

- Looks correct
- Request changes

[Answer]: Looks correct
