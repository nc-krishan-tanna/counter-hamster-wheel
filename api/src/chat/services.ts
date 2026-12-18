/**
 * Chat assistant services in the `api` (functional spec; rules BR4 to BR6; security design SD2,
 * SD4, SD6). The Admin's chat apps (connect, replace keys, remove) run in one organisation
 * transaction with their Admin activity entry. The internal routes the `chatbot` calls (key
 * lookup by address, identities, delivery reads) are here too.
 */
import { randomUUID } from 'node:crypto';
import type { Keyring } from '@ce/db/ai-key-seal';
import type { Principal } from '../access/principal.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { Db } from '../db/pool.ts';
import type { Notify, ServiceDeps } from '../deps.ts';
import { ProblemError } from '../domain/errors.ts';
import {
  activeAdminIds,
  findChatIdentityLink,
  requireAction,
  upsertChatIdentityLink,
} from '../identity/index.ts';
import { notificationEmail } from '../notifications/index.ts';
import { insertActivity } from '../settings/index.ts';
import { chatLinksForAddress, workspaceLinkedElsewhere } from '../tenancy/index.ts';
import type { PlatformChecker } from './platform-check.ts';
import { refused } from './platform-check.ts';
import * as repo from './repo.ts';
import type { Platform } from './repo.ts';

/** BR4.2: the age past which the bot is asked to read the person's email again. */
const CHAT_REFRESH_MS = 24 * 3_600_000;

export type ConnectBody =
  | { platform: 'slack'; credentials: repo.SlackCredentials }
  | {
      platform: 'teams';
      credentials: repo.TeamsCredentials & { tenantId: string; displayName?: string };
    };

export interface ChatDeps {
  services: ServiceDeps;
  keyring: Keyring;
  checker: PlatformChecker;
}

const inOrg = <T>(
  d: ChatDeps,
  p: Pick<Principal, 'organisationId'>,
  fn: (t: OrgTransaction) => Promise<T>,
) => withOrganisation(d.services.db, p.organisationId, fn);

const notFound = () => new ProblemError('not-found');

