# Chat apps: manual check on the real platforms

The automated checks use a stand-in for Slack and unit tests for Teams, so they cannot prove the
real platforms accept our app description, our replies or our signature checks. Run this once on a
test workspace before U16's checkpoint, and again after any change to `chatbot/` or the app
descriptions. Record the date, who ran it and the result in the unit's code summary.

You need: a Context Engine installation with `SYSTEM_TOKEN_CHATBOT` set and a public address,
a Slack test workspace you can add apps to, and an Admin plus two ordinary people with accounts whose
work emails match their Slack profiles. Use test content only, never real organisation content.

## Slack

1. Create the app from `slack-app-manifest.yaml` with the real address. Install it. Slack reports the
   events address unverified: expected.
2. In **Settings → Chat apps** connect Slack with the bot token and signing secret. Settings shows the
   workspace name and status **Active**. Retry the URL check in Slack: it now verifies.
3. Ask the bot a question that an approved item answers, in a direct message. Step 1 (the closest
   item, with owner and last reviewed) arrives in under 5 seconds, then the AI-written answer.
4. Mention the bot in a channel with the same question. Only the asker sees the reply (it is marked
   "Only visible to you"); nobody else in the channel sees an answer.
5. Ask something nothing answers. The reply says so and shows **Raise a gap** and **No thanks**. Press
   **Raise a gap**: the message changes to a thank-you, and an Approver sees the gap request.
6. Ask as someone clicking another person's **Raise a gap** button (from the channel): nothing is created.
7. Ask as a person with no Context Engine account: the reply says to get an account, and nothing was searched.
8. Switch on **Chat** for a notification kind in your notification settings (you have messaged the
   bot before). Trigger that notification: it arrives as a direct message and not twice.
9. Revoke the bot token in Slack (or paste a wrong one under **Replace keys**). The status turns
   **Failing**, Admins get a notification, and pasting a good token restores **Active**.
10. Remove the app in Settings. Mentioning the bot no longer gets an answer.

## Teams (when the tenant exists)

1. Create the bot and the app package as `deploy/README.md` describes; upload the app.
2. In **Settings → Chat apps** connect Teams with the app id, app password and tenant id.
3. Repeat steps 3 to 10 above in Teams. In a channel the answer arrives in a one-to-one chat, and the
   channel only gets the neutral note "I've sent you the answer in a direct message."
4. Confirm the answer wording matches Slack's.

## Result

| Date | Platform | Run by | Result | Notes |
| ---- | -------- | ------ | ------ | ----- |
|      |          |        |        |       |
