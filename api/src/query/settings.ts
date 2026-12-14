/** WF7 the Admin's Ask settings (BR6.2; NFR5.5): conversation retention, 1 to 90 days, default 7. */
import { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { getAskSettings, saveAskSettings } from './repo.ts';
import { parseInput, type QueryContext } from './search.ts';
import { QUERY_LIMITS } from './types.ts';

const input = z
  .object({
    conversationRetentionDays: z
      .number()
      .int()
      .min(QUERY_LIMITS.retentionMin)
      .max(QUERY_LIMITS.retentionMax),
  })
  .strict();

const adminOnly = (principal: Principal) => {
  if (principal.kind !== 'user' || principal.role !== 'Admin') throw new ProblemError('forbidden');
};

export function createAskSettings(ctx: QueryContext) {
  return {
    async getAskSettings(principal: Principal) {
      adminOnly(principal);
      return withOrganisation(ctx.db, principal.organisationId, getAskSettings, { readOnly: true });
    },
    /** Applies at once: expiry is worked out from this value on every read (BR6.1). */
    async saveAskSettings(principal: Principal, body: unknown) {
      adminOnly(principal);
      const { conversationRetentionDays: days } = parseInput(input, body);
      return withOrganisation(ctx.db, principal.organisationId, async (trx) => {
        await saveAskSettings(trx, { days, userId: principal.id, now: ctx.now() });
        ctx.log({ msg: 'ask settings saved', organisationId: principal.organisationId, days });
        return getAskSettings(trx);
      });
    },
  };
}
