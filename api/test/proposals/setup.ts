/**
 * U6 fixture: U3's knowledge-graph fixture (two organisations, items, links and owners arranged
 * directly) plus principals for each role and a helper to raise a proposal through the real path.
 */
import { randomUUID } from 'node:crypto';
import type { OwnerRef } from '@ce/db/schema';
import type { Principal } from '../../src/access/principal.ts';
import { propose, type ProposalInput } from '../../src/domain/propose.ts';
import type { ProposalRow } from '../../src/repo/proposals.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';
import type { OrgName } from '../u2-fixture.ts';

export const user = (id: string): OwnerRef => ({ kind: 'user', ref_id: id });
export const group = (id: string): OwnerRef => ({ kind: 'group', ref_id: id });

export interface U6Fixture extends KgFixture {
  /** The seeded Admin and Contributor of an organisation, and the seeded service account. */
  admin(org?: OrgName): Principal;
  contributor(org?: OrgName): Principal;
  agent(org?: OrgName): Principal;
  /** A new active person with the given own role. */
  person(role: string, org?: OrgName): Promise<Principal>;
  /** A group with these members. */
  makeGroup(members: Principal[], org?: OrgName): Promise<string>;
  /** Raises a change proposal on `item` as `by` through the real path. */
  raise(
    by: Principal,
    item: KgItem,
    changes?: ProposalInput['changes'],
    key?: string,
  ): Promise<ProposalRow>;
  /** An item in a context with the given rule, owned by `ctxOwner`; the item has `owners`. */
  inContext(
    rule: string | null,
    ctxOwner: OwnerRef,
    owners: OwnerRef[],
  ): Promise<{ ctx: KgItem; item: KgItem }>;
}

export async function u6Fixture(): Promise<U6Fixture> {
  const f = await kgFixture();
  const principal = (org: OrgName, id: string, role: string): Principal => ({
    kind: 'user',
    id,
    role,
    organisationId: f.orgId(org),
  });
  return {
    ...f,
    admin: (org = 'acme') => principal(org, f.s[org].ownerId, 'Admin'),
    contributor: (org = 'acme') =>
      principal(org, f.s[org].contributorId ?? f.s[org].ownerId, 'Contributor'),
    agent: (org = 'acme') => ({
      kind: 'service-account',
      id: f.s[org].agent.serviceAccountId,
      role: 'Contributor',
      organisationId: f.orgId(org),
    }),
    async person(role, org = 'acme') {
      const { id } = await f.addPerson(org, role);
      return principal(org, id, role);
    },
    async makeGroup(members, org = 'acme') {
      const groupId = randomUUID();
      await f.su(`INSERT INTO groups (group_id, organisation_id, name) VALUES ($1, $2, $3)`, [
        groupId,
        f.orgId(org),
        `g-${groupId}`,
      ]);
      for (const m of members)
        await f.su(
          `INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)`,
          [f.orgId(org), groupId, m.id],
        );
      return groupId;
    },
    async raise(
      by,
      item,
      changes = { title: `Changed ${randomUUID().slice(0, 6)}` },
      key = randomUUID(),
    ) {
      return propose(
        f.db,
        by,
        {
          kind: 'change',
          itemId: item.itemId,
          baseVersionId: item.versionId,
          reason: 'Because',
          changes,
        },
        { idempotencyKey: key, channel: 'web' },
      );
    },
    async inContext(rule, ctxOwner, owners) {
      const ctx = await f.item('acme', { type: 'context', owners: [ctxOwner], approvalRule: rule });
      const item = await f.item('acme', { owners });
      await f.link('acme', item, ctx, 'in-context');
      return { ctx, item };
    },
  };
}
