/**
 * The knowledge graph's checks on a change (NFR5.3): type and type fields (BR1.1, BR1.2), owners
 * (BR5.1), applies-to (BR8.5), links (BR3.1 to BR3.4, BR6.1), context fields (BR6.2, BR6.6),
 * review period (BR7.1) and archiving (BR4.1). Run when a proposal is raised and again when it is
 * applied; every problem is named by field.
 */
import { APPROVAL_RULES, ROLES, type ProposalChanges, type TypeField } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { FieldError } from '../domain/errors.ts';
import { canOwn } from '../identity/index.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { contextChain } from './repo/contexts.ts';
import { findLiveLink, liveContextLink } from './repo/links.ts';
import {
  activeTypeDefinitions,
  itemTypeAt,
  latestItemType,
  latestLinkType,
  type ItemTypeDef,
} from './repo/types.ts';
import type { ItemRecord, VersionRecord } from './repo/versions.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isDate = (v: unknown): v is string =>
  typeof v === 'string' &&
  DATE.test(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

export interface ChangeToCheck {
  kind: string;
  itemId: string;
  changes: ProposalChanges;
  /** The item and its current version, for every kind but create. */
  item?: ItemRecord;
  base?: VersionRecord;
}

/**
 * BR1.2: the type version fields are checked against: the latest for an active type; for a
 * retired type, the version the item was last saved with (BR1.1).
 */
export async function typeVersionFor(
  trx: OrgTransaction,
  typeKey: string,
  base?: VersionRecord,
): Promise<ItemTypeDef | undefined> {
  const latest = await latestItemType(trx, typeKey);
  if (!latest || latest.status === 'active' || !base) return latest;
  return (await itemTypeAt(trx, typeKey, base.typeVersion)) ?? latest;
}

async function activeUsers(trx: OrgTransaction, ids: string[]) {
  const wanted = ids.filter((id) => id.length > 0);
  if (wanted.length === 0) return new Set<string>();
  const rows = await trx
    .selectFrom('user')
    .select('id')
    .where('id', 'in', wanted)
    .where('status', '=', 'active')
    .where('organisation_id', '=', currentOrganisation())
    .execute();
  return new Set(rows.map((r) => r.id));
}

async function existingIds(
  trx: OrgTransaction,
  table: 'groups' | 'items' | 'service_accounts',
  ids: string[],
) {
  const wanted = ids.filter((id) => UUID.test(id));
  if (wanted.length === 0) return new Map<string, string>();
  if (table === 'items') {
    const rows = await trx
      .selectFrom('items')
      .select(['item_id', 'type', 'status'])
      .where('item_id', 'in', wanted)
      .execute();
    return new Map(rows.map((r) => [r.item_id, `${r.type}|${r.status}`]));
  }
  if (table === 'groups') {
    const rows = await trx
      .selectFrom('groups')
      .select('group_id')
      .where('group_id', 'in', wanted)
      .execute();
    return new Map(rows.map((r) => [r.group_id, 'group']));
  }
  const rows = await trx
    .selectFrom('service_accounts')
    .select('service_account_id')
    .where('service_account_id', 'in', wanted)
    .where('status', '=', 'active')
    .execute();
  return new Map(rows.map((r) => [r.service_account_id, 'agent']));
}

/** BR1.2: required fields present, values of their kind, no unknown fields. */
async function checkTypeFields(
  trx: OrgTransaction,
  type: ItemTypeDef,
  values: Record<string, unknown>,
): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  const defs = new Map<string, TypeField>(type.fields.map((d) => [d.key, d]));
  for (const key of Object.keys(values))
    if (!defs.has(key))
      errors.push({ field: `typeFields.${key}`, message: 'Not a field of this type.' });
  const people = await activeUsers(
    trx,
    type.fields.filter((d) => d.kind === 'person').map((d) => String(values[d.key] ?? '')),
  );
  const items = await existingIds(
    trx,
    'items',
    type.fields.filter((d) => d.kind === 'item').map((d) => String(values[d.key] ?? '')),
  );
  for (const d of type.fields) {
    const v = values[d.key];
    const field = `typeFields.${d.key}`;
    if (v === undefined || v === null || v === '') {
      if (d.required) errors.push({ field, message: `${d.label} is required.` });
      continue;
    }
    const ok =
      d.kind === 'text' || d.kind === 'long-text'
        ? typeof v === 'string'
        : d.kind === 'number'
          ? typeof v === 'number' && Number.isFinite(v)
          : d.kind === 'date'
            ? isDate(v)
            : d.kind === 'choice'
              ? typeof v === 'string' && (d.choices ?? []).includes(v)
              : d.kind === 'person'
                ? typeof v === 'string' && people.has(v)
                : typeof v === 'string' && items.has(v);
    if (!ok) errors.push({ field, message: `Not a valid ${d.kind} for ${d.label}.` });
  }
  return errors;
}

