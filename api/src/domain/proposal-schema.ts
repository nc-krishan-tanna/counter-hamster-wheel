/**
 * Shape checks for a proposal, before any data is read (BR1.2, BR1.3, BR1.5 types, BR1.6).
 * Every problem is named by field, so the person can fix all of them at once.
 */
import { APPROVAL_RULES, LINK_TYPES, type OwnerRef, type ProposalChanges } from '@ce/db/schema';
import type { FieldError } from './errors.ts';

const TYPE_KEY = /^[a-z][a-z0-9-]{1,39}$/;
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isDate = (v: unknown) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

type Field = keyof ProposalChanges;

/** One schema per proposal kind: which changes it may carry and which it must. */
/** U3: type fields, applies-to, review period and a context's fields (BR1.2, BR8.5, BR7.1, BR6.2, BR6.6). */
const U3_FIELDS: Field[] = [
  'typeFields',
  'appliesTo',
  'reviewPeriodDays',
  'approvalRule',
  'validUntil',
  'stillRelevantWhile',
];

const KIND_SCHEMAS: Record<string, { allowed: Field[]; required: Field[] }> = {
  create: {
    allowed: ['title', 'type', 'content', 'why', 'owners', 'sources', 'addLinks', ...U3_FIELDS],
    // U6 BR1.5: owners may be left out (the item is then unowned); a list that is given is not empty.
    required: ['title', 'type', 'content'],
  },
  change: {
    // `status: 'archived'` archives the item (U3 BR4.1).
    allowed: [
      'title',
      'content',
      'why',
      'owners',
      'sources',
      'addLinks',
      'removeLinks',
      'status',
      ...U3_FIELDS,
    ],
    required: [],
  },
  'add-link': { allowed: ['addLinks'], required: ['addLinks'] },
  'remove-link': { allowed: ['removeLinks'], required: ['removeLinks'] },
};

interface ShapeInput {
  kind: string;
  itemId?: string;
  baseVersionId?: string;
  reason: string;
  changes: ProposalChanges;
}

