/**
 * Reading knowledge (W5 item page, W6 MCP). Readers see the approved version; open proposals are
 * listed apart, "not yet approved" (BR4.1); search covers approved items only (BR4.2). An open
 * create proposal is not an item yet: only its proposer and named human owners see it (W5 step 5).
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { getItemView, getVersion, listHistory, listItems } from '../repo/items.ts';
import { displayNames } from '../repo/principals.ts';
import { getVisibleProposalRow, listProposals, listProposalsForItem } from '../repo/proposals.ts';
import { searchItems } from '../repo/search.ts';
import { pageOf } from '../repo/page.ts';
import type { ProposalStatus } from '@ce/db/schema';
import { itemStrength, seesSources } from '../extraction/index.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { etagOf, itemEtag } from './etag.ts';
import { ProblemError, notFound } from './errors.ts';
import { isUuid } from './proposal-schema.ts';

const inOrg = <T>(db: Db, p: Principal, fn: (trx: OrgTransaction) => Promise<T>) =>
  withOrganisation(db, p.organisationId, fn, { readOnly: p.readOnly });

export async function readItem(db: Db, principal: Principal, itemId: string) {
  if (!isUuid(itemId)) throw notFound();
  return inOrg(db, principal, async (trx) => {
    const item = await getItemView(trx, itemId);
    // U3 W2: current owners, freshness, review data, restricted sources, links' archived ends.
    const kg = await KnowledgeGraphReader.readItem(trx, itemId, { role: principal.role });
    if (!item || !kg) throw notFound();
    const history = await listHistory(trx, itemId);
    const proposals = await listProposalsForItem(trx, itemId);
    const openProposals = proposals.filter((p) => p.status === 'open');
    const closedProposals = proposals.filter(
      (p) => p.status === 'rejected' || p.status === 'out-of-date',
    );
    const names = await displayNames(trx, [
      ...item.version.owners.map((o) => o.ref_id),
      ...kg.owners.map((o) => o.ref_id),
      ...history.flatMap((h) => [h.proposerId, h.deciderId]),
      ...proposals.flatMap((p) => [p.proposerId, p.decision?.deciderId ?? '']).filter(Boolean),
    ]);
    // U9 BR7.1: "Seen in N places" for all; its sources for Admins and the item's owners.
    const strength = await itemStrength(trx, itemId, await seesSources(trx, principal, kg.owners));
    return {
      item,
      kg,
      history,
      openProposals,
      closedProposals,
      strength,
      names: Object.fromEntries(names),
      etag: itemEtag(item.version.versionId),
    };
  });
}

/** U1's version list, and U3's history with before/after (W3). */
export async function itemVersions(db: Db, principal: Principal, itemId: string) {
  if (!isUuid(itemId)) throw notFound();
  return inOrg(db, principal, async (trx) => {
    if (!(await getItemView(trx, itemId))) throw notFound();
    return {
      versions: await listHistory(trx, itemId),
      entries: await KnowledgeGraphReader.history(trx, itemId),
    };
  });
}

/** W2, W7 (BR4.2, BR8.3): the item's live links and its neighbours at depth 1 or 2. */
export async function itemLinks(
  db: Db,
  principal: Principal,
  itemId: string,
  options: { depth: number; includeArchived: boolean },
) {
  if (!isUuid(itemId)) throw notFound();
  return inOrg(db, principal, async (trx) => {
    if ((await KnowledgeGraphReader.items(trx, [itemId])).length === 0) throw notFound();
    return {
      links: await KnowledgeGraphReader.links(trx, itemId),
      neighbours: await KnowledgeGraphReader.neighbours(trx, [itemId], options.depth, {
        includeArchived: options.includeArchived,
      }),
    };
  });
}

const badCursor = () =>
  new ProblemError('validation-failed', [
    { field: 'cursor', message: 'Not a cursor from /graph.' },
  ]);

