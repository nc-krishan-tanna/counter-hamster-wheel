# Tech Stack Decisions — u16-chat-assistant

Upstream: `functional-design/functional-spec.md`, team practices (TypeScript strict, Vitest, established libraries), project rule "use established, proven libraries", `nfr-requirements-questions.md` Q1.

| Decision | Choice | Why |
|---|---|---|
| Language and runtime | TypeScript on Node, as `api` and `worker` | team practice; shares the generated `/v1` client |
| HTTP server | Fastify, as `api` | one pattern for routes, limits and health across containers |
| Slack | Slack's official `@slack/web-api` for sending; inbound signatures checked with `node:crypto` HMAC-SHA256 and `timingSafeEqual` over the raw body, following Slack's published algorithm (a few lines; no maintained package does it outside Bolt) | per-organisation signing secrets rule out Bolt's single-secret receiver |
| Teams | Microsoft's official Bot Framework / Teams SDK for token checks, replies, one-to-one conversations and Adaptive Cards, with one authentication configuration per link app id and tenant, built when the link's keys are loaded | official; token checking is not hand-written |
| Exact package versions | Chosen at Code Generation after checking current docs | the Teams SDK has been renamed and reshaped recently |
| Testing | Vitest; stand-in Slack and Teams servers that sign requests and record calls; Testcontainers for `api` integration (Q1 answer A) | CI cannot reach the real platforms |
| Real-platform check | A written checklist run by a person on a Slack test workspace, and Teams once the Microsoft 365 test tenant exists; an unrun Teams check is recorded as open at the checkpoint (Q1 answer A) | proves the stand-ins match reality |

## Summary

- Official Slack and Microsoft libraries, TypeScript and Fastify like the rest; stand-ins in CI plus a short real check by a person.
