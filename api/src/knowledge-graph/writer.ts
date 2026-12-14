/**
 * KnowledgeGraphWriter (contract C7): the only way approved knowledge is written. Every operation
 * runs in the caller's transaction (U6's decision transaction; U1's decide path until U6), so a
 * decision and its change commit together or not at all (NFR10.1).
 */
import { randomUUID } from 'node:crypto';
import {
  type ApprovalRule,
  type OwnerRef,
  type ProposalChanges,
  type Source,
  type TypeField,
} from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError, notFound, type FieldError } from '../domain/errors.ts';
import { approverIds } from '../identity/index.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { count, observe } from './metrics.ts';
import { contextChain, takeContextLock } from './repo/contexts.ts';
import { findLiveLink, insertLink, removeLink } from './repo/links.ts';
import { activeUserIds, currentOwners, expandToPeople } from './repo/owners.ts';
import { writeSearchRow } from './repo/search.ts';
import {
  insertItemTypeVersion,
  insertLinkTypeVersion,
  latestItemType,
  latestLinkType,
} from './repo/types.ts';
import {
  currentVersionIds,
  defaultReviewPeriodDays,
  getVersion,
  insertItem,
  insertVersion,
  lockItem,
  nextVersionNumber,
  setCurrent,
  setReviewed,
} from './repo/versions.ts';
import { checkChange, typeVersionFor } from './validate.ts';

const KEY = /^[a-z][a-z0-9-]{1,39}$/;
const FIELD_KINDS = ['text', 'long-text', 'number', 'date', 'choice', 'person', 'item'];

/** W6 (BR1.3): an Admin-approved organisation type change. */
export type TypeChange =
  | { kind: 'item-type'; key: string; name: string; fields: TypeField[]; retire?: boolean }
  | { kind: 'link-type'; key: string; name: string; retire?: boolean };

/** U6 BR2.3: one approval of the revision being applied, for the version's flags. */
export interface ApplyApproval {
  approverId: string;
  isSelfApproval?: boolean;
  isOverride?: boolean;
}

export interface ApplyInput {
  proposalId: string;
  /** The deciding person. */
  approvedBy: string;
  /**
   * U6 BR2.3 (additive): every approval that led to this one, oldest first. The last is the final
   * approver and must be `approvedBy`; the version's flags follow from the list. The rows
   * themselves are U6's `approvals`.
   */
  approvals?: ApplyApproval[];
  /**
   * U6 BR3.2 (additive): the approver confirmed the proposal replaces this version. When it is the
   * item's current version, the proposal applies on top of it although it was written against an
   * older one.
   */
  confirmedReplaces?: string;
  /** Their effective role: type changes need Admin (BR1.3). */
  approverRole?: string;
  flags?: ('self-approved' | 'admin-override')[];
  typeChange?: TypeChange;
}

export interface ApplyResult {
  itemId?: string;
  versionId?: string;
  typeVersion?: number;
}

const invalid = (errors: FieldError[]) => new ProblemError('validation-failed', errors);
const touchesContext = (c: ProposalChanges) =>
  [...(c.addLinks ?? []), ...(c.removeLinks ?? [])].some((l) => l.linkType === 'in-context');

/**
 * W1: applies an approved proposal (BR2.1). Locks the item row, refuses when its current version
 * is no longer the proposal's base, checks the change again, then writes the next version, moves
 * the item to it, adds and closes links, and rewrites the search row.
 */
