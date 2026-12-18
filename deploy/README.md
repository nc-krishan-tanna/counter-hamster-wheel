# Running the Context Engine

Two ways to run the same images: self-hosted (one install, its own PostgreSQL container) and the
team's hosted service (many organisations, Supabase PostgreSQL in the EU). Design:
`aidlc/spaces/default/intents/261125-context-engine/construction/u1-walking-skeleton/infrastructure-design/`.

## Local development and self-hosting

1. Install Docker with Compose 2.24 or later.
2. `cp .env.example .env` and fill in every value. Generate secrets, for example
   `openssl rand -base64 32`. The database URLs use the role passwords:
   `DATABASE_URL_API=postgres://ce_api:<CE_API_PASSWORD>@postgres:5432/ce` (likewise `ce_worker`,
   `ce_migrate`). Locally set `PUBLIC_BASE_DOMAIN=localhost`; a self-hosted install sets its own
   domain and `SITE_ADDRESS=<address>.<domain>`.
3. `docker compose up -d --wait`. `migrate` runs first (tables, row-level security, grants, job
   queue, seed), then `api`, `worker` and `web` start.
4. Locally, open `https://acme.localhost` and `https://globex.localhost`. Run `caddy trust` (or
   import the root certificate from `docker compose cp web:/data/caddy/pki/authorities/local/root.crt .`)
   to stop browser warnings. Sign in as `owner@acme.example` or `contributor@acme.example` with the
   passwords from `.env`.
5. Agents use MCP at `https://acme.localhost/mcp` with `Authorization: Bearer <SEED_ACME_AGENT_TOKEN>`.
   Non-browser clients may need `--resolve acme.localhost:443:127.0.0.1`.

The end-to-end check (W7) against the running stack:

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./caddy-root.crt
set -a; . ./.env; set +a
E2E_BASE_HOSTS=acme.localhost,globex.localhost E2E_CA_FILE=./caddy-root.crt \
  npx vitest run --coverage.enabled=false e2e/w7.u1.test.ts
```

Upgrading a self-hosted install: set `IMAGE_PREFIX=ghcr.io/<owner>/context-engine` and
`IMAGE_TAG=<version>` in `.env`, then `docker compose pull && docker compose up -d --wait`.

## Upgrading to U2 (identity, organisations, operators, email)

U2 needs a new database role and new settings that only someone with access can add, so do this
**before** starting the new version. If you skip it, `migrate --check` (and `migrate` itself) stops
with the missing names and changes nothing.

1. **Create the `ce_system` role** (Tenancy's cross-organisation lookups; it reads no table):
   - Self-hosted: `docker compose exec -T postgres psql -U postgres -d ce -v system_password='<new password>' -f /deploy/upgrade-u2.sql`
     (the file is mounted by `compose.yaml`; new installs run it at first start).
   - Hosted: paste `deploy/upgrade-u2.sql` into Supabase's SQL editor as `postgres`, replacing
     `:'system_password'` with the quoted new password.
     It is safe to run again; an existing role is left as it is.
2. **Add the new `.env` values** (names in `.env.example`, never committed):
   `DATABASE_URL_SYSTEM` (the `ce_system` connection), `CE_SYSTEM_PASSWORD` (self-hosted),
   `SYSTEM_TOKEN_WORKER` (32+ random characters), `MAIL_PROVIDER=resend`, `MAIL_PROVIDER_API_KEY`,
   `MAIL_FROM_ADDRESS`; hosted only: `INSTALL_MODE=hosted`, `HOSTING_REGION`,
   `OPERATOR_BASE_ADDRESS=operator.<service address>`, `BETTER_AUTH_OPERATOR_SECRET`; self-hosted:
   `INSTALL_MODE=self-hosted`, and on a brand-new install `ORGANISATION_ADDRESS` and
   `ORGANISATION_NAME`. Optional pairs: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`,
   `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`.
3. **Check, then deploy:** `docker compose run --rm migrate node db/src/migrate.ts --check`, then
   `docker compose pull && docker compose up -d --wait`.

**First run (self-hosted).** The first person to complete first-run setup at the install's address
becomes its Admin. Until someone has, the api logs `first-run setup is open` at every start: finish
it before anyone else can reach the install.

