# Reliability Design — U2 identity, admin and organisations

How U2 meets `../nfr-requirements/reliability-requirements.md`. Jobs follow the C3 job interface and policy in `inception/contract-design/contract-summary.md`.

| Requirement | Design |
|---|---|
| NFR10.1 All-or-nothing changes | Sign-up, deactivation (with its `user.deactivated` job, enqueued on the same connection), erasure and every Admin change (with its activity entry) each run in one Kysely transaction. Better Auth's own writes during sign-up and invitation acceptance run through its database hooks inside the same transaction where the library allows; where it does not (account creation on sign-in), the follow-up write (set `organisation_id` and the invited role, mark the invitation accepted) is idempotent and retried on the next sign-in. A half-made account is a Better Auth user whose `organisation_id` is still empty: request step 5 (`security-design.md`) treats it as `401 unauthenticated` and no other route reads it, and the next sign-in with the still-pending invitation completes it. So a crash leaves a pending invitation, never an account with a wrong role or no organisation that can act |
| NFR10.2 Email through the queue | Job type `email.send`, payload `{ kind, subjectId }` (ids only), version 1, owned by U2. Retries: 3 attempts, backoff with jitter (C3 policy). A provider `429` or `5xx` is retryable; a `4xx` for a bad address is not and goes straight to the dead-letter queue. The `Mailer` call has a 10-second timeout. The request that created the email never waits on it |
| NFR10.3 Provider outage | Google and Microsoft are called only during their own sign-in flow; a timeout or error there returns `503 dependency-unavailable` for that flow only. Password sign-in and signed-in requests never call them |
| NFR10.4 Suspension changes no data | Suspension and reactivation update only `organisations.status` and `suspended_reason` and insert a status-change row. Test compares a snapshot of the organisation's rows before suspension and after reactivation |
| NFR10.5 Availability | No new service: sign-in and checks run in `api`; readiness still depends only on the database (C8). The mail provider is not part of readiness |

**Circuit breaking.** Not added: the only outbound calls are the mail provider (already isolated in the worker behind retries and dead letters) and the sign-in providers (called only on their own flow, with 10-second timeouts). A breaker would add state across `api` copies for no gain at this size.

## Sources
- `../nfr-requirements/reliability-requirements.md` (NFR10.1 to NFR10.5).
- `../functional-design/rules.md` (BR3.5, BR3.7, BR5.6, BR6.2, BR7.1, BR7.2).
- `inception/contract-design/contract-summary.md` (C3, C8).
