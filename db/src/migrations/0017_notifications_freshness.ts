import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/** U7 entities.md: the notification kinds U7 serves (NFR design Q1); U6 adds its own later. */
export const NOTIFICATION_KINDS = ['item-stale', 'item.unowned', 'support-session-opened'] as const;

/** FreshnessRun.attempt: the first run of a date and at most three follow-ups (NFR4.2). */
export const FRESHNESS_ATTEMPTS = ['first', 'cont-1', 'cont-2', 'cont-3'] as const;

/**
 * U7 notifications and freshness (entities.md; NFR design Q2; NFR13.2; NFR14.1): the web inbox,
 * email preferences, the reminder log and the run log, each under `organisation_only` row-level
 * security with grants to ce_api only (ce_worker gets none). `freshness_overdue_organisations()`
 * is Tenancy's one cross-organisation count for the missed-run gauge, executable by ce_system only.
 */
export async function up(db: Kysely<unknown>) {
  const kinds = sql.join(NOTIFICATION_KINDS.map((k) => sql.lit(k)));
  const attempts = sql.join(FRESHNESS_ATTEMPTS.map((a) => sql.lit(a)));

  await sql`
    CREATE TABLE notifications (
      notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      -- text, like every user reference: Better Auth's user ids are not uuids.
      recipient_id text NOT NULL,
      kind text NOT NULL CHECK (kind IN (${kinds})),
      subject_type text NOT NULL CHECK (subject_type IN ('item', 'support-session')),
      subject_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      created_on date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
      read_at timestamptz,
      run_date date,
      email_queued_at timestamptz,
      more_waiting integer CHECK (more_waiting >= 1),
      UNIQUE (organisation_id, recipient_id, kind, subject_type, subject_id, created_on)
    );
    CREATE INDEX notifications_inbox_idx
      ON notifications (organisation_id, recipient_id, created_at DESC, notification_id DESC);
    CREATE INDEX notifications_unemailed_idx
      ON notifications (organisation_id, recipient_id, run_date)
      WHERE kind = 'item-stale' AND email_queued_at IS NULL;

    CREATE TABLE notification_preferences (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      user_id text NOT NULL,
      kind text NOT NULL CHECK (kind IN (${kinds})),
      email boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (organisation_id, user_id, kind),
      FOREIGN KEY (organisation_id, user_id) REFERENCES "user" (organisation_id, id)
    );

    CREATE TABLE reminder_log (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      item_id uuid NOT NULL,
      run_date date NOT NULL,
      reviewed_at timestamptz NOT NULL,
      recipient_count integer NOT NULL CHECK (recipient_count >= 0),
      reminded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (organisation_id, item_id, run_date)
    );

    CREATE TABLE freshness_runs (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      run_date date NOT NULL,
      attempt text NOT NULL CHECK (attempt IN (${attempts})),
      finished_at timestamptz NOT NULL,
      complete boolean NOT NULL,
      PRIMARY KEY (organisation_id, run_date, attempt)
    );
  `.execute(db);

  for (const table of [
    'notifications',
    'notification_preferences',
    'reminder_log',
    'freshness_runs',
  ])
    await enableOrganisationPolicy(db, table);
  await sql`
    GRANT SELECT, INSERT, UPDATE ON notifications, notification_preferences, freshness_runs TO ce_api;
    GRANT SELECT, INSERT ON reminder_log TO ce_api;
  `.execute(db);

  // NFR13.2 (monitoring design): counted only 26 hours after the organisation was created and
  // after this migration ran (its own row in the migrations table), so a first deploy never
  // raises the alert before the first 06:00 run.
  await sql`
    CREATE FUNCTION freshness_overdue_organisations()
    RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT count(*)::integer FROM public.organisations o
       WHERE o.status = 'active'
         AND o.created_at < now() - interval '26 hours'
         AND coalesce((SELECT m."timestamp"::timestamptz FROM public.kysely_migration m
                        WHERE m.name = '0017_notifications_freshness'), now())
             < now() - interval '26 hours'
         AND NOT EXISTS (
               SELECT 1 FROM public.freshness_runs r
                WHERE r.organisation_id = o.organisation_id AND r.complete
                  AND r.finished_at > now() - interval '26 hours')
    $$;
    REVOKE ALL ON FUNCTION freshness_overdue_organisations() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION freshness_overdue_organisations() TO ce_system;
  `.execute(db);
}