/** Graph cursor: the page moment and the last item's key, so any api copy serves any page. */
function decodeGraphCursor(cursor: string) {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'string')) {
      const [asOf, at, id] = v as [string, string, string];
      if (!Number.isNaN(Date.parse(asOf)) && !Number.isNaN(Date.parse(at)) && isUuid(id))
        return { asOf: new Date(asOf), after: { at, id } };
    }
  } catch {
    // reported below
  }
  throw badCursor();
}

/** NFR3.1, BR8.4: one page of the map, every page read as at the first page's moment. */
export async function graph(
  db: Db,
  principal: Principal,
  options: { cursor?: string; limit: number; asOf?: string },
) {
  const fromCursor = options.cursor ? decodeGraphCursor(options.cursor) : undefined;
  const asOf = fromCursor?.asOf ?? (options.asOf ? new Date(options.asOf) : new Date());
  const page = await inOrg(db, principal, (trx) =>
    KnowledgeGraphReader.graphPage(trx, { asOf, limit: options.limit, after: fromCursor?.after }),
  );
  return {
    asOf: asOf.toISOString(),
    items: page.items.map(({ itemId, title, type, status, ownerIds, contextId }) => ({
      itemId,
      title,
      type,
      status,
      ownerIds,
      contextId,
    })),
    links: page.links,
    nextCursor: page.next
      ? Buffer.from(JSON.stringify([asOf.toISOString(), page.next.at, page.next.id])).toString(
          'base64url',
        )
      : null,
  };
}

/** BR1.1, BR3.1: the active item and link types. */
export function typeDefinitions(db: Db, principal: Principal) {
  return inOrg(db, principal, (trx) => KnowledgeGraphReader.typeDefinitions(trx));
}

export async function listItemsPage(
  db: Db,
  principal: Principal,
  options: { limit: number; cursor?: string; type?: string },
) {
  const after = options.cursor && isUuid(options.cursor) ? options.cursor : undefined;
  const rows = await inOrg(db, principal, (trx) =>
    listItems(trx, { limit: options.limit + 1, after, type: options.type }),
  );
  return pageOf(rows, options.limit, (last) => last.itemId);
}

/** BR4.2 search, each result's owners with their display names. */
export function searchKnowledge(
  db: Db,
  principal: Principal,
  text: string,
  options: { type?: string; limit?: number },
) {
  return inOrg(db, principal, async (trx) => {
    const results = await searchItems(trx, text, options);
    const names = await displayNames(
      trx,
      results.flatMap((r) => r.owners.map((o) => o.ref_id)),
    );
    return results.map((r) => ({
      ...r,
      owners: r.owners.map((o) => ({ ...o, name: names.get(o.ref_id) ?? null })),
    }));
  });
}

/** A create proposal (no item yet) is visible to its proposer and the human owners it names. */
export function listVisibleProposals(
  db: Db,
  principal: Principal,
  options: { status?: ProposalStatus; limit?: number },
) {
  return inOrg(db, principal, (trx) =>
    listProposals(trx, {
      status: options.status,
      limit: options.limit ?? 50,
      visibleTo: principal,
    }),
  );
}

/** The proposal with the item's current version beside it (W4 step 1). */
export async function getVisibleProposal(db: Db, principal: Principal, proposalId: string) {
  if (!isUuid(proposalId)) throw notFound();
  return inOrg(db, principal, async (trx) => {
    const proposal = await getVisibleProposalRow(trx, proposalId, principal);
    if (!proposal) throw notFound();
    const item = proposal.kind === 'create' ? undefined : await getItemView(trx, proposal.itemId);
    const currentVersion = item?.version ?? null;
    const baseVersion = proposal.baseVersionId
      ? ((await getVersion(trx, proposal.baseVersionId)) ?? null)
      : null;
    return { proposal, currentVersion, baseVersion, etag: etagOf(proposal) };
  });
}
