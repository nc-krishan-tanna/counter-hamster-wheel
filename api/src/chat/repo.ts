/**
 * Chat links, direct-message references and delivery records (entities.md; BR4 to BR6). Every
 * statement runs in the caller's `withOrganisation` transaction under row-level security. Keys
 * are sealed with the keyring bound to `{ organisationId, credentialId: linkId }` (SD4) and are
 * never selected by a list or a lookup meant for the Admin.
 */
import {
  openKey,
  sealedFromJson,
  sealedToJson,
  sealKey,
  type Keyring,
  type SealedJson,
} from '@ce/db/ai-key-seal';
import type { NotificationKind } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';

export type Platform = 'slack' | 'teams';
export interface SlackCredentials {
  botToken: string;
  signingSecret: string;
}
export interface TeamsCredentials {
  appId: string;
  appPassword: string;
}
export type Credentials = SlackCredentials | TeamsCredentials;

/** The names of the keys a platform's link holds: the only thing an Admin response says. */
export const CREDENTIAL_FIELDS: Record<Platform, string[]> = {
  slack: ['botToken', 'signingSecret'],
  teams: ['appId', 'appPassword'],
};

export function sealCredentials(
  ring: Keyring,
  organisationId: string,
  linkId: string,
  credentials: Credentials,
): SealedJson {
  return sealedToJson(
    sealKey(ring, JSON.stringify(credentials), { organisationId, credentialId: linkId }),
  );
}

/** Throws when the keys do not open for this organisation and link (never says why). */
export function openCredentials(
  ring: Keyring,
  organisationId: string,
  linkId: string,
  sealed: SealedJson,
): Credentials {
  const opened = openKey(ring, sealedFromJson(sealed), { organisationId, credentialId: linkId });
  if (!opened.ok) throw new Error('chat keys did not open');
  return JSON.parse(opened.key) as Credentials;
}

export interface LinkRow {
  chatWorkspaceLinkId: string;
  platform: Platform;
  externalWorkspaceId: string;
  displayName: string | null;
  status: 'active' | 'failing';
  linkedAt: Date;
  credentialFieldsSet: string[];
}

const linkColumns = [
  'chat_workspace_link_id as chatWorkspaceLinkId',
  'platform',
  'external_workspace_id as externalWorkspaceId',
  'display_name as displayName',
  'status',
  'linked_at as linkedAt',
] as const;

const withFields = <T extends { platform: Platform }>(row: T, hasKeys: boolean) => ({
  ...row,
  credentialFieldsSet: hasKeys ? CREDENTIAL_FIELDS[row.platform] : [],
});

export async function createLink(
  trx: OrgTransaction,
  l: {
    id: string;
    platform: Platform;
    externalWorkspaceId: string;
    displayName: string | null;
    linkedBy: string;
    sealed: SealedJson;
  },
): Promise<LinkRow> {
  const row = await trx
    .insertInto('chat_workspace_links')
    .values({
      chat_workspace_link_id: l.id,
      organisation_id: currentOrganisation(),
      platform: l.platform,
      external_workspace_id: l.externalWorkspaceId,
      display_name: l.displayName,
      linked_by: l.linkedBy,
      sealed_credentials: JSON.stringify(l.sealed),
    })
    .returning(linkColumns)
    .executeTakeFirstOrThrow();
  return withFields(row, true);
}

export async function listLinks(trx: OrgTransaction): Promise<LinkRow[]> {
  const rows = await trx
    .selectFrom('chat_workspace_links')
    .select([...linkColumns, 'sealed_credentials'])
    .orderBy('linked_at')
    .execute();
  return rows.map(({ sealed_credentials, ...r }) => withFields(r, sealed_credentials !== null));
}

export async function findLinkByWorkspace(
  trx: OrgTransaction,
  platform: Platform,
  externalWorkspaceId: string,
) {
  return trx
    .selectFrom('chat_workspace_links')
    .select(linkColumns)
    .where('platform', '=', platform)
    .where('external_workspace_id', '=', externalWorkspaceId)
    .executeTakeFirst();
}

export async function getLink(trx: OrgTransaction, linkId: string) {
  return trx
    .selectFrom('chat_workspace_links')
    .select(linkColumns)
    .where('chat_workspace_link_id', '=', linkId)
    .executeTakeFirst();
}

/** BR5.4: new keys for the same link (and a new display name when given); status back to active. */
export async function replaceKeys(
  trx: OrgTransaction,
  linkId: string,
  sealed: SealedJson,
  displayName?: string | null,
) {
  const row = await trx
    .updateTable('chat_workspace_links')
    .set({
      sealed_credentials: JSON.stringify(sealed),
      status: 'active',
      ...(displayName !== undefined ? { display_name: displayName } : {}),
    })
    .where('chat_workspace_link_id', '=', linkId)
    .returning('chat_workspace_link_id')
    .executeTakeFirst();
  return row !== undefined;
}