async function applyApprovedChange(trx: OrgTransaction, input: ApplyInput): Promise<ApplyResult> {
  if (input.typeChange) return applyTypeChange(trx, input, input.typeChange);
  const started = performance.now();
  const proposal = await trx
    .selectFrom('proposals')
    .select([
      'kind',
      'item_id as itemId',
      'base_version_id as baseVersionId',
      'changes',
      'reason',
      'origin',
      'proposer_id as proposerId',
      'created_at as createdAt',
    ])
    .where('proposal_id', '=', input.proposalId)
    .executeTakeFirst();
  if (!proposal) throw notFound();
  const c = proposal.changes;
  const isCreate = proposal.kind === 'create';

  // The item lock first (U1's decide path already holds it), then the context lock (BR3.4).
  const item = isCreate ? undefined : await lockItem(trx, proposal.itemId);
  if (!isCreate && !item) throw notFound();
  if (touchesContext(c)) await takeContextLock(trx);
  if (
    item &&
    item.currentVersionId !== proposal.baseVersionId &&
    item.currentVersionId !== input.confirmedReplaces
  ) {
    count('kgOutOfDate');
    throw new ProblemError('proposal-out-of-date');
  }
  const approvals = input.approvals ?? [];
  if (approvals.length > 0 && approvals[approvals.length - 1]?.approverId !== input.approvedBy)
    throw new Error('the last approval must be the final approver');
  const flags = [
    ...new Set([
      ...(input.flags ?? []),
      ...(approvals.some((a) => a.isSelfApproval) ? (['self-approved'] as const) : []),
      ...(approvals.some((a) => a.isOverride) ? (['admin-override'] as const) : []),
    ]),
  ];
  const base = item ? await getVersion(trx, item.currentVersionId) : undefined;
  const now = new Date();

  // BR5.0: start from the current owners; a person deactivated meanwhile is dropped.
  const proposed =
    c.owners ?? (item ? ((await currentOwners(trx, [item.itemId])).get(item.itemId) ?? []) : []);
  const active = await activeUserIds(
    trx,
    proposed.filter((o) => o.kind === 'user').map((o) => o.ref_id),
  );
  const owners = proposed.filter((o) => o.kind !== 'user' || active.has(o.ref_id));
  const errors = await checkChange(trx, {
    kind: proposal.kind,
    itemId: proposal.itemId,
    changes: c.owners ? { ...c, owners } : c,
    item,
    base,
  });
  // BR1.5 (U6): a create may name nobody; the item is then unowned.
  if (!isCreate && owners.length === 0 && !errors.some((e) => e.field.startsWith('owners')))
    errors.push({ field: 'owners', message: 'This item has no owners left; name new owners.' });
  if (errors.length > 0) throw invalid(errors);

  const typeKey = isCreate ? (c.type ?? '') : (item?.type ?? '');
  const type = await typeVersionFor(trx, typeKey, base);
  const typeFieldsTouched = isCreate || c.typeFields !== undefined || type?.status === 'active';

  // BR1.6 (U1), BR3.3: manual sources carry over unless changed; one new system source.
  const sources: Source[] = [
    ...(c.sources
      ? c.sources.map((s): Source => ({
          kind: 'manual',
          title: s.title,
          ...(s.url ? { url: s.url } : {}),
        }))
      : (base?.sources ?? []).filter((s) => s.kind === 'manual')),
    {
      kind: 'system',
      title:
        proposal.origin === 'ai-agent' ? 'Proposed by an AI agent' : 'Proposed on the web page',
      author: proposal.proposerId,
      channel: proposal.origin === 'ai-agent' ? 'mcp' : 'web',
      recordedAt: proposal.createdAt.toISOString(),
    },
  ];
  // A field the change leaves out keeps its base value; `null` clears it.
  const keep = <T>(value: T | null | undefined, fallback: T | null | undefined): T | null =>
    value !== undefined ? value : (fallback ?? null);
  const status = c.status === 'archived' ? 'archived' : 'active';
  const versionId = randomUUID();
  const title = c.title ?? base?.title;
  const content = c.content ?? base?.content;
  if (!title || !content)
    throw invalid([{ field: title ? 'content' : 'title', message: 'Required.' }]);

  if (isCreate)
    await insertItem(trx, {
      itemId: proposal.itemId,
      type: typeKey,
      versionId,
      reviewedAt: now,
      reviewedBy: input.approvedBy,
    });
  await insertVersion(trx, {
    versionId,
    itemId: proposal.itemId,
    versionNumber: isCreate ? 1 : await nextVersionNumber(trx, proposal.itemId),
    typeVersion: typeFieldsTouched && type ? type.version : (base?.typeVersion ?? 1),
    title,
    content,
    why: c.why !== undefined ? c.why : (base?.why ?? null),
    typeFields: { ...base?.typeFields, ...c.typeFields },
    owners,
    appliesTo: keep(c.appliesTo, base?.appliesTo),
    reviewPeriodDays:
      c.reviewPeriodDays ?? base?.reviewPeriodDays ?? (await defaultReviewPeriodDays(trx)),
    status,
    approvalRule: keep(c.approvalRule, base?.approvalRule),
    validUntil: keep(c.validUntil, base?.validUntil),
    stillRelevantWhile: keep(c.stillRelevantWhile, base?.stillRelevantWhile),
    sources,
    proposalId: input.proposalId,
    proposedBy: proposal.proposerId,
    reason: proposal.reason,
    approvedBy: input.approvedBy,
    approvedAt: now,
    flags,
  });
  for (const link of c.removeLinks ?? []) {
    const live = await findLiveLink(trx, proposal.itemId, link.toItemId, link.linkType);
    if (live) await removeLink(trx, live.linkId, versionId, now);
  }
  for (const link of c.addLinks ?? [])
    await insertLink(trx, {
      fromItemId: proposal.itemId,
      toItemId: link.toItemId,
      linkType: link.linkType,
      versionId,
      at: now,
    });
  if (!isCreate)
    await setCurrent(trx, proposal.itemId, {
      versionId,
      status,
      reviewedAt: now,
      reviewedBy: input.approvedBy,
    });
  await writeSearchRow(trx, proposal.itemId);
  if (status === 'archived') count('kgArchived');
  observe('kgApply', started);
  return { itemId: proposal.itemId, versionId };
}

