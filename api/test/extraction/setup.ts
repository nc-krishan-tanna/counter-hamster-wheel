/**
 * U9 fixture: U3's knowledge-graph fixture plus source documents (with a stored version) and
 * extracted proposals, arranged as the superuser so each test sets up only what it reads.
 */
import { randomUUID } from 'node:crypto';
import type { ProposalStatus } from '@ce/db/schema';
import type { Principal } from '../../src/access/principal.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';
import type { OrgName } from '../u2-fixture.ts';

export const hashOf = (n: number | string) => String(n).padStart(64, '0');

export interface U9Fixture extends KgFixture {
  /** A source document of `org`'s upload connection with version 1 (`hashOf(1)`). */
  doc(
    org?: OrgName,
    o?: { title?: string; url?: string | null; author?: string | null },
  ): Promise<string>;
  /** A stored version of `doc` with the given hash and passages. */
  docVersion(
    org: OrgName,
    doc: string,
    n: number,
    hash: string,
    excerptIndex?: { start: number; end: number; hash: string }[],
  ): Promise<void>;
  /** An extracted proposal (origin `extraction`) in `status`; `item` makes it a change. */
  extracted(
    org: OrgName,
    o: { item?: KgItem; status?: ProposalStatus; title?: string; updatedAt?: Date },
  ): Promise<string>;
  /** Empties U9's tables. */
  resetExtraction(): Promise<void>;
  /** The organisation's extraction service account (made once, as sign-up makes it). */
  extractor(org?: OrgName): Promise<Principal>;
}

/** Seeded organisations are made without sign-up, so the test makes their extraction account. */
export async function ensureExtractionAccount(
  su: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>,
  organisationId: string,
): Promise<{ id: string; role: string }> {
  const found = await su(
    `SELECT service_account_id, role FROM service_accounts WHERE organisation_id = $1 AND purpose = 'extraction'`,
    [organisationId],
  );
  if (found.rows[0])
    return { id: found.rows[0].service_account_id as string, role: found.rows[0].role as string };
  const id = randomUUID();
  const apiKeyId = randomUUID();
  await su(
    `INSERT INTO apikey (id, "configId", name, "referenceId", key, enabled, "rateLimitEnabled", "requestCount", "createdAt", "updatedAt")
     VALUES ($1, 'default', 'extraction', $2, $3, false, false, 0, now(), now())`,
    [apiKeyId, id, randomUUID()],
  );
  await su(
    `INSERT INTO service_accounts (service_account_id, organisation_id, name, role, purpose, api_key_id)
     VALUES ($1, $2, 'Extraction', 'Contributor', 'extraction', $3)`,
    [id, organisationId, apiKeyId],
  );
  return { id, role: 'Contributor' };
}

export async function u9Fixture(): Promise<U9Fixture> {
  return withU9(await kgFixture());
}

/** U9's helpers on any fixture built on U3's (the U8 api harness too). */
export function withU9<F extends KgFixture>(f: F): F & Omit<U9Fixture, keyof KgFixture> {
  const docVersion: U9Fixture['docVersion'] = async (org, doc, n, hash, excerptIndex = []) => {
    const orgId = f.orgId(org);
    await f.su(
      `INSERT INTO source_document_versions (source_document_id, organisation_id, version_number, content_hash, text_ref, excerpt_index, text_length, changed_at)
       VALUES ($1, $2, $3, $4, $5, $6, 100, now())`,
      [doc, orgId, n, hash, `${orgId}/docs/${doc}/${n}/text`, JSON.stringify(excerptIndex)],
    );
    await f.su(
      `UPDATE source_documents SET current_version = $2, current_content_hash = $3 WHERE source_document_id = $1`,
      [doc, n, hash],
    );
  };
  return {
    ...f,
    docVersion,
    async doc(org = 'acme', o = {}) {
      const { rows } = await f.su(
        `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, url, author, source_timestamp, status)
         SELECT organisation_id, connection_id, $2, 'document', $3, $4, $5, now(), 'active'
           FROM connections WHERE organisation_id = $1 AND kind_id = 'upload'
         RETURNING source_document_id`,
        [
          f.orgId(org),
          `ext-${randomUUID()}`,
          o.title ?? 'Generated document',
          o.url ?? null,
          o.author ?? null,
        ],
      );
      const doc = rows[0]!.source_document_id as string;
      await docVersion(org, doc, 1, hashOf(1));
      return doc;
    },
    async extracted(org, o) {
      const { proposalId } = await f.proposal(org, {
        kind: o.item ? 'change' : 'create',
        ...(o.item ? { item: o.item, baseVersionId: o.item.versionId } : {}),
        changes: { title: o.title ?? 'Extracted rule', content: 'Generated rule text.' },
      });
      await f.su(
        `UPDATE proposals SET origin = 'extraction', status = $2, updated_at = $3 WHERE proposal_id = $1`,
        [proposalId, o.status ?? 'open', o.updatedAt ?? new Date()],
      );
      return proposalId;
    },
    async extractor(org = 'acme') {
      const a = await ensureExtractionAccount(f.su, f.orgId(org));
      return { kind: 'service-account', id: a.id, role: a.role, organisationId: f.orgId(org) };
    },
    async resetExtraction() {
      await f.su(
        `TRUNCATE extraction_documents, extraction_runs, read_passages, extraction_statements, sightings, item_strength, extraction_usage, extraction_settings`,
      );
    },
  };
}
