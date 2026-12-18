/**
 * U2's operations bound to their dependencies, for route modules (review R-02: routes never hold a
 * database handle). Each takes the request's principal or organisation, never a pool.
 */
import { createEmailVerificationToken } from 'better-auth/api';
import type { Principal } from './access/principal.ts';
import { expectedOrigin } from './access/origin.ts';
import { withOrganisation } from './db/with-organisation.ts';
import type { ServiceDeps } from './deps.ts';
import * as identity from './identity/index.ts';
import { notificationEmail } from './notifications/index.ts';
import * as settings from './settings/index.ts';
import * as tenancy from './tenancy/index.ts';

type Tail<F> = F extends (d: ServiceDeps, ...rest: infer R) => infer T ? (...rest: R) => T : never;
const bind = <F extends (d: ServiceDeps, ...rest: never[]) => unknown>(d: ServiceDeps, f: F) =>
  ((...rest: never[]) => f(d, ...rest)) as Tail<F>;

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export function createU2Operations(
  d: ServiceDeps,
  site: { baseDomain: string; publicPort: number; authSecret: string },
) {
  const origin = (address: string) => expectedOrigin({ address, ...site });

  /** `email.send` at send time (NFR10.2): the address is read now; an erased person gets nothing. */
  async function emailMessage(
    organisationId: string,
    kind: string,
    subjectId: string,
  ): Promise<EmailMessage | null> {
    const org = await tenancy.findOrganisationById(d.db, organisationId);
    if (!org || !/^[0-9a-zA-Z-]{1,64}$/.test(subjectId)) return null;
    return withOrganisation(d.db, organisationId, async (trx) => {
      // U7 (W2 step 4): a notification's email, looked up at send time.
      if (kind === 'notification') {
        const message = await notificationEmail(trx, subjectId, { origin: origin(org.address) });
        // `url` is for U16's chat message; an email carries the link in its text.
        return message && { to: message.to, subject: message.subject, text: message.text };
      }
      if (kind === 'invitation') {
        const inv = await trx
          .selectFrom('invitations')
          .select(['email', 'status'])
          .where('invitation_id', '=', subjectId)
          .executeTakeFirst();
        if (!inv?.email || inv.status !== 'pending') return null;
        return {
          to: inv.email,
          subject: `You are invited to ${org.name} on Context Engine`,
          text: `Accept your invitation at ${origin(org.address)}/#/invitations/${subjectId}\nIt expires in 7 days.`,
        };
      }
      const userId =
        kind === 'reset'
          ? (
              await trx
                .selectFrom('verification')
                .select('value')
                .where('id', '=', subjectId)
                .where('expiresAt', '>', new Date())
                .executeTakeFirst()
            )?.value
          : subjectId;
      const user = userId
        ? await trx
            .selectFrom('user')
            .select(['email', 'erased_at', 'emailVerified', 'organisation_id'])
            .where('id', '=', userId)
            .executeTakeFirst()
        : undefined;
      if (!user || user.erased_at || user.organisation_id !== organisationId) return null;
      if (kind === 'verification') {
        if (user.emailVerified) return null;
        const token = await createEmailVerificationToken(site.authSecret, user.email);
        return {
          to: user.email,
          subject: `Confirm your email for ${org.name}`,
          text: `Confirm your email: ${origin(org.address)}/api/auth/verify-email?token=${token}&callbackURL=/`,
        };
      }
      if (kind === 'reset') {
        const row = await trx
          .selectFrom('verification')
          .select('identifier')
          .where('id', '=', subjectId)
          .executeTakeFirstOrThrow();
        const token = row.identifier.replace(/^reset-password:/, '');
        return {
          to: user.email,
          subject: `Reset your password for ${org.name}`,
          text: `Set a new password: ${origin(org.address)}/#/reset-password?token=${token}\nThe link works for 1 hour.`,
        };
      }
      return null;
    });
  }

  return {
    installMode: d.install.installMode,
    origin,
    emailMessage,
    me: bind(d, identity.getMe),
    listPeople: bind(d, identity.listPeople),
    changeRole: bind(d, identity.changeRole),
    setPersonStatus: bind(d, identity.setPersonStatus),
    invite: bind(d, identity.invite),
    resendInvitation: bind(d, identity.resendInvitation),
    cancelInvitation: bind(d, identity.cancelInvitation),
    listGroups: bind(d, identity.listGroups),
    createGroup: bind(d, identity.createGroup),
    changeGroup: bind(d, identity.changeGroup),
    removeGroup: bind(d, identity.removeGroup),
    createServiceAccount: bind(d, identity.createServiceAccount),
    revokeServiceAccount: bind(d, identity.revokeServiceAccount),
    listServiceAccounts: bind(d, identity.listServiceAccounts),
    linkWorkspace: bind(d, identity.linkWorkspace),
    exportPerson: bind(d, identity.exportPerson),
    erasePerson: bind(d, identity.erasePerson),
    signInWithPassword: bind(d, identity.signInWithPassword),
    readSettings: bind(d, settings.readSettings),
    saveSettings: bind(d, settings.saveSettings),
    adminActivity: (p: Principal, o: { limit: number; cursor?: string }) => {
      identity.requireAction(p, 'admin');
      return withOrganisation(d.db, p.organisationId, (trx) => settings.listActivity(trx, o));
    },
    supportLog: (p: Principal, o: { limit: number; cursor?: string }) => {
      identity.requireAction(p, 'admin');
      return tenancy.listSupportLog(d, p, o);
    },
    organisation: async (p: Principal) => {
      const o = await tenancy.findOrganisationById(d.db, p.organisationId);
      return (
        o && {
          organisationId: o.organisationId,
          name: o.name,
          address: o.address,
          status: o.status,
          hostingRegion: o.hostingRegion,
        }
      );
    },
    organisationById: (organisationId: string) =>
      tenancy.findOrganisationById(d.db, organisationId),
    signUp: bind(d, tenancy.signUp),
    claimFirstRun: bind(d, tenancy.claimFirstRun),
    listOrganisations: bind(d, tenancy.listOrganisations),
    setSuspension: bind(d, tenancy.setSuspension),
    openSupportSession: bind(d, tenancy.openSupportSession),
    supportRead: bind(d, tenancy.supportRead),
  };
}

export type U2Operations = ReturnType<typeof createU2Operations>;