/** W6 (BR1.3): only an Admin approves; built-in types cannot change; retired, never deleted. */
async function applyTypeChange(
  trx: OrgTransaction,
  input: ApplyInput,
  t: TypeChange,
): Promise<ApplyResult> {
  if (input.approverRole !== 'Admin') throw new ProblemError('forbidden');
  const latest =
    t.kind === 'item-type' ? await latestItemType(trx, t.key) : await latestLinkType(trx, t.key);
  const errors: FieldError[] = [];
  if (!KEY.test(t.key))
    errors.push({ field: 'key', message: 'Lower-case letters, digits and dashes.' });
  if (latest?.builtIn) errors.push({ field: 'key', message: 'Built-in types cannot be changed.' });
  if (!latest && t.retire)
    errors.push({ field: 'key', message: 'There is no such type to retire.' });
  if (!(t.name.trim().length >= 1 && t.name.length <= 80))
    errors.push({ field: 'name', message: 'Between 1 and 80 characters.' });
  if (t.kind === 'item-type') {
    const keys = new Set<string>();
    for (const [i, d] of t.fields.entries()) {
      const ok =
        KEY.test(d.key) &&
        !keys.has(d.key) &&
        typeof d.label === 'string' &&
        d.label.trim().length >= 1 &&
        FIELD_KINDS.includes(d.kind) &&
        typeof d.required === 'boolean' &&
        (d.kind !== 'choice' || (Array.isArray(d.choices) && d.choices.length > 0));
      if (!ok) errors.push({ field: `fields[${i}]`, message: 'Not a valid field definition.' });
      keys.add(d.key);
    }
  }
  if (errors.length > 0) throw invalid(errors);
  const common = {
    version: (latest?.version ?? 0) + 1,
    name: t.name.trim(),
    status: t.retire ? ('retired' as const) : ('active' as const),
    proposalId: input.proposalId,
    approvedBy: input.approvedBy,
    approvedAt: new Date(),
  };
  if (t.kind === 'item-type')
    await insertItemTypeVersion(trx, { ...common, typeKey: t.key, fields: t.fields });
  else await insertLinkTypeVersion(trx, { ...common, linkTypeKey: t.key });
  return { typeVersion: common.version };
}

/** C7 `owners` (BR5.0, BR5.3): each item's current owners, and whether it is unowned. */
async function owners(trx: OrgTransaction, itemIds: string[]) {
  const result = new Map<string, { owners: OwnerRef[]; unowned: boolean }>();
  for (const [itemId, list] of await currentOwners(trx, itemIds))
    result.set(itemId, { owners: list, unowned: (await expandToPeople(trx, list)).length === 0 });
  return result;
}

export type ApproverTarget = { itemId: string } | { owners: OwnerRef[]; contextId?: string | null };

export interface Approvers {
  approvers: string[];
  rule: ApprovalRule;
  governingContextId: string | null;
  unowned: boolean;
}

/**
 * W5 (BR6.3 to BR6.5): who may approve. The highest unarchived context with a rule governs; with
 * none, the item's owners or its nearest unarchived context's owners. Groups are expanded and
 * agents left out; nobody left means unowned, and U2's approvers decide.
 */
