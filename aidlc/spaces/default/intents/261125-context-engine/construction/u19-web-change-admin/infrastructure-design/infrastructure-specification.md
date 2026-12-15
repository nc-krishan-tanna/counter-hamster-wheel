# Infrastructure Specification: U19 u19-web-change-admin

U19 adds no service, container, cloud resource or environment variable. Its components and NFR patterns are in `nfr-design/logical-components.md`; the building blocks it touches are the Web app, API and Tenancy components of `inception/domain-design/components.md`. It changes four things that run: the web build, the Caddy configuration, one database migration and the api's route and limit tables.

## Web image (`web/Dockerfile`)

- Unchanged stages. The build now bundles React Router, shadcn/ui components (copied into `web/src/components/ui`, as shadcn intends), Radix, Tailwind's generated CSS, and Tiptap. Fonts and icons are bundled; nothing is fetched from another origin at run time (NFR12.5).
- The same build serves the organisation addresses and the operator address (`web-hosted` target). The app picks its screens from the address it is served at.

## Caddy (`deploy/caddy-routes.caddy`, `deploy/Caddyfile.hosted`)

1. A new `(security-headers)` snippet holds the headers in `nfr-design/security-design.md`. `(routes)` imports it in place of its current `header` block, and the `operator.{$SERVICE_ADDRESS}` site block imports it too.
2. Page fallback: in `(routes)` and in the operator block (which also gains its own `handle /healthz { respond 200 }` before the fallback, as `(routes)` has), the final static `handle` becomes `root * /srv`, `try_files {path} /index.html`, `file_server`. The API handles (`/v1/*`, `/mcp`, `/api/auth/*`; `/operator/*` and `/api/operator-auth/*` at the operator address), `/healthz` and the private paths stay before it, so they are never answered with the page.
3. Static assets with hashed names get `Cache-Control: public, max-age=31536000, immutable`; `index.html` gets `no-cache`, so a deploy is picked up on the next load.

## Database migration (`db/src/migrations/<next>_web_change_admin.ts`, forward-only)

`<next>` is the next free number when the code is written (0025 today, after `0024_knowledge_query.ts`); if another unit's branch takes it first, U19 renumbers before merging.

| Change | Detail |
|---|---|
| `organisation_logos` table | `logo_id`, `organisation_id`, `object_key`, `content_type`, `size_bytes`, `created_at`; row-level security `organisation_only`; grants to `ce_api` like every organisation table |
| Setup-guide columns on `organisations` | `setup_guide_completed_at timestamptz null`, `setup_guide_step smallint null check (setup_guide_step between 1 and 4)`; `GRANT UPDATE` on both to `ce_api`, beside the existing grant. They are separate from the existing `setup_completed_at` (0005), which U2 sets when the first Admin is created; that column keeps its meaning and drives `setupOpen`. The API fields of CC8 (`setupCompletedAt`, `setupStep` on `/settings/organisation`) are stored in these two new columns |
| Backfill | `setup_guide_completed_at = now()` for every organisation that has at least one Admin at migration time |
| Index: directory | `(organisation_id, lower(name) text_pattern_ops)` on the authentication library's `"user"` table and on `groups`, so `GET /directory`'s `lower(name) LIKE 'q%'` can use them |
| Index: invitations | `(organisation_id, created_at desc, invitation_id) WHERE status = 'pending'` for pending-invitation paging (sent time is `created_at`) |

No index is added for dead letters. They are pg-boss's own `pgboss.job` rows in `<type>.dead` queues, read by U1's `deadLetters` (filtered on `data->>'organisationId'`, ordered by `created_on, id`), and U19 does not change a dependency's schema. Their number stays small, and the dead-letter alert fires long before it grows; the NFR4.2 plan test does not cover this one route.

The plan tests that back NFR4.2 run each new query except the dead-letter list on seeded data with sequential scans switched off for the test session (`SET enable_seqscan = off`), then assert the plan names the intended index. On small test tables Postgres would otherwise choose a scan.

## API tables

- Route table: CC1 to CC9, CC12, CC13 and the logo routes use the existing session route class with their `action` (the pipeline's permission name). CC10 and CC11 use the `bare` class with `installMode: 'hosted'`, as `POST /signup` does. CC14 uses the `operator` class.
- `LIMITS` in `api/src/access/rate-limits.ts` gains `signupCheckIp` (60 a minute per client address) and `logoUpload` (20 an hour per organisation). No schema change: counters share the existing `rate_limit_counters` table.
- Logo files: a new upload replaces this organisation's previous unsaved upload (row and object), so unsaved files never pile up. Saving a logo removes the older saved one through the existing object-removal job.
- Stored SVG bytes are the sanitiser's serialised output, never the original upload. The sanitiser runs DOMPurify in its SVG profile through jsdom, with a hook that drops any `href` or `xlink:href` not starting with `#`. Comments, the XML declaration, DOCTYPE, `<metadata>` and editor namespaces are expected to be removed and are tolerated. The upload is refused only when an element or attribute that could run script or load something (`script`, `foreignObject`, `on*`, an external reference) was removed. Tests use a set of hostile SVGs (script, event handler, external `href`, `foreignObject`, `<use>` to a remote file, entity expansion) and real exports from common design tools.
- `jsdom` and `dompurify` become dependencies of `api`.

## Environments

The same change runs on local Compose, the team's hosted copy (deployed on merge to `main`) and released images. There are no new settings and no new secrets.

## Rollback

Redeploy the previous image tag. The migration only adds a table, two nullable columns and indexes, so older api images keep working against the migrated database. The backfill marks setup as done, which older images ignore.

## Sources

- `construction/u19-web-change-admin/nfr-design/logical-components.md`, `security-design.md`, `performance-design.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (CC1 to CC14, deployment change).
- `inception/domain-design/components.md`, `inception/contract-design/contract-summary.md`.
- Existing files checked: `web/Dockerfile`, `deploy/caddy-routes.caddy`, `deploy/Caddyfile.hosted`, `api/src/access/rate-limits.ts`, `api/src/access/pipeline.ts`, `.github/workflows/ci.yml`.
