/**
 * The complete C7 `Access` interface (U2; functional spec, Access interface table). Every other
 * unit in `api` uses only these operations. The first four keep C7's signatures; the last four are
 * U2's additive operations (contract summary, C7 additive note).
 */
import type { OwnerRef } from '@ce/db/schema';
import type { ServiceDeps } from '../deps.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import {
  approvers,
  canOwn,
  check,
  recordChatIdentity,
  resolveChatIdentity,
  type Action,
  type Decision,
} from '../identity/index.ts';
import {
  activeOrganisations,
  findOrganisationById,
  organisationForChatWorkspace,
  type OrganisationRecord,
} from '../tenancy/index.ts';
import { addressFromHost } from './organisation.ts';
import type { Principal } from './principal.ts';

export type { Principal } from './principal.ts';
export type { Action, Decision } from '../identity/index.ts';

export interface Access {
  /** BR6.3, BR6.5, BR7.1: from the address, or `X-Organisation-Id` on the internal address. */
  organisation(input: { host: string; organisationId?: string }): Promise<OrganisationRecord>;
  check(principal: Principal, action: Action): Decision;
  approvers(organisationId: string): Promise<string[]>;
  resolveChatIdentity(
    organisationId: string,
    input: { platform: string; externalWorkspaceId?: string; externalUserId: string },
  ): Promise<string | null>;
  organisationForChatWorkspace(
    platform: string,
    externalWorkspaceId: string,
  ): Promise<string | null>;
  recordChatIdentity(
    organisationId: string,
    input: {
      platform: string;
      externalWorkspaceId: string;
      externalUserId: string;
      email?: string;
    },
  ): Promise<{ needsRefresh: boolean }>;
  canOwn(trx: OrgTransaction, owner: OwnerRef): Promise<Decision>;
  activeOrganisations(): Promise<string[]>;
}

export function createAccess(d: ServiceDeps, baseDomain: string): Access {
  return {
    async organisation({ host, organisationId }) {
      let org: OrganisationRecord | undefined;
      if (organisationId) org = await findOrganisationById(d.db, organisationId);
      else {
        const address = addressFromHost(host, baseDomain);
        org = address
          ? await d.db
              .selectFrom('organisations')
              .select([
                'organisation_id as organisationId',
                'name',
                'address',
                'status',
                'suspended_reason as suspendedReason',
                'hosting_region as hostingRegion',
              ])
              .where('address', '=', address)
              .executeTakeFirst()
          : undefined;
      }
      if (!org) throw new ProblemError('not-found');
      if (org.status === 'suspended') throw new ProblemError('organisation-suspended');
      return org;
    },
    check,
    approvers: (organisationId) => approvers(d, organisationId),
    resolveChatIdentity: (organisationId, input) => resolveChatIdentity(d, organisationId, input),
    organisationForChatWorkspace: (platform, ws) => organisationForChatWorkspace(d, platform, ws),
    recordChatIdentity: (organisationId, input) => recordChatIdentity(d, organisationId, input),
    canOwn,
    activeOrganisations: () => activeOrganisations(d),
  };
}
