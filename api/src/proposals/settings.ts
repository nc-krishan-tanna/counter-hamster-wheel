/** The Admin's support settings (BR8.4): how many supporters, or what share of active people, raise a re-assess request. */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { ProblemError, type FieldError } from '../domain/errors.ts';
import { getSupportSettings, saveSupportSettings, type SupportSettings } from './repo.ts';

const adminOnly = (principal: Principal) => {
  if (principal.kind !== 'user' || principal.role !== 'Admin') throw new ProblemError('forbidden');
};

export async function getSettings(db: Db, principal: Principal): Promise<SupportSettings> {
  adminOnly(principal);
  return withOrganisation(db, principal.organisationId, (trx) => getSupportSettings(trx));
}

export async function saveSettings(
  db: Db,
  principal: Principal,
  input: unknown,
): Promise<SupportSettings> {
  adminOnly(principal);
  const body = (input ?? {}) as Record<string, unknown>;
  const errors: FieldError[] = [];
  const whole = (value: unknown, field: string, min: number, max: number) => {
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max)
      return value;
    errors.push({ field, message: `Must be a whole number from ${min} to ${max}.` });
    return min;
  };
  const settings = {
    supporterCount: whole(body.supporterCount, 'supporterCount', 1, 1_000_000),
    activePeoplePercent: whole(body.activePeoplePercent, 'activePeoplePercent', 1, 100),
  };
  if (errors.length > 0) throw new ProblemError('validation-failed', errors);
  await withOrganisation(db, principal.organisationId, (trx) =>
    saveSupportSettings(trx, settings, principal.id),
  );
  return settings;
}
