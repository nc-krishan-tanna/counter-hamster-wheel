# Reliability Requirements — U2 identity, admin and organisations

Requirement NFR10 (`inception/requirements-analysis/requirements.md`): no approved change is lost if a service stops mid-write, and a failing external service does not stop the rest. For U2 the external services are Google, Microsoft and the mail provider. Rule IDs refer to `../functional-design/rules.md`; the job interface to contract C3 in `inception/contract-design/contract-summary.md`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR10.1 | Multi-part changes are one transaction: sign-up (organisation, settings, Admin, extraction account; BR6.2), deactivation with its `user.deactivated` job (BR3.5), erasure (BR3.7), and every change with its Admin activity entry (BR5.6) | Tests that kill the transaction after each part: nothing of it is kept |
| NFR10.2 | Emails are sent through a job queue job (type `email.send`, payload ids only): a mail provider outage delays an email but never fails the invitation, sign-up or reset that asked for it; 3 attempts with backoff, then a dead letter visible to the Admin | Test with the provider stubbed down: the invitation is saved, the job retries, then lands in the dead-letter queue |
| NFR10.3 | When Google or Microsoft is unreachable, password sign-in and every signed-in request keep working; the failing provider's sign-in shows that the provider is unavailable | Test with a provider stubbed down |
| NFR10.4 | Suspending or reactivating an organisation changes no data of it; reactivation restores access exactly as before (BR7.1, BR7.2) | Test: snapshot of A's rows before suspension equals the snapshot after reactivation |
| NFR10.5 | Availability: U2's sign-in and permission check are part of `api`, so they share its readiness check; no extra service has to be up for an organisation's people to work | `/readyz` depends only on the database (contract C8) |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR10).
- `../functional-design/rules.md` (BR3.5, BR3.7, BR5.6, BR6.2, BR7.1, BR7.2).
- `inception/contract-design/contract-summary.md` (C3, C8).
- `nfr-requirements-questions.md` Q2 and summary.
