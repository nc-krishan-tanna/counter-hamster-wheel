/**
 * Who each chosen scope is read as (BR2.6, NFR5.18): a folder as its owner, a shared drive as its
 * first organiser in the Workspace (else its first member). Every person is confirmed in the
 * Workspace with the Directory, as the Admin email, before the call may act as them; someone
 * outside it (Directory 404) is skipped and never gets a token.
 */
import type { ScopeSelection } from '../contract.ts';
import { getJson, path } from './client.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { directoryUserSchema, driveFileSchema, permissionListSchema } from './schemas.ts';
import { allow, tokenFor, type Session } from './token.ts';

/** BR3.4: at most 40 feeds per connection. */
export const MAX_FEEDS = 40;
/** The DriveFileView fields, asked for on every file read. */
export const FILE_FIELDS =
  'id,name,mimeType,parents,driveId,webViewLink,lastModifyingUser(displayName),owners(emailAddress),modifiedTime,trashed,size';

/** One Google change feed and the person it is read as (entities.md Feed). */
export interface Feed {
  key: string;
  actAs: string;
  folderIds: string[];
  scopeIds: string[];
  driveId?: string;
}

/** The query that points a Drive call at one feed: a shared drive, or the person's own Drive. */
export const feedQuery = (feed: Feed) =>
  feed.driveId
    ? { driveId: feed.driveId, includeItemsFromAllDrives: true, supportsAllDrives: true }
    : { supportsAllDrives: true };

export type DirectoryUser = { primaryEmail: string; fullName?: string; suspended: boolean };

export const adminToken = (s: Session) => tokenFor(s, s.creds.adminEmail);

const known = new WeakMap<Session, Map<string, Promise<DirectoryUser | null>>>();

/** The person in this Workspace, or null when the Directory does not know them (404). */
export function lookUpPerson(s: Session, email: string): Promise<DirectoryUser | null> {
  const people = known.get(s) ?? new Map<string, Promise<DirectoryUser | null>>();
  known.set(s, people);
  const who = email.toLowerCase();
  let found = people.get(who);
  if (!found) {
    found = (async () => {
      try {
        return await getJson(
          s.ctx,
          {
            host: 'admin',
            path: path`/admin/directory/v1/users/${who}`,
            query: { fields: 'primaryEmail,name(fullName),suspended' },
            token: await adminToken(s),
          },
          'directory.users.get',
          directoryUserSchema,
        );
      } catch (error) {
        if (isRefusal(error, 404)) return null;
        throw error;
      }
    })();
    people.set(who, found);
  }
  return found;
}

/** Confirms an active person in the Workspace and lets the call act as them. */
export async function confirm(s: Session, email: string): Promise<boolean> {
  const person = await lookUpPerson(s, email);
  if (!person || person.suspended) return false;
  allow(s, person.primaryEmail);
  return true;
}

/** BR3.5: a chosen scope Google no longer shows (404 or 403). */
export async function reachable<T>(scopeId: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isRefusal(error, 404) || isRefusal(error, 403))
      throw notSupported(MESSAGES.unreachable(scopeId));
    throw error;
  }
}

async function folderOwner(s: Session, scopeId: string, folderId: string) {
  const folder = await reachable(scopeId, async () =>
    getJson(
      s.ctx,
      {
        host: 'drive',
        path: path`/drive/v3/files/${folderId}`,
        query: { fields: FILE_FIELDS, supportsAllDrives: true },
        token: await adminToken(s),
      },
      'drive.files.get',
      driveFileSchema,
    ),
  );
  if (folder.trashed || !folder.owner) throw notSupported(MESSAGES.unreachable(scopeId));
  return folder.owner;
}

/** BR2.6: the first organiser in the Workspace, else the first member in it. */
async function driveReader(s: Session, scopeId: string, driveId: string) {
  const members: { email: string; organiser: boolean }[] = [];
  let pageToken: string | undefined;
  do {
    const answer = await reachable(scopeId, async () =>
      getJson(
        s.ctx,
        {
          host: 'drive',
          path: path`/drive/v3/files/${driveId}/permissions`,
          query: {
            supportsAllDrives: true,
            useDomainAdminAccess: true,
            fields: 'nextPageToken,permissions(type,role,emailAddress)',
            pageSize: 100,
            pageToken,
          },
          token: await adminToken(s),
        },
        'drive.permissions.list',
        permissionListSchema,
      ),
    );
    for (const p of answer.permissions)
      if (p.type === 'user' && p.emailAddress)
        members.push({ email: p.emailAddress.toLowerCase(), organiser: p.role === 'organizer' });
    pageToken = answer.nextPageToken;
  } while (pageToken);
  const ordered = [...members.filter((m) => m.organiser), ...members.filter((m) => !m.organiser)];
  for (const m of ordered) if (await confirm(s, m.email)) return m.email;
  throw notSupported(MESSAGES.unreachable(scopeId));
}

/** The feeds for the chosen folder and shared-drive scopes, in the order they were chosen. */
export async function resolveFeeds(s: Session, scopes: readonly ScopeSelection[]) {
  const feeds = new Map<string, Feed>();
  for (const { scopeId } of scopes) {
    if (scopeId.startsWith('folder:')) {
      const folderId = scopeId.slice('folder:'.length);
      const owner = await folderOwner(s, scopeId, folderId);
      if (!(await confirm(s, owner))) continue;
      const key = `user:${owner}`;
      const feed = feeds.get(key) ?? { key, actAs: owner, folderIds: [], scopeIds: [] };
      feed.folderIds.push(folderId);
      feed.scopeIds.push(scopeId);
      feeds.set(key, feed);
    } else if (scopeId.startsWith('drive:')) {
      const driveId = scopeId.slice('drive:'.length);
      const actAs = await driveReader(s, scopeId, driveId);
      feeds.set(scopeId, { key: scopeId, actAs, folderIds: [], scopeIds: [scopeId], driveId });
    }
    if (feeds.size > MAX_FEEDS) throw notSupported(MESSAGES.tooManyFeeds);
  }
  return [...feeds.values()];
}
