/**
 * Roles and permission checks (BR2.1 to BR2.4): each role includes everything below it; the
 * effective role is the highest of own and group roles (BR2.2); readers cannot own (BR2.4).
 */
import { ROLES, type OwnerRef, type Role } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';

export type Action = 'read' | 'propose' | 'approve' | 'admin';

/** The lowest role allowed each action (BR2.1). */
const NEEDS: Record<Action, Role> = {
  read: 'Reader',
  propose: 'Contributor',
  approve: 'Approver',
  admin: 'Admin',
};

const rank = (role: string) => ROLES.indexOf(role as Role);

export const isRole = (value: unknown): value is Role => ROLES.includes(value as Role);

export function effectiveRole(own: string, groupRoles: readonly string[]): Role {
  return [own, ...groupRoles].reduce<Role>(
    (best, r) => (rank(r) > rank(best) ? (r as Role) : best),
    'Reader',
  );
}

export type Decision = { allow: true } | { allow: false; reason: string };

/** C7 `Access.check` (BR2.3): the action against the principal's effective role. */
export function check(principal: Pick<Principal, 'role'>, action: Action): Decision {
  return rank(principal.role) >= rank(NEEDS[action])
    ? { allow: true }
    : { allow: false, reason: `needs the ${NEEDS[action]} role` };
}

/** Throws `forbidden` unless allowed. */
export function requireAction(principal: Pick<Principal, 'role'>, action: Action) {
  if (!check(principal, action).allow) throw new ProblemError('forbidden');
}

/** C7 additive `canOwn` (BR2.4): a Reader, or a group with the Reader role, cannot own. */
export async function canOwn(trx: OrgTransaction, owner: OwnerRef): Promise<Decision> {
  const refuse = { allow: false, reason: 'raise their role first' } as const;
  if (owner.kind === 'group') {
    const g = await trx
      .selectFrom('groups')
      .select('role')
      .where('group_id', '=', owner.ref_id)
      .executeTakeFirst();
    return g && g.role !== 'Reader' ? { allow: true } : refuse;
  }
  if (owner.kind !== 'user') return { allow: true };
  const u = await trx
    .selectFrom('user as u')
    .select(['u.role', 'u.status'])
    .select((eb) =>
      eb
        .selectFrom('group_members as m')
        .innerJoin('groups as g', 'g.group_id', 'm.group_id')
        .select((e) => e.fn.agg<string[]>('array_agg', ['g.role']).as('r'))
        .whereRef('m.user_id', '=', 'u.id')
        .as('groupRoles'),
    )
    .where('u.id', '=', owner.ref_id)
    .where('u.organisation_id', '=', currentOrganisation())
    .executeTakeFirst();
  if (!u || u.status !== 'active') return refuse;
  return effectiveRole(u.role, u.groupRoles ?? []) === 'Reader' ? refuse : { allow: true };
}
