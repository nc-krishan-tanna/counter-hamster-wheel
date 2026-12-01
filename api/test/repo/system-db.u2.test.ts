import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activeOrganisations,
  emailInUseElsewhere,
  organisationForChatWorkspace,
  supportSessionCheck,
  workspaceLinkedElsewhere,
} from '../../src/tenancy/system-db.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** NFR14.2: Tenancy's cross-organisation lookups, each through the ce_system pool. */
describe('Tenancy system lookups', () => {
  let f: U2Fixture;
  let operator: string;
  let session: string;
  beforeAll(async () => {
    f = await u2Fixture();
    operator = await f.addOperator();
    await f.su(
      `INSERT INTO chat_workspace_links (organisation_id, platform, external_workspace_id, linked_by) VALUES ($1, 'teams', 'W-GLOBEX', $2)`,
      [f.s.globex.organisationId, f.s.globex.ownerId],
    );
    const { rows } = await f.su(
      `INSERT INTO support_sessions (organisation_id, operator_id, reason, expires_at) VALUES ($1, $2, 'r', now() + interval '1 hour') RETURNING support_session_id`,
      [f.s.acme.organisationId, operator],
    );
    session = rows[0]!.support_session_id as string;
  });
  afterAll(() => f.close());

  it('emailInUseElsewhere', async () => {
    expect(await emailInUseElsewhere(f.sys, f.s.globex.ownerEmail, f.s.acme.organisationId)).toBe(
      true,
    );
    expect(await emailInUseElsewhere(f.sys, 'free@x.example', f.s.acme.organisationId)).toBe(false);
    expect(await emailInUseElsewhere(f.sys, f.s.globex.ownerEmail, null)).toBe(true);
  });

  it('organisationForChatWorkspace and workspaceLinkedElsewhere', async () => {
    expect(await organisationForChatWorkspace(f.sys, 'teams', 'W-GLOBEX')).toBe(
      f.s.globex.organisationId,
    );
    expect(await organisationForChatWorkspace(f.sys, 'slack', 'W-GLOBEX')).toBeNull();
    expect(
      await workspaceLinkedElsewhere(f.sys, 'teams', 'W-GLOBEX', f.s.acme.organisationId),
    ).toBe(true);
    expect(
      await workspaceLinkedElsewhere(f.sys, 'teams', 'W-GLOBEX', f.s.globex.organisationId),
    ).toBe(false);
  });

  it('activeOrganisations', async () => {
    expect((await activeOrganisations(f.sys)).sort()).toEqual(
      [f.s.acme.organisationId, f.s.globex.organisationId].sort(),
    );
  });

  it('supportSessionCheck', async () => {
    expect(await supportSessionCheck(f.sys, session, operator)).toBe(f.s.acme.organisationId);
    expect(await supportSessionCheck(f.sys, session, 'someone-else')).toBeNull();
    expect(await supportSessionCheck(f.sys, 'not-a-uuid', operator)).toBeNull();
  });

  it('the api pool cannot call them', async () => {
    await expect(activeOrganisations(f.db)).rejects.toMatchObject({ code: '42501' });
  });
});
