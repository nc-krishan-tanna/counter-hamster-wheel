/**
 * RiskSettings data access (entities.md RiskSettings; BR3.5; NFR9.1, NFR14.1). Every statement
 * runs in the caller's `withOrganisation` transaction, so row-level security keeps it to that
 * organisation; a save and its Admin activity entry commit or roll back together.
 */
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { insertActivity } from '../settings/index.ts';

export interface RiskSettingsValues {
  mediumAffectedCount: number;
  highAffectedCount: number;
  mediumTypes: string[];
  highContradictionTypes: string[];
}

export interface RiskSettings extends RiskSettingsValues {
  updatedBy: string | null;
  updatedAt: Date | null;
}

/** entities.md defaults, used whenever an organisation has no row. */
export const DEFAULT_RISK_SETTINGS: Readonly<RiskSettingsValues> = Object.freeze({
  mediumAffectedCount: 5,
  highAffectedCount: 15,
  mediumTypes: ['business-rule-or-policy', 'decision', 'context'],
  highContradictionTypes: ['business-rule-or-policy', 'decision'],
});

export const RISK_SETTINGS_ACTION = 'risk-settings.saved';

const valuesOf = (s: RiskSettingsValues): RiskSettingsValues => ({
  mediumAffectedCount: s.mediumAffectedCount,
  highAffectedCount: s.highAffectedCount,
  mediumTypes: [...s.mediumTypes],
  highContradictionTypes: [...s.highContradictionTypes],
});

export async function getRiskSettings(trx: OrgTransaction): Promise<RiskSettings> {
  const row = await trx
    .selectFrom('risk_settings')
    .select([
      'medium_affected_count as mediumAffectedCount',
      'high_affected_count as highAffectedCount',
      'medium_types as mediumTypes',
      'high_contradiction_types as highContradictionTypes',
      'updated_by as updatedBy',
      'updated_at as updatedAt',
    ])
    .executeTakeFirst();
  return row ?? { ...valuesOf(DEFAULT_RISK_SETTINGS), updatedBy: null, updatedAt: null };
}

type RecordActivity = typeof insertActivity;

/**
 * Inserts the organisation's one row or replaces it (last write wins), then records the old and
 * new values in the Admin activity record in the same transaction.
 */
export async function saveRiskSettings(
  trx: OrgTransaction,
  values: RiskSettingsValues,
  options: { actorId: string; now?: Date; recordActivity?: RecordActivity },
): Promise<RiskSettings> {
  const before = await getRiskSettings(trx);
  const at = options.now ?? new Date();
  const row = {
    medium_affected_count: values.mediumAffectedCount,
    high_affected_count: values.highAffectedCount,
    medium_types: values.mediumTypes,
    high_contradiction_types: values.highContradictionTypes,
    updated_by: options.actorId,
    updated_at: at,
  };
  await trx
    .insertInto('risk_settings')
    .values({ organisation_id: currentOrganisation(), ...row })
    .onConflict((oc) => oc.column('organisation_id').doUpdateSet(row))
    .execute();
  await (options.recordActivity ?? insertActivity)(trx, {
    actorId: options.actorId,
    action: RISK_SETTINGS_ACTION,
    subjectRef: 'risk-settings',
    changedFields: { old: valuesOf(before), new: valuesOf(values) },
  });
  return { ...valuesOf(values), updatedBy: options.actorId, updatedAt: at };
}
