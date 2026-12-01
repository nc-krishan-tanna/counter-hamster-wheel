# Infrastructure Design Questions — U2 identity, admin and organisations

U2 adds no container: it runs in U1's `api` and `worker` on the hosts U1 designed (`../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md`: one EU virtual machine and Supabase PostgreSQL for the hosted service, Docker Compose for self-hosters). Hosted backups already stay in the same EU region as the data (U1, Q4), which covers AC7.7.2. One choice is open.

## Q1. [Tech lead] How does Google and Microsoft sign-in work when every hosted organisation has its own address?

Google and Microsoft only send a person back to sign-in addresses registered in advance, and Google does not accept a wildcard such as `https://*.service.example/...`. Each hosted organisation signs in at its own address (`acme.service.example`), so its return address is different for every organisation.

A. One shared return address. Google and Microsoft send everyone back to the bare service address, which hands the sign-in on to the organisation's own address (Better Auth's OAuth proxy plugin does this). One registration per provider, nothing to do per new organisation.
B. Password sign-in only on the hosted service for now. Google and Microsoft sign-in work on self-hosted installs, which have one address; the hosted service adds them later.
C. Register each organisation's return address with Google and Microsoft by hand when the organisation signs up. An operator task for every new organisation.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Your answer:
- Single sign-on (Q1): Google and Microsoft return everyone to one address on the bare service address, which hands the sign-in on to the organisation's own address (Better Auth's OAuth proxy plugin). One app registration per provider for the hosted service; a self-hosted install registers its own one address.

What I will assume unless you say otherwise:
- No new container, host or database: U2 runs in U1's `api` and `worker`. Hosted backups stay in the EU region as U1 set up, which covers AC7.7.2.
- The operator console lives at `operator.<service address>`, already covered by the wildcard certificate and DNS; `operator` is a reserved organisation address. Caddy routes it to `api`, which serves the operator routes only there, and only when the install mode is hosted.
- A fourth database role, `ce_system`, is added to the one-off Supabase setup and to the self-hosted init script. It can read the few columns Tenancy's cross-organisation checks need and nothing else, and only `api` holds its password.
- New secrets go in the same `.env` as U1's: the operator sign-in secret, the Google and Microsoft client ids and secrets, the mail provider key and sender address, and the `ce_system` password. The install mode and hosting region are plain settings. All are listed in `.env.example` with no values.
- The mail provider's sending domain is verified for the service address (SPF and DKIM records added to the DNS zone by hand, written into `deploy/README.md`).
- CI adds: the isolation-test harness check, a test that fails if any route has no route class, and sign-in tests that run with stubbed Google, Microsoft and mail provider (no real accounts in CI). The deploy health check signs in to a test organisation with a password after every deploy.
- Monitoring: U2's metrics and alerts from the NFR design go on the existing `/metrics` and alert setup; no new monitoring service.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
