# Scalability Design — u16-chat-assistant

Upstream: `nfr-requirements/scalability-requirements.md` (NFR4.2 to NFR4.4, NFR12.1).

- **SC1** `chatbot` holds only bounded caches (keys: 1,000 organisations; `404`s and failure quotas: 10,000 addresses; seen event and click ids: 50,000, 10 minutes). Two copies behind Caddy (`CHATBOT_UPSTREAMS`) work unchanged; the accepted cost is a rare double answer to a resent event (BR1.3).
- **SC2** The delivery hop goes worker → `chatbot` through the service name `chatbot:3100`; with several copies, Docker's service DNS spreads them.
- **SC3** Image `ghcr.io/<owner>/context-engine-chatbot`, built from `chatbot/Dockerfile` like the other Node images; configuration only from the environment: `API_INTERNAL_URL`, `SYSTEM_TOKEN_CHATBOT`, `SYSTEM_TOKEN_WORKER`, `PORT`, `PRIVATE_PORT`.

## Summary

- Stateless apart from bounded caches; more copies need only a Caddy upstream list.