export function createChatAdmin(d: ChatDeps) {
  /** What the platform says the keys belong to: the workspace id, and a display name. */
  async function check(body: ConnectBody) {
    if (body.platform === 'slack') {
      const slack = await d.checker.checkSlack(body.credentials);
      return { externalWorkspaceId: slack.workspaceId, name: slack.name, stored: body.credentials };
    }
    const { tenantId, displayName, ...keys } = body.credentials;
    await d.checker.checkTeams({ ...keys, tenantId });
    return { externalWorkspaceId: tenantId, name: displayName ?? 'Microsoft Teams', stored: keys };
  }

  return {
    async list(actor: Principal) {
      requireAction(actor, 'admin');
      return { chatWorkspaces: await inOrg(d, actor, (trx) => repo.listLinks(trx)) };
    },

    /** BR5.1: `created` is false when this organisation already had the workspace (keys set). */
    async connect(actor: Principal, body: ConnectBody) {
      requireAction(actor, 'admin');
      const checked = await check(body);
      if (
        await workspaceLinkedElsewhere(
          d.services,
          body.platform,
          checked.externalWorkspaceId,
          actor.organisationId,
        )
      )
        throw new ProblemError('connection-conflict');
      return inOrg(d, actor, async (trx) => {
        const existing = await repo.findLinkByWorkspace(
          trx,
          body.platform,
          checked.externalWorkspaceId,
        );
        const id = existing?.chatWorkspaceLinkId ?? randomUUID();
        const sealed = repo.sealCredentials(d.keyring, actor.organisationId, id, checked.stored);
        if (existing) {
          await repo.replaceKeys(trx, id, sealed, checked.name);
          await insertActivity(trx, {
            actorId: actor.id,
            action: 'chat-app.keys-replaced',
            subjectRef: `chat-workspace:${id}`,
          });
        } else {
          await repo.createLink(trx, {
            id,
            platform: body.platform,
            externalWorkspaceId: checked.externalWorkspaceId,
            displayName: checked.name,
            linkedBy: actor.id,
            sealed,
          });
          await insertActivity(trx, {
            actorId: actor.id,
            action: 'chat-app.connected',
            subjectRef: `chat-workspace:${id}`,
          });
        }
        const link = (await repo.listLinks(trx)).find((l) => l.chatWorkspaceLinkId === id);
        return { chatWorkspace: link as repo.LinkRow, created: !existing };
      });
    },

    /** BR5.4: new keys for the same workspace, rechecked; another workspace's keys are refused. */
    async replaceCredentials(
      actor: Principal,
      linkId: string,
      credentials: repo.Credentials & { tenantId?: string; displayName?: string },
    ) {
      requireAction(actor, 'admin');
      const link = await inOrg(d, actor, (trx) => repo.getLink(trx, linkId));
      if (!link) throw notFound();
      // R-01: the same full key set as connecting, and nothing from the other platform.
      const need =
        link.platform === 'slack' ? ['botToken', 'signingSecret'] : ['appId', 'appPassword'];
      const given = Object.entries(credentials as unknown as Record<string, unknown>).filter(
        ([, v]) => v !== undefined,
      );
      const problems = [
        ...need
          .filter((k) => !(credentials as unknown as Record<string, string>)[k])
          .map((k) => ({ field: `credentials.${k}`, message: 'Required.' })),
        ...given
          .filter(([k]) => !need.includes(k))
          .map(([k]) => ({ field: `credentials.${k}`, message: 'Not a key of this chat app.' })),
      ];
      if (problems.length > 0) throw new ProblemError('validation-failed', problems);
      const body = (
        link.platform === 'slack'
          ? { platform: 'slack', credentials }
          : {
              platform: 'teams',
              credentials: { ...credentials, tenantId: link.externalWorkspaceId },
            }
      ) as ConnectBody;
      const checked = await check(body);
      if (checked.externalWorkspaceId !== link.externalWorkspaceId)
        throw refused('credentials', 'These keys belong to a different workspace.');
      return inOrg(d, actor, async (trx) => {
        const sealed = repo.sealCredentials(
          d.keyring,
          actor.organisationId,
          linkId,
          checked.stored,
        );
        await repo.replaceKeys(trx, linkId, sealed);
        await insertActivity(trx, {
          actorId: actor.id,
          action: 'chat-app.keys-replaced',
          subjectRef: `chat-workspace:${linkId}`,
        });
        return (await repo.listLinks(trx)).find(
          (l) => l.chatWorkspaceLinkId === linkId,
        ) as repo.LinkRow;
      });
    },

    /** BR5.4: deletes the link, its keys and its chat identity links. */
    async remove(actor: Principal, linkId: string) {
      requireAction(actor, 'admin');
      await inOrg(d, actor, async (trx) => {
        if (!(await repo.removeLink(trx, linkId))) throw notFound();
        await insertActivity(trx, {
          actorId: actor.id,
          action: 'chat-app.removed',
          subjectRef: `chat-workspace:${linkId}`,
        });
      });
    },
  };
}

/**
 * BR5.3, BR4.1: the chatbot reports whether the platform accepted the keys. Turning `failing`
 * tells every active Admin (`chat-app-failing`, once a day per link by `notify`'s same-day rule).
 */
export async function healthUpdate(
  d: { db: Db; notify: Notify },
  organisationId: string,
  linkId: string,
  status: 'active' | 'failing',
) {
  await withOrganisation(d.db, organisationId, async (trx) => {
    if (!(await repo.getLink(trx, linkId))) throw notFound();
    const changed = await repo.setLinkStatus(trx, linkId, status);
    if (!changed || status !== 'failing') return;
    for (const adminId of await activeAdminIds(trx))
      await d.notify.notify(trx, adminId, 'chat-app-failing', `chat-workspace:${linkId}`);
  });
}

