# U16 Chat Assistant: Functional Design Questions

Already settled elsewhere, so not asked again: chat users are matched to accounts by work email (U2, BR4.3 to BR4.6); each Slack or Teams workspace belongs to one organisation (ADR-010); Slack and Teams send events to the `chatbot` container as signed webhooks (C6); a reply comes in two steps, the best matching approved item within 5 s and the AI answer after it in the same thread (U14 NFR decision); a question that finds nothing offers to raise a gap (US4.4).

## Q1. Where can people ask the bot?

A. In a direct message to the bot, and by mentioning it (@Context Engine) in a channel; the reply goes in a thread under the question.
B. Direct messages only.
C. Mentions in channels only.
X. Other (please specify)

[Answer]: A

## Q2. Who sees an answer asked in a channel?

The answer only uses what the asker may see, but a channel can hold people with no account here, guests, or people from other companies (shared channels).

A. Only the asker: in Slack a reply only they can see; in Teams (which has no private reply in a channel) a direct message, with a short "I've sent you the answer" note in the thread.
B. Everyone in the channel, in the thread.
C. Everyone in the channel, unless the channel has guests or people from other companies; then only the asker.
X. Other (please specify)

[Answer]: A

## Q3. How does an Admin connect the bot to their Slack or Teams?

A. The Admin creates the bot app in their own Slack workspace or Microsoft tenant from a ready-made app description we provide, then pastes its keys into Settings; the same way the Slack connection already works, and it works the same for self-hosted and hosted organisations.
B. An "Add to Slack" / "Add to Teams" button for one shared bot app run by us; simpler for Admins, but only for the hosted service, and needs Slack's and Microsoft's app review.
X. Other (please specify)

[Answer]: A

## Q4. Should U16 also send notifications (reminders, approval requests) to people in Slack or Teams?

The plan reserves chat delivery for U16, and AC5.2.1 expects stale reminders by chat; today they go to the web app and email only, and the Chat column in notification settings is a fixed note.

A. Yes: send each notification a person has chosen for chat as a direct message from the bot, and switch on the Chat column in notification settings.
B. Not in U16: answers only; chat notifications become follow-up work.
X. Other (please specify)

[Answer]: A
