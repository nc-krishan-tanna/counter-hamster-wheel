-- Self-hosted postgres container init (runs once, on an empty data volume, after 01-roles.sql):
-- the U2 ce_system role, with exactly the SQL an existing install runs to upgrade
-- (deploy/upgrade-u2.sql, mounted at /deploy/upgrade-u2.sql by compose.yaml).
\set ON_ERROR_STOP on
\getenv system_password CE_SYSTEM_PASSWORD
\i /deploy/upgrade-u2.sql
