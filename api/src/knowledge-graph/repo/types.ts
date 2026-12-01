/**
 * Item and link types (entities ItemType, LinkType; BR1.1 to BR1.3, BR3.1), versioned per
 * organisation; every read runs inside `withOrganisation`, so row-level security limits it.
 */
import type { TypeField } from '@ce/db/schema';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';

export interface ItemTypeDef {
  typeKey: string;
  version: number;
  name: string;
  builtIn: boolean;
  fields: TypeField[];
  status: 'active' | 'retired';
}

export interface LinkTypeDef {
  linkTypeKey: string;
  version: number;
  name: string;
  builtIn: boolean;
  status: 'active' | 'retired';
}

const itemTypeColumns = [
  'type_key as typeKey',
  'version',
  'name',
  'built_in as builtIn',
  'fields',
  'status',
] as const;
const linkTypeColumns = [
  'link_type_key as linkTypeKey',
  'version',
  'name',
  'built_in as builtIn',
  'status',
] as const;

/** BR1.1, BR3.1: the latest version of each type, active ones only, by key. */
export async function activeTypeDefinitions(
  trx: OrgTransaction,
): Promise<{ itemTypes: ItemTypeDef[]; linkTypes: LinkTypeDef[] }> {
  const itemTypes = await trx
    .selectFrom('item_types')
    .distinctOn('type_key')
    .select(itemTypeColumns)
    .orderBy('type_key')
    .orderBy('version', 'desc')
    .execute();
  const linkTypes = await trx
    .selectFrom('link_types')
    .distinctOn('link_type_key')
    .select(linkTypeColumns)
    .orderBy('link_type_key')
    .orderBy('version', 'desc')
    .execute();
  return {
    itemTypes: itemTypes.filter((t) => t.status === 'active'),
    linkTypes: linkTypes.filter((t) => t.status === 'active'),
  };
}

/** The latest version of an item type, active or retired (BR1.1: retired types stay usable). */
export async function latestItemType(
  trx: OrgTransaction,
  typeKey: string,
): Promise<ItemTypeDef | undefined> {
  return trx
    .selectFrom('item_types')
    .select(itemTypeColumns)
    .where('type_key', '=', typeKey)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
}

/** One version of an item type (BR1.2: fields are checked against the version saved with). */
export async function itemTypeAt(
  trx: OrgTransaction,
  typeKey: string,
  version: number,
): Promise<ItemTypeDef | undefined> {
  return trx
    .selectFrom('item_types')
    .select(itemTypeColumns)
    .where('type_key', '=', typeKey)
    .where('version', '=', version)
    .executeTakeFirst();
}

export async function latestLinkType(
  trx: OrgTransaction,
  linkTypeKey: string,
): Promise<LinkTypeDef | undefined> {
  return trx
    .selectFrom('link_types')
    .select(linkTypeColumns)
    .where('link_type_key', '=', linkTypeKey)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
}

interface NewTypeVersion {
  version: number;
  name: string;
  status: 'active' | 'retired';
  proposalId: string;
  approvedBy: string;
  approvedAt: Date;
}

/** BR1.3: each approved change is a new, unchangeable type version. */
export async function insertItemTypeVersion(
  trx: OrgTransaction,
  t: NewTypeVersion & { typeKey: string; fields: TypeField[] },
) {
  await trx
    .insertInto('item_types')
    .values({
      organisation_id: currentOrganisation(),
      type_key: t.typeKey,
      version: t.version,
      name: t.name,
      built_in: false,
      fields: JSON.stringify(t.fields),
      status: t.status,
      proposal_id: t.proposalId,
      approved_by: t.approvedBy,
      approved_at: t.approvedAt,
    })
    .execute();
}

export async function insertLinkTypeVersion(
  trx: OrgTransaction,
  t: NewTypeVersion & { linkTypeKey: string },
) {
  await trx
    .insertInto('link_types')
    .values({
      organisation_id: currentOrganisation(),
      link_type_key: t.linkTypeKey,
      version: t.version,
      name: t.name,
      built_in: false,
      status: t.status,
      proposal_id: t.proposalId,
      approved_by: t.approvedBy,
      approved_at: t.approvedAt,
    })
    .execute();
}
