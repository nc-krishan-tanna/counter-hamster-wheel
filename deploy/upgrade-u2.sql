-- U2 upgrade: the ce_system role (security design NFR14.2; infrastructure specification).
-- Idempotent: safe to run again. Run once on every shape before the first U2 deploy, as the
-- database superuser (self-hosted) or Supabase's `postgres` (hosted):
--   psql -v system_password='<CE_SYSTEM_PASSWORD>' -f deploy/upgrade-u2.sql
-- The password comes only from the psql variable, never from this file. The self-hosted postgres
-- init script (db/init/02-ce-system.sql) includes this file, so new installs get it at first start.
-- ce_system logs in, owns nothing, never bypasses row-level security and gets no table rights:
-- migrate grants it EXECUTE on Tenancy's five lookup functions only.
\set ON_ERROR_STOP on
SELECT set_config('ce.system_password', :'system_password', false) IS NOT NULL AS password_given;
DO $$
BEGIN
  IF current_setting('ce.system_password') = '' THEN
    RAISE EXCEPTION 'set the system_password variable (psql -v system_password=...)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ce_system') THEN
    EXECUTE format(
      'CREATE ROLE ce_system LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS PASSWORD %L',
      current_setting('ce.system_password')
    );
  END IF;
END $$;
SELECT set_config('ce.system_password', '', false) = '' AS password_cleared;