async function approversFor(trx: OrgTransaction, target: ApproverTarget): Promise<Approvers> {
  const parties = await approvalPartiesFor(trx, target);
  const people = [
    ...new Set([...parties.itemParties, ...parties.contextParties].flatMap((p) => p.people)),
  ];
  return {
    approvers: (parties.unowned ? await approverIds(trx) : people).sort(),
    rule: parties.rule,
    governingContextId: parties.governingContextId,
    unowned: parties.unowned,
  };
}

/** U6 (additive, security design): one owner entry and the active people behind it. */
export interface ApprovalParty {
  ownerKind: 'user' | 'group';
  ownerRef: string;
  people: string[];
}

export interface ApprovalParties {
  rule: ApprovalRule;
  governingContextId: string | null;
  /** The context whose owners were used: the governing one, or the nearest live context. */
  contextItemId: string | null;
  itemParties: ApprovalParty[];
  contextParties: ApprovalParty[];
  unowned: boolean;
}

/**
 * U6's parties: the same code path as `approversFor` (which is built on it), but keeping which
 * owner entry each person came from. Entries with nobody active (an emptied group, a deactivated
 * person, an agent) are dropped, never turned into a party nobody can satisfy.
 */
async function approvalPartiesFor(
  trx: OrgTransaction,
  target: ApproverTarget,
): Promise<ApprovalParties> {
  const chain =
    'itemId' in target
      ? await contextChain(trx, target.itemId)
      : target.contextId
        ? await contextChain(trx, target.contextId, { includeStart: true })
        : [];
  const itemOwners =
    'itemId' in target
      ? ((await currentOwners(trx, [target.itemId])).get(target.itemId) ?? [])
      : target.owners;
  const live = chain.filter((n) => n.status === 'active');
  const governing = [...live].reverse().find((n) => n.approvalRule);
  const contextItemId = governing?.itemId ?? live[0]?.itemId ?? null;
  const rule: ApprovalRule =
    governing?.approvalRule ?? (live[0] ? 'item-or-context-owners' : 'item-owners-only');
  const ctxOwners = contextItemId
    ? ((await currentOwners(trx, [contextItemId])).get(contextItemId) ?? [])
    : [];
  const partiesOf = async (owners: OwnerRef[]) => {
    const parties: ApprovalParty[] = [];
    for (const o of owners) {
      if (o.kind === 'agent') continue;
      const people = await expandToPeople(trx, [o]);
      if (people.length > 0)
        parties.push({ ownerKind: o.kind, ownerRef: o.ref_id, people: people.sort() });
    }
    return parties;
  };
  const itemParties = rule === 'context-owners-only' ? [] : await partiesOf(itemOwners);
  const contextParties = rule === 'item-owners-only' ? [] : await partiesOf(ctxOwners);
  return {
    rule,
    governingContextId: governing?.itemId ?? null,
    contextItemId,
    itemParties,
    contextParties,
    unowned: itemParties.length + contextParties.length === 0,
  };
}

/** W4b (BR2.5): a "still correct" confirmation; no new version (U7 checks who may confirm). */
async function recordConfirmation(trx: OrgTransaction, input: { itemId: string; userId: string }) {
  const item = await lockItem(trx, input.itemId);
  if (!item) throw notFound();
  if (item.status === 'archived')
    throw invalid([{ field: 'itemId', message: 'An archived item cannot be confirmed.' }]);
  const confirmedAt = new Date();
  const row = await trx
    .insertInto('review_confirmations')
    .values({
      organisation_id: currentOrganisation(),
      item_id: input.itemId,
      version_id: item.currentVersionId,
      confirmed_by: input.userId,
      confirmed_at: confirmedAt,
    })
    .returning('confirmation_id as confirmationId')
    .executeTakeFirstOrThrow();
  await setReviewed(trx, input.itemId, confirmedAt, input.userId);
  return {
    confirmationId: row.confirmationId,
    itemId: input.itemId,
    versionId: item.currentVersionId,
    confirmedBy: input.userId,
    confirmedAt,
  };
}

export const KnowledgeGraphWriter = {
  applyApprovedChange,
  currentVersions: currentVersionIds,
  owners,
  approversFor,
  approvalPartiesFor,
  recordConfirmation,
};

/** A read: exported by name so U6's parties need not import the writer object (C7, NFR5.2). */
export { approvalPartiesFor };