export function validateShape(input: ShapeInput): {
  errors: FieldError[];
  changes: ProposalChanges;
} {
  const errors: FieldError[] = [];
  const add = (field: string, message: string) => errors.push({ field, message });
  const c = input.changes ?? {};
  const out: ProposalChanges = {};

  if (!text(input.reason)) add('reason', 'Give a reason for the change.');

  const schema = KIND_SCHEMAS[input.kind];
  if (!schema) {
    add('kind', 'Must be one of create, change, add-link, remove-link.');
    return { errors, changes: out };
  }
  for (const key of Object.keys(c) as (keyof ProposalChanges)[]) {
    if (c[key] !== undefined && !schema.allowed.includes(key))
      add(key, `Cannot be set in a ${input.kind} proposal.`);
  }
  for (const field of schema.required) {
    const value = c[field];
    if (Array.isArray(value) ? value.length === 0 : !text(value)) add(field, 'Required.');
  }
  if (input.kind !== 'create') {
    if (!input.itemId) add('itemId', 'Required.');
    if (!isUuid(input.baseVersionId))
      add('baseVersionId', 'Required: the version this proposal is based on.');
    if (schema.allowed.every((f) => c[f] === undefined))
      add('changes', 'Propose at least one change.');
  }
  // A change may leave a field out, but never empty it (BR1.2).
  for (const field of ['title', 'content', 'owners'] as const) {
    if (schema.required.includes(field) || c[field] === undefined) continue;
    const value = c[field];
    if (Array.isArray(value) ? value.length === 0 : !text(value)) add(field, 'Cannot be empty.');
  }

  if (text(c.title).length > 200) add('title', 'At most 200 characters.');
  // U3: organisation types are checked against the organisation's data (BR1.1, BR3.1).
  const type = text(c.type);
  if (type && !TYPE_KEY.test(type)) add('type', 'Not a type key.');
  if (c.typeFields !== undefined && !isPlainObject(c.typeFields))
    add('typeFields', 'Must be an object of field values.');
  if (c.appliesTo !== undefined && c.appliesTo !== null) {
    if (!isPlainObject(c.appliesTo) || !Array.isArray(c.appliesTo.include))
      add('appliesTo', 'Must list who it covers in include.');
    else if (c.appliesTo.except !== undefined && !Array.isArray(c.appliesTo.except))
      add('appliesTo.except', 'Must be a list.');
  }
  if (
    c.reviewPeriodDays !== undefined &&
    !(Number.isInteger(c.reviewPeriodDays) && c.reviewPeriodDays >= 1 && c.reviewPeriodDays <= 3650)
  )
    add('reviewPeriodDays', 'Between 1 and 3650 days.');
  if (c.status !== undefined && c.status !== 'archived') add('status', 'Only archived.');
  if (
    c.approvalRule !== undefined &&
    c.approvalRule !== null &&
    !(APPROVAL_RULES as readonly string[]).includes(c.approvalRule)
  )
    add('approvalRule', `Must be one of: ${APPROVAL_RULES.join(', ')}.`);
  if (c.validUntil !== undefined && c.validUntil !== null && !isDate(c.validUntil))
    add('validUntil', 'A date as YYYY-MM-DD.');
  if (
    c.stillRelevantWhile !== undefined &&
    c.stillRelevantWhile !== null &&
    !(
      typeof c.stillRelevantWhile === 'string' &&
      text(c.stillRelevantWhile).length >= 1 &&
      c.stillRelevantWhile.length <= 2000
    )
  )
    add('stillRelevantWhile', 'Between 1 and 2000 characters.');

  for (const [i, owner] of (c.owners ?? []).entries()) {
    if (!['user', 'group', 'agent'].includes(owner?.kind) || !text(owner?.ref_id)) {
      add(`owners[${i}]`, 'Must name a person, group or agent.');
    }
  }
  for (const [i, source] of (c.sources ?? []).entries()) {
    if (!text(source?.title)) add(`sources[${i}].title`, 'Required.');
    else if (text(source.title).length > 200) add(`sources[${i}].title`, 'At most 200 characters.');
    if (source?.url !== undefined && !isHttpUrl(source.url))
      add(`sources[${i}].url`, 'Must be an http or https address.');
    // U9 BR6.2: the passage a statement came from.
    if (
      source?.excerpt !== undefined &&
      (typeof source.excerpt !== 'string' || source.excerpt.length > 1000)
    )
      add(`sources[${i}].excerpt`, 'At most 1000 characters.');
  }
  for (const list of ['addLinks', 'removeLinks'] as const) {
    for (const [i, link] of (c[list] ?? []).entries()) {
      if (!isUuid(link?.toItemId)) add(`${list}[${i}].toItemId`, 'Must be an item id.');
      if (typeof link?.linkType !== 'string' || !TYPE_KEY.test(link.linkType)) {
        add(`${list}[${i}].linkType`, `A link type, such as ${LINK_TYPES.join(', ')}.`);
      }
    }
  }

  // Keep only what the kind allows, trimmed: this is what is stored and later applied.
  if (c.title !== undefined) out.title = text(c.title);
  if (c.type !== undefined) out.type = type;
  if (c.content !== undefined) out.content = text(c.content);
  if (c.why !== undefined) out.why = c.why === null ? null : text(c.why) || null;
  if (c.owners)
    out.owners = c.owners.map((o): OwnerRef => ({ kind: o.kind, ref_id: text(o.ref_id) }));
  if (c.sources)
    out.sources = c.sources.map((s) => ({
      title: text(s.title),
      ...(s.url ? { url: s.url } : {}),
      ...(s.excerpt ? { excerpt: s.excerpt.trim() } : {}),
    }));
  if (c.addLinks)
    out.addLinks = c.addLinks.map((l) => ({ toItemId: l.toItemId, linkType: l.linkType }));
  if (c.removeLinks)
    out.removeLinks = c.removeLinks.map((l) => ({ toItemId: l.toItemId, linkType: l.linkType }));
  if (c.typeFields !== undefined) out.typeFields = c.typeFields;
  if (c.appliesTo !== undefined) out.appliesTo = c.appliesTo;
  if (c.reviewPeriodDays !== undefined) out.reviewPeriodDays = c.reviewPeriodDays;
  if (c.status !== undefined) out.status = c.status;
  if (c.approvalRule !== undefined) out.approvalRule = c.approvalRule;
  if (c.validUntil !== undefined) out.validUntil = c.validUntil;
  if (c.stillRelevantWhile !== undefined)
    out.stillRelevantWhile = c.stillRelevantWhile === null ? null : text(c.stillRelevantWhile);
  return { errors, changes: out };
}

function isHttpUrl(value: unknown) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
