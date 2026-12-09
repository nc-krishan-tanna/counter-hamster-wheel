import { sql, type Kysely } from 'kysely';

/**
 * U11 NFR5.24 (security design, The U8 push changes): a pending push token, so U8 can answer a
 * provider's handshake that arrives while a subscription is still being created. The pending hash
 * matches for 10 minutes after `pending_since`; `token_hash` becomes nullable because a first
 * subscribe has no active token yet. The lookup function is replaced (its return columns change),
 * keeping SECURITY DEFINER, the fixed search path and the grants of 0018.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE push_subscriptions
      ADD COLUMN pending_token_hash text UNIQUE,
      ADD COLUMN pending_since timestamptz,
      ALTER COLUMN token_hash DROP NOT NULL;

    DROP FUNCTION ingestion_push_target(text);
    CREATE FUNCTION ingestion_push_target(p_token_hash text)
    RETURNS TABLE (organisation_id uuid, connection_id uuid, kind_id text, pending boolean)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT p.organisation_id, p.connection_id, c.kind_id, false
        FROM public.push_subscriptions p
        JOIN public.connections c ON c.connection_id = p.connection_id
       WHERE p.token_hash = p_token_hash
      UNION ALL
      SELECT p.organisation_id, p.connection_id, c.kind_id, true
        FROM public.push_subscriptions p
        JOIN public.connections c ON c.connection_id = p.connection_id
       WHERE p.pending_token_hash = p_token_hash
         AND p.pending_since > now() - interval '10 minutes'
    $$;
    REVOKE ALL ON FUNCTION ingestion_push_target(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ingestion_push_target(text) TO ce_api;
  `.execute(db);
}
