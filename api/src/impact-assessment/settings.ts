/**
 * Risk settings for Admins (W5; BR3.5; NFR5.1, NFR9.1). Only an Admin reads or saves; a save is
 * checked (whole counts of at least 1, high above medium, active type keys only), then written
 * with who and when and its Admin activity entry in one transaction. Last write wins.
 */
import { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { ProblemError, type FieldError } from '../domain/errors.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import {
  getRiskSettings,
  saveRiskSettings,
  type RiskSettings,
  type RiskSettingsValues,
} from './repo.ts';

export interface RiskSettingsView extends RiskSettingsValues {
  updatedBy?: string;
  updatedAt?: Date;
}

const MAX_TYPES = 50;
const count = z.number().int().min(1).max(1_000_000);
const typeKeys = z.array(z.string().min(1).max(40)).max(MAX_TYPES);
const fields = {
  mediumAffectedCount: count,
  highAffectedCount: count,
  mediumTypes: typeKeys,
  highContradictionTypes: typeKeys,
} as const;
type Field = keyof typeof fields;

const MESSAGES: Record<Field, string> = {
  mediumAffectedCount: 'Give a whole number of at least 1.',
  highAffectedCount: 'Give a whole number of at least 1.',
  mediumTypes: 'List the keys of active item types.',
  highContradictionTypes: 'List the keys of active item types.',
};

function viewOf(s: RiskSettings): RiskSettingsView {
  return {
    mediumAffectedCount: s.mediumAffectedCount,
    highAffectedCount: s.highAffectedCount,
    mediumTypes: s.mediumTypes,
    highContradictionTypes: s.highContradictionTypes,
    ...(s.updatedBy ? { updatedBy: s.updatedBy } : {}),
    ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
  };
}

function requireAdmin(actor: Principal) {
  if (actor.role !== 'Admin') throw new ProblemError('forbidden');
}

/** Shape and the count rule; type keys are checked against the organisation's types later. */
function checkShape(input: unknown): RiskSettingsValues {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const errors: FieldError[] = [];
  for (const field of Object.keys(fields) as Field[])
    if (!fields[field].safeParse(body[field]).success)
      errors.push({ field, message: MESSAGES[field] });
  if (errors.length > 0) throw new ProblemError('validation-failed', errors);
  const values = body as unknown as RiskSettingsValues;
  if (values.highAffectedCount <= values.mediumAffectedCount)
    throw new ProblemError('validation-failed', [
      { field: 'highAffectedCount', message: 'Must be greater than mediumAffectedCount.' },
    ]);
  return {
    mediumAffectedCount: values.mediumAffectedCount,
    highAffectedCount: values.highAffectedCount,
    mediumTypes: [...new Set(values.mediumTypes)],
    highContradictionTypes: [...new Set(values.highContradictionTypes)],
  };
}

export function createRiskSettings(deps: { db: Db; now?: () => Date }) {
  return {
    async read(actor: Principal): Promise<RiskSettingsView> {
      requireAdmin(actor);
      return viewOf(
        await withOrganisation(deps.db, actor.organisationId, (trx) => getRiskSettings(trx)),
      );
    },

    async save(actor: Principal, input: unknown): Promise<RiskSettingsView> {
      requireAdmin(actor);
      const values = checkShape(input);
      const saved = await withOrganisation(deps.db, actor.organisationId, async (trx) => {
        const { itemTypes } = await KnowledgeGraphReader.typeDefinitions(trx);
        const active = new Set(itemTypes.map((t) => t.typeKey));
        const errors: FieldError[] = (['mediumTypes', 'highContradictionTypes'] as const)
          .filter((field) => values[field].some((key) => !active.has(key)))
          .map((field) => ({ field, message: MESSAGES[field] }));
        if (errors.length > 0) throw new ProblemError('validation-failed', errors);
        return saveRiskSettings(trx, values, {
          actorId: actor.id,
          now: deps.now?.() ?? new Date(),
        });
      });
      return viewOf(saved);
    },
  };
}

export type RiskSettingsService = ReturnType<typeof createRiskSettings>;
