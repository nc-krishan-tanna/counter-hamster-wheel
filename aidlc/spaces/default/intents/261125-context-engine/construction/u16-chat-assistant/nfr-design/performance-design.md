# Performance Design — u16-chat-assistant

Upstream: `nfr-requirements/performance-requirements.md` (NFR2.1 to NFR2.4, NFR4.1), `functional-design/rules.md` (BR2.1, BR2.6, BR2.7).

## PD1 Acknowledge, then work

The webhook handler verifies (SD1), answers `200` (Slack: empty; Teams: `200` with no body; Slack `url_verification`: the challenge), and hands the work to an in-process queue: at most 50 questions worked on at once per copy and at most 200 waiting; a question beyond that gets "I'm busy right now. Please try again in a minute." (outcome `error`). Nothing else waits before the acknowledgement (NFR2.3).

## PD2 Step-1 budget (NFR2.1, BR2.7)

`AbortSignal.timeout` per call combined with one 4.5 s deadline signal created at arrival (`AbortSignal.any`). Order, one after another: identity check (0.5 s); only when the `api` says `needsRefresh` (first contact, or past U2's refresh age), the platform email read and a second identity call, taken from the overall deadline; then search (`limit=3`, 2 s or what is left), item text (0.75 s), post (0.75 s). When the deadline passes, step 1 is skipped (`chat_step1_seconds` records the time with `skipped` noted in the log) and step 2 starts.

## PD3 Step 2

`POST /v1/query/answers` with a 25 s timeout; posting the answer uses the same target as step 1.

## PD4 Connections

One keep-alive `undici` agent to the `api` (16 connections) and one per platform host. Slack Web API clients are created per bot token and cached with the keys.

## PD5 Load scenario (NFR4.1)

`test/load/u16.load.ts`, run by a new CI job `load-u16` when a path in `test/load/u16-paths.txt` changes (`chatbot/**`, `api/src/chat/**`, `api/src/query/**`), like `load-u3`. A stand-in Slack (allowed by `CHAT_ALLOW_TEST_HOSTS=1`) signs 50 questions a minute for 2 minutes (under U14's 60-a-minute organisation cap) across 20 users into a `chatbot` child process against a real `api` with 10,000 items (U3 fixture) and a stub AI. Asserts: step-1 p95 < 5 s, acknowledgement p99 < 1 s, no `error` outcomes; memory (`process_resident_memory_bytes`) under 150 MB and CPU (`process_cpu_seconds_total` increase over the run) under 5% of one core, both read from the `chatbot`'s own `/metrics`.

## Summary

- Acknowledge first, then answer inside a 4.5 s step-1 deadline with per-call caps.
- One load scenario proves 60 questions a minute on the reference host.
