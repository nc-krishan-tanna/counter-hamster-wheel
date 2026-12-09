/**
 * ScopeOption listing (W2; BR2.1 to BR2.3 as narrowed by Q2 A, NFR4.13). Folder options are sites,
 * their libraries and folders three levels down, then each active person's OneDrive and its top
 * folders; channel options are team channels, then named group chats found through active users;
 * meeting options are groups, then people. Each kind is cut at 2,000; group chats are collected
 * for at most 20 seconds and the whole call stops at 25 seconds, returning what it has.
 */
import type { ScopeOption } from '../contract.ts';
import { graphGet, graphPages, graphUrl, path } from './client.ts';
import { isRefusal } from './errors.ts';
import {
  chatPageSchema,
  childrenPageSchema,
  channelPageSchema,
  drivePageSchema,
  driveSchema,
  groupPageSchema,
  sitePageSchema,
  teamPageSchema,
  userPageSchema,
} from './schemas.ts';
import type { Session } from './token.ts';

export const MAX_OPTIONS_PER_KIND = 2_000;
export const SCOPES_TIME_LIMIT_MS = 25_000;
export const CHATS_TIME_LIMIT_MS = 20_000;
/** BR2.1: folders up to three levels below a library root. */
const FOLDER_DEPTH = 3;
const MAX_LABEL = 200;

const byName = <T extends { displayName?: string | null }>(a: T, b: T) =>
  (a.displayName ?? '') < (b.displayName ?? '') ? -1 : 1;

/** A person's options label: '<name> <email>'. */
const personLabel = (u: { displayName?: string | null; mail?: string | null }) =>
  [u.displayName, u.mail].filter(Boolean).join(' ') || 'Unnamed person';

/** A group chat's name: its topic, or its first three members. */
export const chatLabel = (topic: string | null | undefined, members: readonly string[]) =>
  `Group chat: ${topic || members.slice(0, 3).join(', ')}`;

/** A refusal for one person or resource that is skipped rather than failing the list. */
const skippable = (error: unknown) => isRefusal(error, 403) || isRefusal(error, 404);

