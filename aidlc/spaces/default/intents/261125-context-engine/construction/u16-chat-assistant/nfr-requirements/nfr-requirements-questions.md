# U16 Chat Assistant: NFR Requirements Questions

Settled already, so not asked: answers share U14's 60-a-minute organisation limit and its 5 s / 10 s targets (with U16's two-step reply); logs carry ids and outcomes, never the question or answer text (as U15); one `chatbot` copy serves the reference host, and a second copy works without changes (stateless apart from short memory caches).

## Q1. How do we prove the bot works with the real Slack and Teams?

CI cannot reach a real Slack workspace or Microsoft 365 tenant. The delivery plan expects a Slack test workspace the same day and a Microsoft 365 test tenant in 1 to 3 days.

A. In CI, tests run against stand-ins that behave like Slack and Teams (signed requests, the same reply calls). Before U16's checkpoint, a person checks the real bot in a Slack test workspace and, once the tenant exists, in Teams, following a short written checklist; a Teams check that cannot be done yet is recorded as open.
B. CI stand-ins only; no check against the real platforms in this unit.
C. Wait for both test accounts and check both for real before the checkpoint.
X. Other (please specify)

[Answer]: A
