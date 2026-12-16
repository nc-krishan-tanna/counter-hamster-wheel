/** The JSON shapes the web page, REST clients and MCP agents receive. */
import type { OwnerRef } from '@ce/db/schema';
import type { readItem } from './domain/read.ts';
import type { HistoryEntry } from './repo/items.ts';
import type { ProposalRow, ProposalWithDecision } from './repo/proposals.ts';

type Names = Record<string, string>;
type ItemRead = Awaited<ReturnType<typeof readItem>>;

const person = (id: string, names: Names) => ({ id, name: names[id] ?? null });

export const ownersView = (owners: OwnerRef[], names: Names) =>
  owners.map((o) => ({ kind: o.kind, refId: o.ref_id, name: names[o.ref_id] ?? null }));

export function proposalView(p: ProposalRow | ProposalWithDecision, names: Names = {}) {
  const decision =
    'decision' in p && p.decision
      ? { ...p.decision, decider: person(p.decision.deciderId, names) }
      : null;
  return {
    proposalId: p.proposalId,
    kind: p.kind,
    itemId: p.itemId,
    baseVersionId: p.baseVersionId,
    status: p.status,
    origin: p.origin,
    proposer: {
      kind: p.proposerKind === 'user' ? 'user' : 'service-account',
      id: p.proposerId,
      name: names[p.proposerId] ?? null,
    },
    reason: p.reason,
    changes: p.changes,
    createdAt: p.createdAt,
    // U6: the revision, the approvals so far (BR2.9) and the assessment of that revision (BR4.1).
    revision: p.revision,
    approvalCount: p.approvalCount,
    assessment: p.assessmentRevision === p.revision ? p.assessment : null,
    updatedAt: p.updatedAt,
    decision,
    // U9 (BR6.6, BR5.3): found with medium confidence; raised again after a rejection.
    unsure: p.unsure,
    reRaisedFrom: p.reRaisedFrom,
  };
}

export const historyView = (h: HistoryEntry, names: Names) => ({
  ...h,
  proposer: person(h.proposerId, names),
  decider: person(h.deciderId, names),
});

export function itemView(read: ItemRead) {
  const { item, kg, names } = read;
  const v = item.version;
  // U3 BR4.2: each link says whether the item at its other end is archived.
  const state = new Map(kg.links.map((l) => [l.linkId, l.state]));
  const withState = <L extends { linkId: string }>(l: L) => ({
    ...l,
    state: state.get(l.linkId) ?? 'active',
  });
  return {
    itemId: item.itemId,
    type: item.type,
    status: item.status,
    title: v.title,
    content: v.content,
    why: v.why,
    // U3 BR5.0, BR5.3: current owners, or unowned.
    owners: ownersView(kg.owners, names),
    unowned: kg.unowned,
    // U3 BR8.1: a source the reader may not see says "restricted".
    sources: kg.sources,
    typeFields: kg.typeFields,
    appliesTo: kg.appliesTo,
    reviewPeriodDays: kg.reviewPeriodDays,
    freshness: kg.freshness,
    approvalRule: kg.approvalRule,
    validUntil: kg.validUntil,
    stillRelevantWhile: kg.stillRelevantWhile,
    lastReviewedAt: item.lastReviewedAt,
    version: {
      versionId: v.versionId,
      versionNumber: v.versionNumber,
      approvedBy: person(v.approvedBy, names),
      approvedAt: v.approvedAt,
      selfApproved: v.flags.includes('self-approved'),
    },
    links: { outgoing: item.linksOut.map(withState), incoming: item.linksIn.map(withState) },
    history: read.history.map((h) => historyView(h, names)),
    /** Not yet approved (BR4.1). */
    openProposals: read.openProposals.map((p) => proposalView(p, names)),
    closedProposals: read.closedProposals.map((p) => proposalView(p, names)),
    // U9 BR7.1: placesSeen for all; sightings for Admins and the item's owners only.
    ...read.strength,
  };
}