/** BR5.2: what the chatbot gets for an organisation address; null for unknown or no links. */
export async function lookupByAddress(
  d: { services: ServiceDeps; keyring: Keyring },
  address: string,
  platform: Platform,
) {
  const rows = await chatLinksForAddress(d.services, address, platform);
  const first = rows[0];
  if (!first) return null;
  const links = rows.map((r) => ({
    chatWorkspaceId: r.chatWorkspaceLinkId,
    externalWorkspaceId: r.externalWorkspaceId,
    credentials: repo.openCredentials(d.keyring, r.organisationId, r.chatWorkspaceLinkId, r.sealed),
  }));
  return { organisationId: first.organisationId, status: first.status, links };
}

export interface IdentityInput {
  platform: Platform;
  externalWorkspaceId: string;
  externalUserId: string;
  email?: string;
  dmReference?: repo.DmReference;
}

/** BR4.2, BR5.7: U2's identity refresh, extended to keep the direct-message reference. */
export async function recordIdentity(
  d: { services: ServiceDeps },
  organisationId: string,
  input: IdentityInput,
): Promise<{ needsRefresh: boolean }> {
  return withOrganisation(d.services.db, organisationId, async (trx) => {
    const ws = await repo.findLinkByWorkspace(trx, input.platform, input.externalWorkspaceId);
    if (!ws) throw notFound();
    const now = d.services.now();
    if (input.email)
      await upsertChatIdentityLink(trx, {
        chatWorkspaceLinkId: ws.chatWorkspaceLinkId,
        externalUserId: input.externalUserId,
        email: input.email,
        now,
      });
    if (input.dmReference)
      await repo.setDmReference(
        trx,
        input.platform,
        input.externalWorkspaceId,
        input.externalUserId,
        input.dmReference,
      );
    if (input.email) return { needsRefresh: false };
    const link = await findChatIdentityLink(
      trx,
      input.platform,
      input.externalUserId,
      input.externalWorkspaceId,
    );
    return { needsRefresh: !link || now.getTime() - link.refreshedAt.getTime() > CHAT_REFRESH_MS };
  });
}

/** BR6.3, BR6.5: the direct message to send; not found when the person or link is gone. */
export async function deliveryMessage(
  d: { services: ServiceDeps; keyring: Keyring },
  organisationId: string,
  notificationId: string,
  site: { origin: string },
) {
  return withOrganisation(d.services.db, organisationId, async (trx) => {
    if (!/^[0-9a-f-]{36}$/i.test(notificationId)) throw notFound();
    const row = await repo.notificationForDelivery(trx, notificationId);
    if (!row) throw notFound();
    if (row.delivered) throw new ProblemError('already-sent');
    const message = await notificationEmail(trx, notificationId, site, 'chat');
    if (!message) throw notFound();
    return {
      platform: row.platform,
      externalWorkspaceId: row.externalWorkspaceId,
      externalUserId: row.externalUserId,
      dmReference: row.dmReference,
      text: `${message.subject}\n${message.url}`,
      url: message.url,
      link: {
        chatWorkspaceId: row.chatWorkspaceLinkId,
        externalWorkspaceId: row.externalWorkspaceId,
        credentials: repo.openCredentials(
          d.keyring,
          organisationId,
          row.chatWorkspaceLinkId,
          row.sealed,
        ),
      },
    };
  });
}

/** RD3: false when it was already marked (the second mark does nothing). */
export async function markDelivered(
  d: { services: ServiceDeps },
  organisationId: string,
  notificationId: string,
) {
  return withOrganisation(d.services.db, organisationId, async (trx) => {
    if (!/^[0-9a-f-]{36}$/i.test(notificationId)) throw notFound();
    if (!(await repo.notificationForDelivery(trx, notificationId))) throw notFound();
    return repo.markChatDelivered(trx, notificationId);
  });
}