/** BR5.1: known entries, no deactivated person, at least one active person or group that may own. */
export async function checkOwners(
  trx: OrgTransaction,
  owners: NonNullable<ProposalChanges['owners']>,
): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  const ids = (kind: string) => owners.filter((o) => o.kind === kind).map((o) => o.ref_id);
  const users = await activeUsers(trx, ids('user'));
  const groups = await existingIds(trx, 'groups', ids('group'));
  const agents = await existingIds(trx, 'service_accounts', ids('agent'));
  let canApproveOwner = false;
  for (const [i, o] of owners.entries()) {
    const known =
      (o.kind === 'user' && users.has(o.ref_id)) ||
      (o.kind === 'group' && groups.has(o.ref_id)) ||
      (o.kind === 'agent' && agents.has(o.ref_id));
    if (!known) {
      errors.push({ field: `owners[${i}]`, message: `Unknown or deactivated ${o.kind}.` });
      continue;
    }
    if (o.kind === 'agent' || !(await canOwn(trx, o)).allow) continue;
    if (o.kind === 'user') canApproveOwner = true;
    else {
      const member = await trx
        .selectFrom('group_members as m')
        .innerJoin('user as u', 'u.id', 'm.user_id')
        .select('u.id')
        .where('m.group_id', '=', o.ref_id)
        .where('u.status', '=', 'active')
        .executeTakeFirst();
      if (member) canApproveOwner = true;
    }
  }
  if (errors.length === 0 && !canApproveOwner)
    errors.push({
      field: 'owners',
      message: 'At least one owner must be an active person or group allowed to own.',
    });
  return errors;
}

/** BR8.5: people, groups or roles of this organisation; exceptions only people or groups. */
async function checkAppliesTo(
  trx: OrgTransaction,
  appliesTo: NonNullable<ProposalChanges['appliesTo']>,
): Promise<FieldError[]> {
  const errors: FieldError[] = [];
  const include = Array.isArray(appliesTo.include) ? appliesTo.include : [];
  const except = Array.isArray(appliesTo.except) ? appliesTo.except : [];
  const all = [...include, ...except];
  const users = await activeUsers(
    trx,
    all.filter((e) => e?.kind === 'user').map((e) => String(e.ref)),
  );
  const groups = await existingIds(
    trx,
    'groups',
    all.filter((e) => e?.kind === 'group').map((e) => String(e.ref)),
  );
  const valid = (e: { kind: string; ref: string }, roles: boolean) =>
    (e?.kind === 'user' && users.has(e.ref)) ||
    (e?.kind === 'group' && groups.has(e.ref)) ||
    (roles && e?.kind === 'role' && (ROLES as readonly string[]).includes(e.ref));
  for (const [i, e] of include.entries())
    if (!valid(e, true))
      errors.push({
        field: `appliesTo.include[${i}]`,
        message: 'Not a person, group or role here.',
      });
  for (const [i, e] of except.entries())
    if (!valid(e, false))
      errors.push({ field: `appliesTo.except[${i}]`, message: 'Not a person or group here.' });
  return errors;
}