**Google and Microsoft sign-in (optional).** Google: create an OAuth client (web application),
consent screen "external", scopes `openid email profile`. Microsoft Entra: one app registration for
"accounts in any organisational directory". Register one return address per provider:
`https://<service address>/api/auth/callback/google` (or `/microsoft`) on the hosted service, where
the OAuth proxy hands the result to the organisation's address; a self-hosted install registers its
own address. Without the ids, those sign-in buttons are hidden and the providers are not registered.

**Email (Resend).** Create a Resend account, add the sending domain and publish its SPF and DKIM DNS
records, then put the API key in `MAIL_PROVIDER_API_KEY`. Local development and CI use Mailpit
instead (`docker compose --profile dev up -d`, `MAIL_PROVIDER=mailpit`,
`MAILPIT_URL=http://mailpit:8025`; the inbox is at http://localhost:8025).

**Operators (hosted).** Create each operator on the server, never through an API:
`docker compose exec -e OPERATOR_PASSWORD=... api node api/src/tenancy/operator-auth.ts <email> <name>`;
it prints the authenticator-app secret once. Operators sign in at the operator address with the
password and a code.

**Release notes (U2).** Sign-in by invitation only (email and password, Google, Microsoft); roles
and group roles checked on every request; service accounts; chat identity matching; organisation
settings with GDPR presets, personal-data export and erasure; on the hosted service, sign-up,
suspension, operators with a second factor and the support access log. Upgrade steps above.

## Upgrading to U4 (AI gateway) and the AI key encryption key

Admins type their AI provider keys into the settings; U4 stores them encrypted with a key that
lives only in the environment. Every install (self-hosted and hosted) needs it **before** starting
the new version: `api` refuses to start without a valid value, and `migrate --check` (and
`migrate` itself) stops naming it.

1. **Generate a key:** `openssl rand -base64 32`.
2. **Add it to `.env`** as a numbered list with one entry: `AI_KEY_ENCRYPTION_KEYS=1:<that value>`.
   Keep a copy where you keep `BETTER_AUTH_SECRET`: losing it means every Admin enters their
   provider keys again, nothing else. Never commit it.
3. **Hosted service:** add the secret `AI_KEY_ENCRYPTION_KEYS` to the GitHub environment `live`;
   each deploy writes it into `/opt/context-engine/.env` before the preflight
   (`deploy/set-env-key.sh`, value on standard input).

### Rotating the AI key encryption key

1. Put the new version first and keep the old one: `AI_KEY_ENCRYPTION_KEYS=2:<new>,1:<old>`
   (hosted: update the GitHub secret). The highest number seals new keys; every listed version
   opens.
2. Restart every `api` copy with the new value (hosted: deploy, or re-run the last deploy).
3. Only then re-seal the stored keys with the newest version, as the owner role, from the
   `migrate` image. It prints how many keys each version still seals and is safe to run again:
   - Self-hosted: `docker compose run --rm --no-deps migrate node db/src/reseal-ai-keys.ts`
   - Hosted, over SSH in `/opt/context-engine`:
     `docker compose -f compose.yaml -f compose.hosted.yaml --env-file .env --env-file release.env run --rm --no-deps migrate node db/src/reseal-ai-keys.ts`
4. When the old version shows 0 keys, remove it (`AI_KEY_ENCRYPTION_KEYS=2:<new>`) and restart or
   deploy again. Removed too early, the affected keys read as needing re-entry and `migrate`
   names the missing version.

## Upgrading to U8 (ingestion) and the object store

U8 adds connections to other tools, file uploads and an object store for the files and the text
read from them. Download links are short-lived presigned links that people's browsers fetch from
the object store's own address.

**Self-hosted (Garage).** Compose runs Garage (`dxflrs/garage:v2.1.0`, one node) and a one-shot
`garage-init` that creates the bucket and an access key, and writes the key to a file only `api`
and `worker` read. Before starting the new version:

1. **Generate the two Garage secrets** into `.env` (the value travels on standard input, never as
   an argument):
   ```bash
   openssl rand -hex 32 | tr -d '\n' | sh deploy/set-env-key.sh .env GARAGE_RPC_SECRET
   openssl rand -base64 32 | tr -d '\n' | sh deploy/set-env-key.sh .env GARAGE_ADMIN_TOKEN
   ```
   Compose refuses to start without them. Never commit them.
2. **The files address.** Caddy serves the object store at `files.<domain>`
   (`FILES_SITE_ADDRESS`, default `files.localhost`) and passes on only signed `GET` and `HEAD`
   requests; anything else gets 403. Add a DNS record for `files.<domain>` pointing at the install,
   and set `OBJECT_STORE_PUBLIC_URL=https://files.<domain>` (with `:<PUBLIC_PORT>` when that is not
   443).
3. **Deploy:** `docker compose pull && docker compose up -d --wait`. `garage` starts, `garage-init`
   runs once (re-running it changes nothing), then `api` and `worker` start.

**Backing up and restoring the files (self-hosted).** The files live in the `garage_data` volume and
the access key file in `garage_init`; back them up together with the database, at the same moment,
so source documents and their files match:

```bash
docker compose stop api worker garage
docker compose exec -T postgres pg_dump -U postgres -Fc ce > ce.dump
for v in garage_data garage_init; do
  docker run --rm -v "context-engine_$v:/v:ro" -v "$PWD:/backup" alpine tar czf "/backup/$v.tgz" -C /v .
done
docker compose up -d --wait
```

To restore, stop `api`, `worker` and `garage`, restore `ce.dump` with `pg_restore --clean`, empty
each volume and untar its archive into it the same way, then `docker compose up -d --wait`. Restore
all three from the same backup: a database newer than the files points at objects that are gone.

**Hosted (Supabase Storage).** The hosted service uses Supabase Storage's S3 API instead of Garage
(`compose.hosted.yaml` does not run `garage` or `garage-init`):

1. In the Supabase project, Storage: create the private bucket `context-engine`, then under
   Storage, S3 access keys, create a key pair.
2. Add to `/opt/context-engine/.env`: `OBJECT_STORE_ENDPOINT` (the project's S3 endpoint),
   `OBJECT_STORE_PUBLIC_URL` (the same endpoint, which browsers fetch), `OBJECT_STORE_ACCESS_KEY`,
   `OBJECT_STORE_SECRET_KEY`, and `OBJECT_STORE_REGION` (the project's region). `migrate --check`
   names any that is missing before the deploy changes anything.
3. **Known limit:** Supabase's database backups do not include Storage objects, so hosted files are
   not backed up. Losing the bucket means uploaded files have to be uploaded again, and connected
   sources brought in again.

**Optional settings (both).** `INGESTION_SYNC_CONCURRENCY`, `INGESTION_UPLOAD_CONCURRENCY`,
`INGESTION_LISTENER_SLOTS` and `INGESTION_PAGE_SIZE` tune the worker (defaults 4, 1, 4, 100).
Each upload slot is sized for one 512 MB extraction; since U13 an export job (384 MB) may run
beside each extraction, one at a time, with no setting. Since U13 the worker's memory limit is
1280 MB (it was 1 GB): the worker measured 512 MB with four syncs and a 200 MB export running,
which leaves room for one extraction and a 64 MB margin. Hosts sized for the old 1 GB need 256 MB
more for the worker.
`INGESTION_TEST_CONNECTOR=true` registers a test connector kind for tests and the end-to-end run
only; leave it empty on a real install.

**Release notes (U8).** Admins connect other tools and choose what to bring in; the worker syncs on
a schedule, on request and when a source pushes a change; Admins upload PDF, Word, Excel, Markdown
and text files, read by a separate extraction tool; every source document keeps its versions, raw
file and read text; new metrics and three new alerts (storage errors, a connector kind's circuit
breaker open for 15 minutes, many rejected pushes). Upgrade steps above.

## Connect an AI agent (U15)

An Admin gives an AI agent access in **Settings → AI agents**:

1. Enter a name and choose a role. A **Reader** agent can search, read items and their links, and
   ask questions (`search_knowledge`, `get_item`, `get_item_links`, `ask`). A **Contributor** agent
   can also propose changes (`propose_change`); nothing changes until a person approves.
2. **Create agent** shows the key once, with a copy button. Copy it now: only its hash is stored, so
   a lost key cannot be shown again (revoke the agent and create a new one).
3. Point the agent at the organisation's MCP address, `https://<organisation address>/mcp`
   (Streamable HTTP), with the header `Authorization: Bearer <key>`. For Claude Code:

   ```bash
   claude mcp add --transport http context-engine https://<organisation address>/mcp \
     --header "Authorization: Bearer <key>"
   ```

4. To stop an agent, choose **Revoke** next to it. Its key stops working on the next request.

Only agent keys reach `/mcp`: a person's session, the extraction account and the worker's system
token are refused. Each agent may make 300 read calls a minute; `ask` shares the organisation's 60
answers a minute with people. Tool calls are counted in `mcp_tool_duration_seconds` and refusals
in `mcp_refused_total`; `/alerts` reports `mcp_errors` when over 5% of at least 20 calls in 10
minutes end in an internal error.

## Chat apps (U16)

People ask questions in Slack or Microsoft Teams and get the closest approved item, then an
AI-written answer, as a reply only they can see. A new `chatbot` container receives the webhooks
(Caddy sends `/chat/*` to it) and sends reminders by direct message. Chat is off until you switch it
on, so an upgrade changes nothing for an installation that does not want it.

### Turning chat on

1. Make a token: `openssl rand -hex 32`.
2. In `.env` set `SYSTEM_TOKEN_CHATBOT=<the token>`. On the hosted service the deploy workflow
   writes it from the repository secret `SYSTEM_TOKEN_CHATBOT` (an empty secret leaves chat off).
3. `docker compose up -d` (the `chatbot` container starts with the other services). With no token
   the container still runs: `/chat/health` answers `{"chat":"off"}` and every other `/chat/*` path
   answers `404`, and **Settings → Chat apps** says "Chat is not switched on for this installation".

Bot keys are never put in `.env`: an Admin pastes them into **Settings → Chat apps**, and they are
stored sealed with the same encryption keys as the AI keys (`AI_KEY_ENCRYPTION_KEYS`).

### Create the Slack app

1. In <https://api.slack.com/apps> choose **Create New App → From an app manifest**, pick the
   workspace and paste `deploy/chat/slack-app-manifest.yaml`. First replace `YOUR-ORGANISATION-ADDRESS`
   in the two URLs with the organisation's address (for example `acme.example.org`).
2. Slack tries the events address at once and reports it unverified. That is expected: no keys are
   stored yet.
3. **Install to Workspace**. Copy the **Bot User OAuth Token** (OAuth & Permissions) and the
   **Signing Secret** (Basic Information).
4. In Context Engine open **Settings → Chat apps → Connect Slack**, paste both and save. The keys are
   checked with Slack before anything is stored.
5. Back in the Slack app, **Event Subscriptions** → **Retry**: the address now verifies.

One Slack workspace belongs to one organisation. Several organisations on one installation each
create their own app and use their own address.

### Create the Teams app

1. In the Azure portal create an **Azure Bot** of type **Single Tenant**; set its messaging endpoint to
   `https://<organisation address>/chat/teams/messages`; add the **Microsoft Teams** channel. Note
   the app id and tenant id, and create a client secret (the app password).
2. Edit `deploy/chat/teams-app/manifest.json`: put the app id in `id` and `bots[0].botId`, and your
   organisation's names and links under `developer`. Add two icons next to it, `color.png`
   (192 x 192) and `outline.png` (32 x 32, transparent with white lines); Teams refuses the package
   without them. Zip the three files together (no folder inside the zip).
3. In Teams, **Apps → Manage your apps → Upload an app**, or upload the zip in the Teams admin
   centre so it can be installed for teams and people.
4. In Context Engine open **Settings → Chat apps → Connect Teams**, enter the app id, app password,
   tenant id and a display name, and save. The keys are checked with a token request.

### Using it

A person talks to the bot by mentioning it in a channel or by sending it a direct message. The
person is matched by the work email on their chat profile, so they must already have a Context
Engine account (an Admin invites them). Replies in a channel go only to the asker. The notification
settings gain a **Chat** column: a person who has messaged the bot at least once can have reminders
by direct message.

Before announcing the app to a team, follow `deploy/chat/CHECKLIST.md` on a test workspace.

### Runbook

- `/chat/health` fails, or the `chat_reports_missing` alert fires: `docker compose logs chatbot`,
  then `docker compose restart chatbot`. The container reports every 15 seconds; two minutes of
  silence after it had reported raises the alert.
- A **chat app failing** notification (or a "failing" status in Settings): Slack or Teams refused
  the keys. The Admin pastes new ones under **Settings → Chat apps → Replace keys**.
- `chat_step1_slow`, `chat_errors`, `chat_delivery_failing`, `chat_lookup_refusals`: read
  `/alerts` (see "Operating the hosted service") and the `chat_question` and `chat_delivery` log
  lines, which never contain question text.
- Roll back: redeploy the previous image tag. A previous version without the `chatbot` image runs
  fine without it (`docker compose stop chatbot`); the database changes are additive and the older
  `api` and `worker` ignore them.

## The hosted service: first-time setup (a tech lead, once)

1. **Supabase.** Create a project on the Pro plan in the EU region nearest the VM (for example
   Frankfurt). Open the SQL editor and run `deploy/bootstrap-supabase.sql` with three new passwords.
   Turn off the Data API (Project Settings, Data API). Download the project's CA certificate.
2. **Connection strings.** Use the **session pooler** (not the transaction pooler: pg-boss holds
   session-level locks), IPv4, port 5432, with verified TLS. The pooler user is `<role>.<project-ref>`:
   `DATABASE_URL_API=postgres://ce_api.<project-ref>:<password>@<pooler-host>:5432/postgres?sslmode=verify-full&sslrootcert=/run/supabase-ca.crt`
   (likewise `ce_worker`, `ce_migrate`).
3. **VM.** Create an Ubuntu LTS VM (2 vCPU, 4 GB) in the same EU region with `deploy/cloud-init.yaml`
   as its user data (put the deploy public key in it first).
4. **DNS.** Point `<service address>` and `*.<service address>` (A records) at the VM. Create a DNS
   provider API token scoped to that zone (Cloudflare by default; another provider: build
   `web-hosted` with `--build-arg DNS_MODULE=...` and change `deploy/Caddyfile.hosted`).
5. **Secrets on the VM.** As `deploy`, write `/opt/context-engine/.env` (mode 600) with the
   database URLs, `BETTER_AUTH_SECRET`, `PUBLIC_BASE_DOMAIN=<service address>`, `SERVICE_ADDRESS`,
   `DNS_API_TOKEN`, `SUPABASE_CA_FILE=/opt/context-engine/supabase-ca.crt` (copy the certificate
   there), and the `SEED_E2E_A_*` / `SEED_E2E_B_*` values for the two test organisations.
   Never put real organisation content in the test organisations.
6. **GitHub.** In the environment `live` (deployment branches: `main` only) add the secrets
   `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (the VM's pinned host key), `AI_KEY_ENCRYPTION_KEYS`
   (U4, above) and the same `SEED_E2E_*` values, and the variable `SERVICE_ADDRESS`. Protect `main`: the `ci` workflow must pass and one
   other tech lead must approve.

From then on every merge to `main` deploys itself (`.github/workflows/deploy.yml`).

## Operating the hosted service

- **Status and logs:** `ssh deploy@<service address>`, then in `/opt/context-engine`:
  `docker compose -f compose.yaml -f compose.hosted.yaml ps` and `... logs api`. Filter one
  organisation's requests by its id: `... logs api | grep '"org":"<organisation id>"'`.
- **Metrics:** `docker compose -f compose.yaml -f compose.hosted.yaml exec api node -e "fetch('http://127.0.0.1:3000/metrics').then(r=>r.text()).then(console.log)"`.
- **Redeploy a commit by hand:** run the `deploy` workflow (workflow_dispatch) with the commit SHA.
  Or on the VM: set `IMAGE_TAG=<sha>` in `release.env`, then
  `docker compose -f compose.yaml -f compose.hosted.yaml --env-file .env --env-file release.env up -d --wait`.
- **Roll back without a migration:** set the previous `IMAGE_TAG` in `release.env` and run the
  command above with `--no-deps web api worker`, so the older `migrate` never runs against the
  newer schema.
- **Rollback failed (P1):** check `ps` and the logs; if the database is the problem, restore.
- **Restore the database:** in the Supabase dashboard, Database, Backups: restore a daily backup
  (7 days are kept; point-in-time recovery is not bought in U1). Stop `api` and `worker` first,
  start them again after the restore, then run the `deploy` workflow for the running commit to
  re-check health and W7.
