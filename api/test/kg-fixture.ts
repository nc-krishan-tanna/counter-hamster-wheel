/**
 * U3 fixture below the business-logic layer: the U2 fixture plus helpers that arrange items,
 * versions, links, ownership changes and search rows directly as the superuser, with the times,
 * types, owners and context fields a test needs.
 */
import { randomUUID } from 'node:crypto';
import type { OwnerRef, ProposalChanges } from '@ce/db/schema';
import { u2Fixture, type OrgName, type U2Fixture } from './u2-fixture.ts';

export interface KgItem {
  itemId: string;
  versionId: string;
}

export interface ItemFields {
  title?: string;
  content?: string;
  why?: string | null;
  type?: string;
  owners?: OwnerRef[];
  status?: 'active' | 'archived';
  approvedAt?: Date;
  approvalRule?: string | null;
  validUntil?: string | null;
  stillRelevantWhile?: string | null;
  typeFields?: Record<string, unknown>;
  reviewPeriodDays?: number;
  sources?: object[];
}

export interface KgFixture extends U2Fixture {
  item(org: OrgName, fields?: ItemFields): Promise<KgItem>;
  /** A new version of an existing item; the item moves to it. */
  version(org: OrgName, item: KgItem, fields?: ItemFields): Promise<KgItem>;
  link(org: OrgName, from: KgItem, to: KgItem, type?: string, addedAt?: Date): Promise<string>;
  unlink(linkId: string, version: KgItem, at?: Date): Promise<void>;
  removeOwner(org: OrgName, item: KgItem, userId: string, at?: Date): Promise<void>;
  orgId(org: OrgName): string;
  /** An open proposal (as U1's propose would record it, without its checks). */
  proposal(
    org: OrgName,
    p: {
      kind?: 'create' | 'change' | 'add-link' | 'remove-link';
      item?: KgItem;
      baseVersionId?: string;
      changes: ProposalChanges;
      reason?: string;
      proposerId?: string;
    },
  ): Promise<{ proposalId: string; itemId: string }>;
  /** The current version id of an item. */
  current(itemId: string): Promise<KgItem>;
}

export async function kgFixture(): Promise<KgFixture> {
  const f = await u2Fixture();
  const orgId = (org: OrgName) => f.s[org].organisationId;

  async function insertVersion(
    org: OrgName,
    itemId: string,
    number: number,
    fields: ItemFields,
    create: boolean,
  ): Promise<KgItem> {
    const versionId = randomUUID();
    const proposalId = randomUUID();
    const at = fields.approvedAt ?? new Date();
    const owner = f.s[org].ownerId;
    const owners = fields.owners ?? [{ kind: 'user', ref_id: owner }];
    const title = fields.title ?? 'Item';
    const status = fields.status ?? 'active';
    // One client for the transaction: the item and its first version commit together.
    const client = await f.t.pool('superuser').connect();
    const q = (text: string, params: unknown[] = []) => client.query(text, params);
    await q('BEGIN');
    try {
      await q(
        `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, (SELECT current_version_id FROM items WHERE item_id = $4), '{}', 'fixture reason', 'person', 'user', $5, 'approved', $6, 'h')`,
        [proposalId, orgId(org), create ? 'create' : 'change', itemId, owner, proposalId],
      );
      if (create)
        await q(
          `INSERT INTO items (item_id, organisation_id, type, current_version_id, status, last_reviewed_at, last_reviewed_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $6)`,
          [itemId, orgId(org), fields.type ?? 'process', versionId, status, at, owner],
        );
      await q(
        `INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, why, owners, sources, proposal_id, approved_by, approved_at,
                                    type_fields, review_period_days, status, approval_rule, valid_until, still_relevant_while)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [
          versionId,
          orgId(org),
          itemId,
          number,
          title,
          fields.content ?? `${title} content`,
          fields.why ?? null,
          JSON.stringify(owners),
          JSON.stringify(fields.sources ?? [{ kind: 'system', title: 'Fixture' }]),
          proposalId,
          owner,
          at,
          JSON.stringify(fields.typeFields ?? {}),
          fields.reviewPeriodDays ?? 90,
          status,
          fields.approvalRule ?? null,
          fields.validUntil ?? null,
          fields.stillRelevantWhile ?? null,
        ],
      );
      if (!create)
        await q(
          `UPDATE items SET current_version_id = $1, status = $2, last_reviewed_at = $3, last_reviewed_by = $4 WHERE item_id = $5`,
          [versionId, status, at, owner, itemId],
        );
      await q(`DELETE FROM item_search WHERE item_id = $1`, [itemId]);
      if (status === 'active')
        await q(
          `INSERT INTO item_search (organisation_id, item_id, document)
           SELECT organisation_id, item_id, item_search_document(title, why, content, type_fields) FROM item_versions WHERE version_id = $1`,
          [versionId],
        );
      await q('COMMIT');
    } catch (error) {
      await q('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { itemId, versionId };
  }

  return {
    ...f,
    orgId,
    item: (org, fields = {}) => insertVersion(org, randomUUID(), 1, fields, true),
    async version(org, item, fields = {}) {
      const { rows } = await f.su(
        `SELECT max(version_number)::int AS n FROM item_versions WHERE item_id = $1`,
        [item.itemId],
      );
      return insertVersion(org, item.itemId, Number(rows[0]!.n) + 1, fields, false);
    },
    async link(org, from, to, type = 'relates-to', addedAt = new Date()) {
      const { rows } = await f.su(
        `INSERT INTO links (organisation_id, from_item_id, to_item_id, link_type, added_in_version_id, added_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING link_id`,
        [orgId(org), from.itemId, to.itemId, type, from.versionId, addedAt],
      );
      return rows[0]!.link_id as string;
    },
    async unlink(linkId, version, at = new Date()) {
      await f.su(
        `UPDATE links SET removed_in_version_id = $1, removed_at = $2 WHERE link_id = $3`,
        [version.versionId, at, linkId],
      );
    },
    async proposal(org, p) {
      const kind = p.kind ?? (p.item ? 'change' : 'create');
      const itemId = p.item?.itemId ?? randomUUID();
      const proposalId = randomUUID();
      await f.su(
        `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'person', 'user', $8, $9, 'h')`,
        [
          proposalId,
          orgId(org),
          kind,
          itemId,
          kind === 'create' ? null : (p.baseVersionId ?? p.item?.versionId),
          JSON.stringify(p.changes),
          p.reason ?? 'Because it changed',
          p.proposerId ?? f.s[org].contributorId ?? f.s[org].ownerId,
          proposalId,
        ],
      );
      return { proposalId, itemId };
    },
    async current(itemId) {
      const { rows } = await f.su(`SELECT current_version_id FROM items WHERE item_id = $1`, [
        itemId,
      ]);
      return { itemId, versionId: rows[0]!.current_version_id as string };
    },
    async removeOwner(org, item, userId, at = new Date()) {
      await f.su(
        `INSERT INTO ownership_changes (organisation_id, item_id, removed_owner, reason, became_unowned, occurred_at)
         VALUES ($1, $2, $3, 'owner-deactivated', false, $4)`,
        [orgId(org), item.itemId, userId, at],
      );
    },
  };
}