/** Every data check of one change; an empty list means it may be applied. */
export async function checkChange(
  trx: OrgTransaction,
  input: ChangeToCheck,
): Promise<FieldError[]> {
  const { kind, itemId, changes: c, item, base } = input;
  const errors: FieldError[] = [];
  const add = (field: string, message: string) => errors.push({ field, message });
  const isCreate = kind === 'create';

  if (item?.status === 'archived') add('itemId', 'An archived item cannot be changed.');
  if (c.status !== undefined && (c.status !== 'archived' || kind !== 'change'))
    add('status', 'Only a change proposal can archive an item.');

  // BR1.1, BR1.2
  const typeKey = isCreate ? (c.type ?? '') : (item?.type ?? '');
  const type = await typeVersionFor(trx, typeKey, base);
  if (isCreate && (!type || type.status !== 'active')) {
    const { itemTypes } = await activeTypeDefinitions(trx);
    add('type', `Must be one of: ${itemTypes.map((t) => t.typeKey).join(', ')}.`);
  }
  if (
    type &&
    (isCreate || kind === 'change') &&
    (isCreate || type.status === 'active' || c.typeFields)
  ) {
    errors.push(...(await checkTypeFields(trx, type, { ...base?.typeFields, ...c.typeFields })));
  }

  if (c.owners) errors.push(...(await checkOwners(trx, c.owners)));
  if (c.appliesTo) errors.push(...(await checkAppliesTo(trx, c.appliesTo)));
  if (
    c.reviewPeriodDays !== undefined &&
    !(Number.isInteger(c.reviewPeriodDays) && c.reviewPeriodDays >= 1 && c.reviewPeriodDays <= 3650)
  )
    add('reviewPeriodDays', 'Between 1 and 3650 days.');

  // BR6.2, BR6.6: context fields, on context items only.
  const isContext = typeKey === 'context';
  const contextField = (
    field: 'approvalRule' | 'validUntil' | 'stillRelevantWhile',
    ok: boolean,
  ) => {
    const v = c[field];
    if (v === undefined || v === null) return;
    if (!isContext) add(field, 'Only a context can have this.');
    else if (!ok) add(field, 'Not a valid value.');
  };
  contextField('approvalRule', (APPROVAL_RULES as readonly unknown[]).includes(c.approvalRule));
  contextField('validUntil', isDate(c.validUntil));
  contextField(
    'stillRelevantWhile',
    typeof c.stillRelevantWhile === 'string' &&
      c.stillRelevantWhile.trim().length >= 1 &&
      c.stillRelevantWhile.length <= 2000,
  );

  // BR3.1 to BR3.4, BR6.1
  const targets = await existingIds(trx, 'items', [
    ...(c.addLinks ?? []).map((l) => l.toItemId),
    ...(c.removeLinks ?? []).map((l) => l.toItemId),
  ]);
  const removingContext = (c.removeLinks ?? []).some((l) => l.linkType === 'in-context');
  const seen = new Set<string>();
  let contextsAdded = 0;
  for (const [i, link] of (c.addLinks ?? []).entries()) {
    const field = `addLinks[${i}]`;
    const linkType = await latestLinkType(trx, link.linkType);
    if (!linkType || linkType.status !== 'active')
      add(`${field}.linkType`, 'Not an active link type of this organisation.');
    const target = targets.get(link.toItemId);
    const key = `${link.toItemId}|${link.linkType}`;
    if (!target || link.toItemId === itemId || target.endsWith('|archived')) {
      add(`${field}.toItemId`, 'Must be another approved item.');
    } else if (
      seen.has(key) ||
      (!isCreate && (await findLiveLink(trx, itemId, link.toItemId, link.linkType)))
    ) {
      add(field, 'This link already exists.');
    } else if (link.linkType === 'in-context') {
      contextsAdded += 1;
      if (!target.startsWith('context|')) {
        add(`${field}.toItemId`, 'Must be a context.');
      } else if (
        contextsAdded > 1 ||
        (!isCreate && !removingContext && (await liveContextLink(trx, itemId)))
      ) {
        add(field, 'An item is in at most one context.');
      } else if (
        !isCreate &&
        (await contextChain(trx, link.toItemId, { includeStart: true })).some(
          (n) => n.itemId === itemId,
        )
      ) {
        add(`${field}.toItemId`, 'This would put the context inside itself.');
      }
    }
    seen.add(key);
  }
  for (const [i, link] of (c.removeLinks ?? []).entries()) {
    const live =
      targets.has(link.toItemId) && (await findLiveLink(trx, itemId, link.toItemId, link.linkType));
    if (!live) add(`removeLinks[${i}]`, 'There is no such live link to remove.');
  }
  return errors;
}