export async function describeScopes(s: Session): Promise<ScopeOption[]> {
  const started = Date.now();
  const late = () => Date.now() - started >= SCOPES_TIME_LIMIT_MS;
  const options: Record<'folder' | 'channel' | 'meeting', ScopeOption[]> = {
    folder: [],
    channel: [],
    meeting: [],
  };
  const room = (kind: keyof typeof options) => options[kind].length < MAX_OPTIONS_PER_KIND;
  const add = (kind: keyof typeof options, scopeId: string, label: string) => {
    if (room(kind)) options[kind].push({ scopeId, kind, label: label.slice(0, MAX_LABEL) });
  };
  const done = () => [...options.folder, ...options.channel, ...options.meeting];

  /** Folders under a parent, depth first, sorted by name, up to three levels (BR2.1). */
  async function folders(driveId: string, parentId: string | null, label: string, depth: number) {
    if (depth > FOLDER_DEPTH) return;
    const url = graphUrl(
      parentId
        ? path`/drives/${driveId}/items/${parentId}/children`
        : path`/drives/${driveId}/root/children`,
      { $select: 'id,name,folder', $top: 999 },
    );
    const found: { id: string; name: string }[] = [];
    for await (const page of graphPages(s, url, 'drive.children', childrenPageSchema))
      for (const item of page.value)
        if (item.folder) found.push({ id: item.id, name: item.name ?? item.id });
    found.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const f of found) {
      if (late() || !room('folder')) return;
      const here = `${label} / ${f.name}`;
      add('folder', `folder:${driveId}:${f.id}`, here);
      await folders(driveId, f.id, here, depth + 1);
    }
  }

  // Folder options: sites, their libraries and folders.
  const sites = [];
  for await (const page of graphPages(
    s,
    graphUrl('/sites', { search: '*', $select: 'id,displayName', $top: 999 }),
    'sites.list',
    sitePageSchema,
  ))
    sites.push(...page.value);
  sites.sort(byName);
  for (const site of sites) {
    if (late() || !room('folder')) return done();
    const siteName = site.displayName ?? site.name ?? site.id;
    add('folder', `site:${site.id}`, `Site: ${siteName}`);
    const drives = [];
    for await (const page of graphPages(
      s,
      graphUrl(path`/sites/${site.id}/drives`, { $select: 'id,name,driveType' }),
      'site.drives',
      drivePageSchema,
    ))
      drives.push(...page.value.filter((d) => d.driveType !== 'business'));
    drives.sort((a, b) => ((a.name ?? '') < (b.name ?? '') ? -1 : 1));
    for (const drive of drives) {
      if (late() || !room('folder')) return done();
      const label = `${siteName} / ${drive.name ?? drive.id}`;
      add('folder', `library:${drive.id}`, label);
      await folders(drive.id, null, label, 1);
    }
  }

  // Active people, used for OneDrives, group chats and meeting options.
  const users = [];
  for await (const page of graphPages(
    s,
    graphUrl('/users', {
      $select: 'id,displayName,mail,accountEnabled',
      $filter: 'accountEnabled eq true',
      $top: 999,
    }),
    'users.list',
    userPageSchema,
  ))
    users.push(...page.value.filter((u) => u.accountEnabled !== false));
  users.sort(byName);

  for (const user of users) {
    if (late() || !room('folder')) return done();
    let drive;
    try {
      drive = await graphGet(
        s,
        graphUrl(path`/users/${user.id}/drive`, { $select: 'id,name,driveType' }),
        'user.drive',
        driveSchema,
      );
    } catch (error) {
      // No OneDrive (no licence, or never opened): nothing to offer.
      if (skippable(error)) continue;
      throw error;
    }
    add('folder', `onedrive:${drive.id}`, `OneDrive: ${personLabel(user)}`);
    await folders(drive.id, null, `OneDrive: ${user.displayName ?? user.id}`, FOLDER_DEPTH);
  }

  // Channel options: team channels, then named group chats (BR2.2).
  if (late()) return done();
  const teams = [];
  for await (const page of graphPages(
    s,
    graphUrl('/teams', { $select: 'id,displayName' }),
    'teams.list',
    teamPageSchema,
  ))
    teams.push(...page.value);
  for (const team of teams) {
    if (late() || !room('channel')) return done();
    for await (const page of graphPages(
      s,
      graphUrl(path`/teams/${team.id}/channels`, { $select: 'id,displayName' }),
      'team.channels',
      channelPageSchema,
    ))
      for (const channel of page.value)
        add(
          'channel',
          `channel:${team.id}:${channel.id}`,
          `${team.displayName ?? team.id} / ${channel.displayName ?? channel.id}`,
        );
  }
  const seenChats = new Set<string>();
  for (const user of users) {
    if (late() || Date.now() - started >= CHATS_TIME_LIMIT_MS || !room('channel')) break;
    try {
      for await (const page of graphPages(
        s,
        graphUrl(path`/users/${user.id}/chats`, {
          $filter: "chatType eq 'group'",
          $expand: 'members',
          $top: 50,
        }),
        'user.chats',
        chatPageSchema,
      ))
        for (const chat of page.value) {
          const members = (chat.members ?? []).map((m) => m.displayName ?? '').filter(Boolean);
          // Never one-to-one or meeting chats; only named chats or those of three or more.
          if (chat.chatType !== 'group' || seenChats.has(chat.id)) continue;
          if (!chat.topic && members.length < 3) continue;
          seenChats.add(chat.id);
          add('channel', `chat:${chat.id}`, chatLabel(chat.topic, members));
        }
    } catch (error) {
      // A person without Teams has no chats to offer.
      if (!skippable(error)) throw error;
    }
  }

  // Meeting options: groups, then people (Q2 A: no channel meetings).
  if (late()) return done();
  const groups = [];
  for await (const page of graphPages(
    s,
    graphUrl('/groups', { $select: 'id,displayName', $top: 999 }),
    'groups.list',
    groupPageSchema,
  ))
    groups.push(...page.value);
  groups.sort(byName);
  for (const group of groups)
    add('meeting', `group:${group.id}`, `Group: ${group.displayName ?? group.id}`);
  for (const user of users) add('meeting', `person:${user.id}`, personLabel(user));
  return done();
}