/** BR5.4: the link, its keys and its chat identity links go together. False when not found. */
export async function removeLink(trx: OrgTransaction, linkId: string) {
  const exists = await getLink(trx, linkId);
  if (!exists) return false;
  await trx
    .deleteFrom('chat_identity_links')
    .where('chat_workspace_link_id', '=', linkId)
    .execute();
  await trx
    .deleteFrom('chat_workspace_links')
    .where('chat_workspace_link_id', '=', linkId)
    .execute();
  return true;
}

/** BR5.3: true only when the status actually changed. */
export async function setLinkStatus(
  trx: OrgTransaction,
  linkId: string,
  status: 'active' | 'failing',
) {
  const row = await trx
    .updateTable('chat_workspace_links')
    .set({ status })
    .where('chat_workspace_link_id', '=', linkId)
    .where('status', '<>', status)
    .returning('chat_workspace_link_id')
    .executeTakeFirst();
  return row !== undefined;
}

export type DmReference = Record<string, string>;

const identityOf = (trx: OrgTransaction, platform: Platform, ws: string, userId: string) =>
  trx
    .selectFrom('chat_identity_links as c')
    .innerJoin('chat_workspace_links as w', 'w.chat_workspace_link_id', 'c.chat_workspace_link_id')
    .where('w.platform', '=', platform)
    .where('w.external_workspace_id', '=', ws)
    .where('c.external_user_id', '=', userId);

/** BR1.5, BR5.7: written only from a verified event. False when the person has no link yet. */
export async function setDmReference(
  trx: OrgTransaction,
  platform: Platform,
  externalWorkspaceId: string,
  externalUserId: string,
  ref: DmReference,
) {
  const link = await identityOf(trx, platform, externalWorkspaceId, externalUserId)
    .select('c.chat_identity_link_id as id')
    .executeTakeFirst();
  if (!link) return false;
  await trx
    .updateTable('chat_identity_links')
    .set({ dm_reference: JSON.stringify(ref) })
    .where('chat_identity_link_id', '=', link.id)
    .execute();
  return true;
}

export async function getDmReference(
  trx: OrgTransaction,
  platform: Platform,
  externalWorkspaceId: string,
  externalUserId: string,
): Promise<DmReference | null> {
  const row = await identityOf(trx, platform, externalWorkspaceId, externalUserId)
    .select('c.dm_reference as ref')
    .executeTakeFirst();
  return row?.ref ?? null;
}

export interface DeliveryRow {
  notificationId: string;
  recipientId: string;
  kind: NotificationKind;
  subjectType: string;
  subjectId: string;
  delivered: boolean;
  platform: Platform;
  externalWorkspaceId: string;
  externalUserId: string;
  dmReference: DmReference;
  chatWorkspaceLinkId: string;
  sealed: SealedJson;
}

/**
 * BR6.3, BR6.5: the notification with its recipient's chat identity and direct-message reference.
 * Undefined when the person is not active, has no reference, or the notification is not in this
 * organisation (row-level security).
 */
export async function notificationForDelivery(
  trx: OrgTransaction,
  notificationId: string,
): Promise<DeliveryRow | undefined> {
  const row = await trx
    .selectFrom('notifications as n')
    .innerJoin('user as u', (j) =>
      j.onRef('u.id', '=', 'n.recipient_id').onRef('u.organisation_id', '=', 'n.organisation_id'),
    )
    .innerJoin('chat_identity_links as c', 'c.email', 'u.email')
    .innerJoin('chat_workspace_links as w', 'w.chat_workspace_link_id', 'c.chat_workspace_link_id')
    .select([
      'n.notification_id as notificationId',
      'n.recipient_id as recipientId',
      'n.kind',
      'n.subject_type as subjectType',
      'n.subject_id as subjectId',
      'n.chat_delivered_at as deliveredAt',
      'w.platform',
      'w.external_workspace_id as externalWorkspaceId',
      'w.chat_workspace_link_id as chatWorkspaceLinkId',
      'w.sealed_credentials as sealed',
      'c.external_user_id as externalUserId',
      'c.dm_reference as dmReference',
    ])
    .where('n.notification_id', '=', notificationId)
    .where('u.status', '=', 'active')
    .where('c.dm_reference', 'is not', null)
    .where('w.sealed_credentials', 'is not', null)
    .orderBy('c.refreshed_at', 'desc')
    .executeTakeFirst();
  if (!row?.dmReference || !row.sealed) return undefined;
  const { deliveredAt, dmReference, sealed, ...rest } = row;
  return { ...rest, dmReference, sealed, delivered: deliveredAt !== null };
}

/** BR6.3, RD3: sets `chat_delivered_at` only when it is null; false when already set or not found. */
export async function markChatDelivered(trx: OrgTransaction, notificationId: string) {
  const row = await trx
    .updateTable('notifications')
    .set({ chat_delivered_at: new Date() })
    .where('notification_id', '=', notificationId)
    .where('chat_delivered_at', 'is', null)
    .returning('notification_id')
    .executeTakeFirst();
  return row !== undefined;
}
