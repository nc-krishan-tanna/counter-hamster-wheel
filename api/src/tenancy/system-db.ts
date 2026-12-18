/**
 * The `ce_system` connection (NFR14.2): Tenancy's only cross-organisation path. Each lookup calls
 * one definer function and returns a boolean or ids. Importable only inside `api/src/tenancy/`
 * (lint rule).
 */
import { sql } from 'kysely';
import type { SealedJson } from '@ce/db/ai-key-seal';
import type { Db } from '../db/pool.ts';
import { createDb } from '../db/pool.ts';

/** A 2-connection pool, used only here (logical components). */
export const createSystemDb = (url: string): Db => createDb(url, 2);

const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export async function emailInUseElsewhere(sys: Db, email: string, organisationId: string | null) {
  const { rows } = await sql<{
    v: boolean;
  }>`SELECT email_in_use_elsewhere(${email}, ${organisationId}::uuid) AS v`.execute(sys);
  return rows[0]?.v === true;
}

export async function organisationForChatWorkspace(
  sys: Db,
  platform: string,
  externalWorkspaceId: string,
) {
  const { rows } = await sql<{
    v: string | null;
  }>`SELECT organisation_for_chat_workspace(${platform}, ${externalWorkspaceId}) AS v`.execute(sys);
  return rows[0]?.v ?? null;
}

/** U16 BR5.2: an organisation's keyed chat links for a platform, found by its address. */
export async function chatLinksForAddress(sys: Db, address: string, platform: string) {
  const { rows } = await sql<{
    organisation_id: string;
    status: 'active' | 'suspended';
    chat_workspace_link_id: string;
    external_workspace_id: string;
    sealed_credentials: SealedJson;
  }>`SELECT * FROM chat_links_for_address(${address}, ${platform})`.execute(sys);
  return rows.map((r) => ({
    organisationId: r.organisation_id,
    status: r.status,
    chatWorkspaceLinkId: r.chat_workspace_link_id,
    externalWorkspaceId: r.external_workspace_id,
    sealed: r.sealed_credentials,
  }));
}

export async function workspaceLinkedElsewhere(
  sys: Db,
  platform: string,
  externalWorkspaceId: string,
  organisationId: string,
) {
  const { rows } = await sql<{
    v: boolean;
  }>`SELECT workspace_linked_elsewhere(${platform}, ${externalWorkspaceId}, ${organisationId}::uuid) AS v`.execute(
    sys,
  );
  return rows[0]?.v === true;
}

export async function activeOrganisations(sys: Db): Promise<string[]> {
  const { rows } = await sql<{ v: string }>`SELECT v FROM active_organisations() AS v`.execute(sys);
  return rows.map((r) => r.v);
}

/** U7 (NFR13.2): active organisations whose daily freshness check is overdue. */
export async function freshnessOverdueOrganisations(sys: Db): Promise<number> {
  const { rows } = await sql<{
    v: number;
  }>`SELECT freshness_overdue_organisations() AS v`.execute(sys);
  return Number(rows[0]?.v ?? 0);
}

/** The session's organisation while it is open and owned by this operator; otherwise null. */
export async function supportSessionCheck(sys: Db, supportSessionId: string, operatorId: string) {
  if (!isUuid(supportSessionId)) return null;
  const { rows } = await sql<{
    v: string | null;
  }>`SELECT support_session_check(${supportSessionId}::uuid, ${operatorId}) AS v`.execute(sys);
  return rows[0]?.v ?? null;
}
