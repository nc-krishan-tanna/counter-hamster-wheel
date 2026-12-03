/**
 * W3 "still correct" (BR3.1, BR3.2): the item must be active in this organisation (404 first),
 * then only its human owners, or Approvers and Admins when no active person owns it, may confirm;
 * Readers and service accounts never. The write is U3's `recordConfirmation`, the one use of
 * `KnowledgeGraphWriter` this module is allowed (eslint.config.js).
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { notFound, ProblemError } from '../domain/errors.ts';
import { KnowledgeGraphReader, KnowledgeGraphWriter } from '../knowledge-graph/index.ts';

const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const forbidden = () => new ProblemError('forbidden');

export interface Confirmed {
  itemId: string;
  lastReviewedAt: Date;
  dueAt: Date;
}

export function createConfirmations(deps: { db: Db }) {
  async function confirm(principal: Principal, itemId: string): Promise<Confirmed> {
    if (principal.kind !== 'user') throw forbidden();
    if (!UUID.test(itemId)) throw notFound();
    return withOrganisation(deps.db, principal.organisationId, async (trx) => {
      const [item] = await KnowledgeGraphReader.getItems(trx, [itemId]);
      if (!item || item.status !== 'active') throw notFound();
      if (principal.role === 'Reader') throw forbidden();
      const owners = (await KnowledgeGraphReader.currentOwners(trx, [itemId])).get(itemId) ?? [];
      const people = await KnowledgeGraphReader.expandToPeople(trx, owners);
      const allowed =
        people.includes(principal.id) ||
        (people.length === 0 && (principal.role === 'Approver' || principal.role === 'Admin'));
      if (!allowed) throw forbidden();
      const { confirmedAt } = await KnowledgeGraphWriter.recordConfirmation(trx, {
        itemId,
        userId: principal.id,
      });
      return {
        itemId,
        lastReviewedAt: confirmedAt,
        dueAt: new Date(confirmedAt.getTime() + item.reviewPeriodDays * DAY_MS),
      };
    });
  }
  return { confirm };
}

export type Confirmations = ReturnType<typeof createConfirmations>;
