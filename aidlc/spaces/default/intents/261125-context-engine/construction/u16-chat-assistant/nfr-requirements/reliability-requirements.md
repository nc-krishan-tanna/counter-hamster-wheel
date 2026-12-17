# Reliability Requirements — u16-chat-assistant

Upstream: `functional-design/rules.md` (BR1.3, BR2.6, BR4.1, BR5.3, BR6.3 to BR6.5), `inception/requirements-analysis/requirements.md` (NFR10), `inception/contract-design/contract-summary.md` (C3: delivery never blocks).

| ID | Requirement | Target | How verified |
|---|---|---|---|
| NFR10.1 | The bot says when it cannot answer | `api` unreachable, `503` or a step timing out gives "I can't answer right now. Please try again in a few minutes." (AC4.2.3, AC4.3.3) | integration tests with the `api` stopped and slow |
| NFR10.2 | AI down still answers | When U14 reports `unavailable`, step 1 stands and nothing more is sent | integration test |
| NFR10.3 | Chat delivery is retried and never blocks | `notification.deliver` has 3 attempts, retried after about 30 to 60 s and then 60 to 120 s on `503`, a timeout or no answer (pg-boss back-off); a platform `429` is a `503` like any other, and a `Retry-After` longer than the back-off can use up the attempts, ending the delivery `failed`. The notification, web inbox and email are unaffected (C3). A delivery recorded in `chat_delivered_at` is never sent again; a send whose record was lost can repeat once (BR6.4) | worker handler tests; chatbot delivery tests |
| NFR10.4 | Refused keys are surfaced | A platform refusing the bot token marks the link `failing` and notifies Admins at most once a day (BR5.3); success turns it `active` again | integration test |
| NFR10.5 | Restarts lose little | A `chatbot` restart drops only questions being answered at that moment (logged `chat_event_abandoned`); nothing stored is lost because the `chatbot` stores nothing | documented; unit test of the shutdown log |
| NFR10.6 | Health check | `chatbot` has `/health` (process up, `api` internal address reachable within 2 s) used by Compose and the uptime probe | integration test |

## Summary

- Clear "can't answer right now" replies, retried chat delivery, and Admins told when keys stop working.
