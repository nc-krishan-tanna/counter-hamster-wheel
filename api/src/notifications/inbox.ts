/**
 * The web inbox and email preferences (BR2.5, BR2.6; security design, Who may call what). The
 * inbox is the caller's own: person or service account, `recipient_id = caller` in every query,
 * so another's id is simply not found. Preferences are for people only.
 */
import type { NotificationKind } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { notFound, ProblemError } from '../domain/errors.ts';
import { getPreferences, listInbox, markRead, setPreferences } from './repo.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Preference {
  kind: NotificationKind;
  email?: boolean;
  chat?: boolean;
}

const personOnly = (principal: Principal) => {
  if (principal.kind !== 'user') throw new ProblemError('forbidden');
};

export function createInbox(deps: { db: Db }) {
  const inOrg = <T>(principal: Principal, fn: Parameters<typeof withOrganisation<T>>[2]) =>
    withOrganisation(deps.db, principal.organisationId, fn);

  return {
    list: (principal: Principal, page: { limit?: number; cursor?: string }) =>
      inOrg(principal, (trx) => listInbox(trx, principal.id, page)),

    async markRead(principal: Principal, notificationId: string) {
      if (!UUID.test(notificationId)) throw notFound();
      const found = await inOrg(principal, (trx) => markRead(trx, principal.id, notificationId));
      if (!found) throw notFound();
    },

    async preferences(principal: Principal) {
      personOnly(principal);
      return { preferences: await inOrg(principal, (trx) => getPreferences(trx, principal.id)) };
    },

    /** BR2.6: kinds and fields are closed by the request schema; a repeated kind is refused here. */
    async setPreferences(principal: Principal, preferences: Preference[]) {
      personOnly(principal);
      const kinds = preferences.map((p) => p.kind);
      if (new Set(kinds).size !== kinds.length)
        throw new ProblemError('validation-failed', [
          { field: 'preferences', message: 'Each kind at most once.' },
        ]);
      return {
        preferences: await inOrg(principal, async (trx) => {
          await setPreferences(trx, principal.id, preferences);
          return getPreferences(trx, principal.id);
        }),
      };
    },
  };
}

export type Inbox = ReturnType<typeof createInbox>;
