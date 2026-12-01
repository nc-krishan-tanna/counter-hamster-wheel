/**
 * OrgSettings data access: the organisation's settings row and the insert-only Admin activity
 * record (BR5.6), each under row-level security through `withOrganisation`.
 */
import { sql } from 'kysely';
import type { PrivacyPreset, SensitiveContentPolicy } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { decodeKeyset, dropAt, encodeKeyset, pageOf } from '../repo/page.ts';

export interface Settings {
  privacyPreset: PrivacyPreset;
  securityClassifications: string[];
  sensitiveContentPolicy: SensitiveContentPolicy;
  rawContentRetentionDays: number | null;
  personalDataRequests: boolean;
  defaultReviewPeriodDays: number;
  logoRef: string | null;
  primaryColour: string | null;
  updatedBy: string | null;
  updatedAt: Date;
}

export type SettingsPatch = Partial<Omit<Settings, 'updatedBy' | 'updatedAt'>>;

export async function getSettings(trx: OrgTransaction): Promise<Settings> {
  return trx
    .selectFrom('organisation_settings')
    .select([
      'privacy_preset as privacyPreset',
      'security_classifications as securityClassifications',
      'sensitive_content_policy as sensitiveContentPolicy',
      'raw_content_retention_days as rawContentRetentionDays',
      'personal_data_requests as personalDataRequests',
      'default_review_period_days as defaultReviewPeriodDays',
      'logo_ref as logoRef',
      'primary_colour as primaryColour',
      'updated_by as updatedBy',
      'updated_at as updatedAt',
    ])
    .executeTakeFirstOrThrow();
}

export async function updateSettings(trx: OrgTransaction, patch: SettingsPatch, updatedBy: string) {
  const set = {
    ...(patch.privacyPreset !== undefined ? { privacy_preset: patch.privacyPreset } : {}),
    ...(patch.securityClassifications !== undefined
      ? { security_classifications: patch.securityClassifications }
      : {}),
    ...(patch.sensitiveContentPolicy !== undefined
      ? { sensitive_content_policy: patch.sensitiveContentPolicy }
      : {}),
    ...(patch.rawContentRetentionDays !== undefined
      ? { raw_content_retention_days: patch.rawContentRetentionDays }
      : {}),
    ...(patch.personalDataRequests !== undefined
      ? { personal_data_requests: patch.personalDataRequests }
      : {}),
    ...(patch.defaultReviewPeriodDays !== undefined
      ? { default_review_period_days: patch.defaultReviewPeriodDays }
      : {}),
    ...(patch.logoRef !== undefined ? { logo_ref: patch.logoRef } : {}),
    ...(patch.primaryColour !== undefined ? { primary_colour: patch.primaryColour } : {}),
  };
  await trx
    .updateTable('organisation_settings')
    .set({ ...set, updated_by: updatedBy, updated_at: new Date() })
    .execute();
}

// ---------- Admin activity (insert-only) ----------

export interface ActivityEntry {
  entryId: string;
  actorId: string;
  action: string;
  subjectRef: string;
  changedFields: unknown;
  occurredAt: Date;
}

export async function insertActivity(
  trx: OrgTransaction,
  e: { actorId: string; action: string; subjectRef: string; changedFields?: object },
) {
  await trx
    .insertInto('admin_activity')
    .values({
      organisation_id: currentOrganisation(),
      actor_id: e.actorId,
      action: e.action,
      subject_ref: e.subjectRef,
      changed_fields: e.changedFields ? JSON.stringify(e.changedFields) : null,
    })
    .execute();
}

/** Newest first, keyset-paged on (occurred_at, entry_id) (NFR2.3, C1 pagination). */
export async function listActivity(
  trx: OrgTransaction,
  o: { limit: number; cursor?: string },
): Promise<{ entries: ActivityEntry[]; nextCursor: string | null }> {
  const after = decodeKeyset(o.cursor);
  let q = trx
    .selectFrom('admin_activity')
    .select([
      'entry_id as entryId',
      'actor_id as actorId',
      'action',
      'subject_ref as subjectRef',
      'changed_fields as changedFields',
      'occurred_at as occurredAt',
      sql<string>`occurred_at::text`.as('at'),
    ])
    .orderBy('occurred_at', 'desc')
    .orderBy('entry_id', 'desc')
    .limit(o.limit + 1);
  if (after)
    q = q.where(
      sql<boolean>`(occurred_at, entry_id) < (${after.at}::timestamptz, ${after.id}::uuid)`,
    );
  const { items, nextCursor } = pageOf(await q.execute(), o.limit, (l) =>
    encodeKeyset(l.at, l.entryId),
  );
  return { entries: items.map(dropAt), nextCursor };
}

/** Entries about any of the given subjects (export, BR3.6). */
export async function activityAbout(trx: OrgTransaction, subjectRefs: string[]) {
  if (subjectRefs.length === 0) return [];
  return trx
    .selectFrom('admin_activity')
    .select([
      'entry_id as entryId',
      'actor_id as actorId',
      'action',
      'subject_ref as subjectRef',
      'changed_fields as changedFields',
      'occurred_at as occurredAt',
    ])
    .where('subject_ref', 'in', subjectRefs)
    .orderBy('occurred_at')
    .execute();
}
