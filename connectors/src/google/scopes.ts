/**
 * Scope options (AC1.1.2, BR2.1, BR2.2, NFR4.12): shared drives (whole) and the folders the Admin
 * email can see whose owner is in the Workspace, then groups and active people as meeting
 * organisers. At most 2,000 options of each kind; listing stops at 25 seconds and returns what it
 * has. Folder paths are built from folders already listed, never one lookup per folder.
 */
import type { ScopeOption } from '../contract.ts';
import { getJson } from './client.ts';
import {
  MIME_FOLDER,
  driveListSchema,
  fileListSchema,
  groupListSchema,
  userListSchema,
} from './schemas.ts';
import { adminToken, FILE_FIELDS, lookUpPerson } from './subjects.ts';
import type { Session } from './token.ts';

export const MAX_OPTIONS = 2_000;
export const SCOPES_TIME_LIMIT_MS = 25_000;
const MAX_LABEL = 200;
const MAX_DEPTH = 50;

const option = (scopeId: string, kind: 'folder' | 'meeting', label: string): ScopeOption => ({
  scopeId,
  kind,
  label: label.slice(0, MAX_LABEL),
});

/** Pages through one list until it ends, the cap is met, or time is up. */
async function pages<T>(
  late: () => boolean,
  cap: number,
  read: (pageToken: string | undefined) => Promise<{ items: T[]; next?: string | undefined }>,
) {
  const out: T[] = [];
  let pageToken: string | undefined;
  do {
    if (late()) break;
    const { items, next } = await read(pageToken);
    out.push(...items);
    pageToken = next;
  } while (pageToken && out.length < cap);
  return out.slice(0, cap);
}

export async function describeScopes(s: Session): Promise<ScopeOption[]> {
  const started = Date.now();
  const late = () => Date.now() - started >= SCOPES_TIME_LIMIT_MS;
  const admin = async () => adminToken(s);

  const drives = await pages(late, MAX_OPTIONS, async (pageToken) => {
    const a = await getJson(
      s.ctx,
      {
        host: 'drive',
        path: '/drive/v3/drives',
        query: { useDomainAdminAccess: true, pageSize: 100, pageToken },
        token: await admin(),
      },
      'drive.drives.list',
      driveListSchema,
    );
    return { items: a.drives, next: a.nextPageToken };
  });

  const folders = await pages(late, Infinity, async (pageToken) => {
    const a = await getJson(
      s.ctx,
      {
        host: 'drive',
        path: '/drive/v3/files',
        query: {
          q: `mimeType = '${MIME_FOLDER}' and trashed = false`,
          corpora: 'user',
          fields: `nextPageToken,files(${FILE_FIELDS})`,
          pageSize: 1000,
          pageToken,
        },
        token: await admin(),
      },
      'drive.files.list',
      fileListSchema,
    );
    return { items: a.files, next: a.nextPageToken };
  });

  // BR2.1: only folders whose owner is a person in this Workspace.
  const inWorkspace = new Map<string, boolean>();
  for (const owner of new Set(folders.map((f) => f.owner ?? ''))) {
    if (late()) break;
    inWorkspace.set(owner, owner !== '' && (await lookUpPerson(s, owner)) !== null);
  }
  const byId = new Map(folders.map((f) => [f.fileId, f]));
  const pathOf = (id: string) => {
    const names: string[] = [];
    for (let f = byId.get(id), depth = 0; f && depth < MAX_DEPTH; depth += 1) {
      names.unshift(f.name);
      f = f.parents?.[0] ? byId.get(f.parents[0]) : undefined;
    }
    return names.join(' / ');
  };
  const folderOptions = [
    ...drives.map((d) => option(`drive:${d.id}`, 'folder', `Shared drive: ${d.name}`)),
    ...folders
      .filter((f) => inWorkspace.get(f.owner ?? ''))
      .map((f) => option(`folder:${f.fileId}`, 'folder', pathOf(f.fileId)))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ].slice(0, MAX_OPTIONS);

  const groups = await pages(late, MAX_OPTIONS, async (pageToken) => {
    const a = await getJson(
      s.ctx,
      {
        host: 'admin',
        path: '/admin/directory/v1/groups',
        query: { customer: 'my_customer', maxResults: 200, pageToken },
        token: await admin(),
      },
      'directory.groups.list',
      groupListSchema,
    );
    return { items: a.groups, next: a.nextPageToken };
  });
  const people = await pages(late, MAX_OPTIONS - groups.length, async (pageToken) => {
    const a = await getJson(
      s.ctx,
      {
        host: 'admin',
        path: '/admin/directory/v1/users',
        query: { customer: 'my_customer', query: 'isSuspended=false', maxResults: 500, pageToken },
        token: await admin(),
      },
      'directory.users.list',
      userListSchema,
    );
    return { items: a.users.filter((u) => !u.suspended), next: a.nextPageToken };
  });
  const meetingOptions = [
    ...groups.map((g) =>
      option(`group:${g.email.toLowerCase()}`, 'meeting', `Group: ${g.name ?? g.email} ${g.email}`),
    ),
    ...people.map((p) =>
      option(
        `person:${p.primaryEmail}`,
        'meeting',
        `${p.fullName ?? p.primaryEmail} ${p.primaryEmail}`,
      ),
    ),
  ].slice(0, MAX_OPTIONS);

  return [...folderOptions, ...meetingOptions];
}
