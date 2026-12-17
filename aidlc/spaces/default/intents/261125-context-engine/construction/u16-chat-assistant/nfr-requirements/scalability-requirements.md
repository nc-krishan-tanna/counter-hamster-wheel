# Scalability Requirements — u16-chat-assistant

Upstream: `functional-design/entities.md` (no stored state in the `chatbot`), `inception/requirements-analysis/requirements.md` (NFR4, NFR12).

| ID | Requirement | Target | How verified |
|---|---|---|---|
| NFR4.2 | One copy serves the reference organisation | One `chatbot` container for 100 people (NFR4.1) | load scenario |
| NFR4.3 | More copies need no code changes | Two `chatbot` copies behind Caddy answer correctly; the only per-copy state is the key cache and the resend memory, so a resent event can be answered twice across copies (accepted, BR1.3) | integration test with two app instances |
| NFR4.4 | Hosted service: many organisations | Key caches hold only organisations that sent events in the last 5 minutes; no memory grows with the number of organisations that are idle | unit test on cache expiry |
| NFR12.1 | Runs as a container | `chatbot` is a container image built and published with the others, configured from the environment only (NFR12) | CI image build |

## Summary

- One small container for the reference organisation; more copies work as they are.
