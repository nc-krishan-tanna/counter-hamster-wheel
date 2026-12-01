import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleUserDeactivated, KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import type { Notify } from '../../src/deps.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** W4 (BR5.0 to BR5.4; NFR10.3): a departed owner is dropped, never copied back, notices once. */
describe('departed owners', () => {
  let f: KgFixture;
  let notices: { recipientId: string; kind: string; subjectRef: string }[];
  const notify: Notify = {
    notify: async (_trx, recipientId, kind, subjectRef) =>
      void notices.push({ recipientId, kind, subjectRef }),
  };
  const deactivate = async (userId: string) => {
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [userId]);
    const job = { organisationId: f.orgId('acme'), payload: { userId } };
    await handleUserDeactivated({ db: f.db, notify }, job);
  };
  const owners = (itemId: string) =>
    f.inOrg('acme', async (trx) => (await KnowledgeGraphWriter.owners(trx, [itemId])).get(itemId));
  const changes = async (itemId: string) =>
    (
      await f.su(
        `SELECT removed_owner, became_unowned FROM ownership_changes WHERE item_id = $1 ORDER BY occurred_at`,
        [itemId],
      )
    ).rows;
  const user = (id: string) => ({ kind: 'user' as const, ref_id: id });

  beforeAll(async () => {
    f = await kgFixture();
  });
  beforeEach(() => {
    notices = [];
  });
  afterAll(() => f.close());

  it('removes the person from the current owners and records it as a system change', async () => {
    const leaver = (await f.addPerson('acme')).id;
    const stays = (await f.addPerson('acme')).id;
    const item = await f.item('acme', { owners: [user(leaver), user(stays)] });
    await deactivate(leaver);
    expect(await owners(item.itemId)).toEqual({ owners: [user(stays)], unowned: false });
    expect(await changes(item.itemId)).toEqual([{ removed_owner: leaver, became_unowned: false }]);
    expect(notices).toEqual([]);
  });

  it('never copies the person back on the next approved change', async () => {
    const leaver = (await f.addPerson('acme')).id;
    const stays = (await f.addPerson('acme')).id;
    const item = await f.item('acme', { owners: [user(leaver), user(stays)] });
    await deactivate(leaver);
    const p = await f.proposal('acme', { item, changes: { title: 'Changed' } });
    const r = await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, {
        proposalId: p.proposalId,
        approvedBy: stays,
      }),
    );
    const { rows } = await f.su(`SELECT owners FROM item_versions WHERE version_id = $1`, [
      r.versionId,
    ]);
    expect(rows[0]!.owners).toEqual([user(stays)]);
  });

  it('makes an item unowned and notifies the approvers once, however often the job runs', async () => {
    const only = (await f.addPerson('acme')).id;
    const item = await f.item('acme', { owners: [user(only)] });
    await deactivate(only);
    await deactivate(only);
    expect(await owners(item.itemId)).toEqual({ owners: [], unowned: true });
    expect(await changes(item.itemId)).toEqual([{ removed_owner: only, became_unowned: true }]);
    expect(notices.filter((n) => n.subjectRef === `item:${item.itemId}`)).toEqual([
      { recipientId: f.s.acme.ownerId, kind: 'item.unowned', subjectRef: `item:${item.itemId}` },
    ]);
  });

  it('checks the items of a group that lost its last active member', async () => {
    const member = (await f.addPerson('acme')).id;
    const groupId = randomUUID();
    await f.su(
      `INSERT INTO groups (group_id, organisation_id, name, role) VALUES ($1, $2, 'Solo', 'Contributor')`,
      [groupId, f.orgId('acme')],
    );
    await f.su(
      `INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)`,
      [f.orgId('acme'), groupId, member],
    );
    const item: KgItem = await f.item('acme', { owners: [{ kind: 'group', ref_id: groupId }] });
    await deactivate(member);
    expect((await owners(item.itemId))!.unowned).toBe(true);
    expect(notices.map((n) => n.subjectRef)).toEqual([`item:${item.itemId}`]);
    expect(await changes(item.itemId)).toEqual([]);
  });

  it('is owned again once a proposal sets new owners', async () => {
    const only = (await f.addPerson('acme')).id;
    const next = (await f.addPerson('acme')).id;
    const item = await f.item('acme', { owners: [user(only)] });
    await deactivate(only);
    const p = await f.proposal('acme', { item, changes: { owners: [user(next)] } });
    await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, {
        proposalId: p.proposalId,
        approvedBy: f.s.acme.ownerId,
      }),
    );
    expect(await owners(item.itemId)).toEqual({ owners: [user(next)], unowned: false });
  });

  it('runs beside an approval of the same item without losing either', async () => {
    const leaver = (await f.addPerson('acme')).id;
    const stays = (await f.addPerson('acme')).id;
    const item = await f.item('acme', { owners: [user(leaver), user(stays)] });
    const p = await f.proposal('acme', { item, changes: { why: 'Clearer' } });
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [leaver]);
    await Promise.all([
      handleUserDeactivated(
        { db: f.db, notify },
        { organisationId: f.orgId('acme'), payload: { userId: leaver } },
      ),
      f.inOrg('acme', (trx) =>
        KnowledgeGraphWriter.applyApprovedChange(trx, {
          proposalId: p.proposalId,
          approvedBy: stays,
        }),
      ),
    ]);
    expect(await owners(item.itemId)).toEqual({ owners: [user(stays)], unowned: false });
  });

  it("changes nothing of another organisation's items", async () => {
    const leaver = (await f.addPerson('acme')).id;
    const item = await f.item('acme', { owners: [user(leaver)] });
    await handleUserDeactivated(
      { db: f.db, notify },
      { organisationId: f.orgId('globex'), payload: { userId: leaver } },
    );
    expect(await changes(item.itemId)).toEqual([]);
  });
});
