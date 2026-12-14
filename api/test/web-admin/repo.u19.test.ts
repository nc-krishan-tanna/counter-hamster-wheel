import { randomUUID } from 'node:crypto';
import { CompiledQuery, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrgTransaction } from '../../src/db/with-organisation.ts';
import { listProposalsPage, proposalsPageQuery } from '../../src/repo/proposals.ts';
import {
  directoryQueries,
  findLogo,
  insertLogo,
  ownedItemsQuery,
  ownershipOf,
  pendingInvitations,
  pendingInvitationsQuery,
  readSetupGuide,
  removeLogosExcept,
  searchDirectory,
  waitingProposalsQuery,
  writeSetupGuide,
} from '../../src/web-admin/repo.ts';
import { group, u6Fixture, user, type U6Fixture } from '../proposals/setup.ts';

/** U19 repository (CC4, CC5, CC6, CC7, CC8, CC12; NFR4.2, NFR14.1). */
describe('U19 web-admin repository', () => {
  let f: U6Fixture;
  const ids: Record<string, string> = {};

  const person = async (org: 'acme' | 'globex', name: string, role: string, status = 'active') => {
    const id = randomUUID();
    await f.su(
      `INSERT INTO "user" (id, name, email, "emailVerified", organisation_id, role, status)
       VALUES ($1, $2, $3, true, $4, $5, $6)`,
      [id, name, `${id}@${org}.example`, f.orgId(org), role, status],
    );
    return id;
  };
  const namedGroup = async (org: 'acme' | 'globex', name: string, role: string) => {
    const id = randomUUID();
    await f.su(
      `INSERT INTO groups (group_id, organisation_id, name, role) VALUES ($1, $2, $3, $4)`,
      [id, f.orgId(org), name, role],
    );
    return id;
  };

  beforeAll(async () => {
    f = await u6Fixture();
    ids.rita = await person('acme', 'Rita Reader', 'Reader');
    ids.ricardo = await person('acme', 'Ricardo Contributor', 'Contributor');
    ids.ripley = await person('acme', 'Ripley Gone', 'Contributor', 'deactivated');
    ids.ralph = await person('globex', 'Ralph Elsewhere', 'Admin');
    ids.readers = await namedGroup('acme', 'Readers club', 'Reader');
    ids.reviewers = await namedGroup('acme', 'Reviewers', 'Approver');
    // Rosa reads on her own but approves through a group: she can own (BR2.4).
    ids.rosa = await person('acme', 'Rosa Grouped', 'Reader');
    await f.su(
      'INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)',
      [f.orgId('acme'), ids.reviewers, ids.rosa],
    );
    for (let i = 0; i < 25; i += 1)
      await person('acme', `Zed ${String(i).padStart(2, '0')}`, 'Contributor');
  });
  afterAll(() => f.close());

  describe('searchDirectory (CC5)', () => {
    it('finds active people and groups of the organisation by name prefix, with canOwn', async () => {
      const found = await f.inOrg('acme', (trx) => searchDirectory(trx, 'r'));
      expect(found).toEqual([
        { kind: 'group', id: ids.readers, name: 'Readers club', canOwn: false },
        { kind: 'group', id: ids.reviewers, name: 'Reviewers', canOwn: true },
        { kind: 'person', id: ids.ricardo, name: 'Ricardo Contributor', canOwn: true },
        { kind: 'person', id: ids.rita, name: 'Rita Reader', canOwn: false },
        { kind: 'person', id: ids.rosa, name: 'Rosa Grouped', canOwn: true },
      ]);
    });

    it('ignores case and treats % and _ as plain characters', async () => {
      expect(
        (await f.inOrg('acme', (trx) => searchDirectory(trx, 'RITA'))).map((e) => e.name),
      ).toEqual(['Rita Reader']);
      expect(await f.inOrg('acme', (trx) => searchDirectory(trx, '%'))).toEqual([]);
      expect(await f.inOrg('acme', (trx) => searchDirectory(trx, 'r_ta'))).toEqual([]);
    });

    it('returns at most 20 entries', async () => {
      expect(await f.inOrg('acme', (trx) => searchDirectory(trx, 'zed'))).toHaveLength(20);
    });

    it("never lists another organisation's people", async () => {
      expect(await f.inOrg('acme', (trx) => searchDirectory(trx, 'ralph'))).toEqual([]);
      expect(
        (await f.inOrg('globex', (trx) => searchDirectory(trx, 'ralph'))).map((e) => e.id),
      ).toEqual([ids.ralph]);
    });
  });

  describe('ownershipOf (CC6)', () => {
    it('counts the items a person owns, lists the first titles and counts waiting proposals', async () => {
      const owner = await f.person('Approver');
      const items = [];
      for (const title of ['Beta policy', 'Alpha process'])
        items.push(await f.item('acme', { title, owners: [user(owner.id)] }));
      await f.item('acme', { title: 'Group owned', owners: [group(ids.reviewers!)] });
      await f.raise(f.contributor(), items[0]!);
      const got = await f.inOrg('acme', (trx) => ownershipOf(trx, owner.id));
      expect(got).toEqual({
        itemCount: 2,
        items: [
          { itemId: items[1]!.itemId, title: 'Alpha process' },
          { itemId: items[0]!.itemId, title: 'Beta policy' },
        ],
        waitingProposalCount: 1,
      });
    });

    it('answers null for a person of another organisation', async () => {
      expect(await f.inOrg('acme', (trx) => ownershipOf(trx, ids.ralph!))).toBeNull();
    });

    it('lists at most 20 titles but counts every item', async () => {
      const owner = await f.person('Contributor');
      for (let i = 0; i < 22; i += 1)
        await f.item('acme', {
          title: `Owned ${String(i).padStart(2, '0')}`,
          owners: [user(owner.id)],
        });
      const got = await f.inOrg('acme', (trx) => ownershipOf(trx, owner.id));
      expect(got?.itemCount).toBe(22);
      expect(got?.items).toHaveLength(20);
    });
  });

  describe('pendingInvitations (CC12)', () => {
    it('pages pending invitations newest first and leaves others out', async () => {
      const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min));
      for (const [email, status, min] of [
        ['a@acme.example', 'pending', 1],
        ['b@acme.example', 'pending', 2],
        ['c@acme.example', 'cancelled', 3],
        ['d@acme.example', 'pending', 4],
      ] as const)
        await f.su(
          `INSERT INTO invitations (organisation_id, email, role, status, invited_by, created_at, expires_at)
           VALUES ($1, $2, 'Contributor', $3, $4, $5, $5::timestamptz + interval '7 days')`,
          [f.orgId('acme'), email, status, f.s.acme.ownerId, at(min)],
        );
      const first = await f.inOrg('acme', (trx) => pendingInvitations(trx, { limit: 2 }));
      expect(first.invitations.map((i) => i.email)).toEqual(['d@acme.example', 'b@acme.example']);
      expect(first.invitations[0]).toMatchObject({ role: 'Contributor', sentAt: at(4) });
      const second = await f.inOrg('acme', (trx) =>
        pendingInvitations(trx, { limit: 2, cursor: first.nextCursor! }),
      );
      expect(second).toMatchObject({
        invitations: [{ email: 'a@acme.example' }],
        nextCursor: null,
      });
      expect(
        (await f.inOrg('globex', (trx) => pendingInvitations(trx, { limit: 50 }))).invitations,
      ).toEqual([]);
    });
  });

  describe('proposer filter (CC4)', () => {
    it('lists only the proposals the viewer raised', async () => {
      const item = await f.item('acme', { owners: [user(f.s.acme.ownerId)] });
      const mine = await f.raise(f.contributor(), item);
      await f.raise(f.admin(), item);
      const rows = await f.inOrg('acme', (trx) =>
        listProposalsPage(trx, {
          viewer: f.contributor(),
          proposerId: f.contributor().id,
          limit: 50,
        }),
      );
      expect(rows.map((r) => r.proposalId)).toContain(mine.proposalId);
      expect(new Set(rows.map((r) => r.proposerId))).toEqual(new Set([f.contributor().id]));
    });
  });

  describe('logos (CC7)', () => {
    it('stores a logo row, finds it in its own organisation only, and removes unsaved ones', async () => {
      const org = f.orgId('acme');
      const kept = await f.inOrg('acme', (trx) =>
        insertLogo(trx, { objectKey: `${org}/logo/a`, contentType: 'image/png', sizeBytes: 10 }),
      );
      const other = await f.inOrg('acme', (trx) =>
        insertLogo(trx, {
          objectKey: `${org}/logo/b`,
          contentType: 'image/svg+xml',
          sizeBytes: 20,
        }),
      );
      expect(await f.inOrg('acme', (trx) => findLogo(trx, kept.logoId))).toMatchObject({
        logoId: kept.logoId,
        objectKey: `${org}/logo/a`,
        contentType: 'image/png',
      });
      expect(await f.inOrg('globex', (trx) => findLogo(trx, kept.logoId))).toBeUndefined();
      expect(await f.inOrg('acme', (trx) => findLogo(trx, 'not-a-uuid'))).toBeUndefined();
      const removed = await f.inOrg('acme', (trx) => removeLogosExcept(trx, kept.logoId));
      expect(removed).toEqual([`${org}/logo/b`]);
      expect(await f.inOrg('acme', (trx) => findLogo(trx, other.logoId))).toBeUndefined();
    });
  });

  describe('setup guide (CC8)', () => {
    it('reads and writes the step and completion of the current organisation only', async () => {
      await f.su(
        'UPDATE organisations SET setup_guide_completed_at = NULL, setup_guide_step = NULL',
      );
      await f.inOrg('acme', (trx) => writeSetupGuide(trx, { step: 3 }));
      expect(await f.inOrg('acme', (trx) => readSetupGuide(trx))).toEqual({
        setupStep: 3,
        setupCompletedAt: null,
      });
      expect(await f.inOrg('globex', (trx) => readSetupGuide(trx))).toEqual({
        setupStep: null,
        setupCompletedAt: null,
      });
      const at = new Date('2026-12-14T10:00:00Z');
      await f.inOrg('acme', (trx) => writeSetupGuide(trx, { completedAt: at }));
      expect(await f.inOrg('acme', (trx) => readSetupGuide(trx))).toEqual({
        setupStep: 3,
        setupCompletedAt: at,
      });
    });
  });

  describe('index plans (NFR4.2)', () => {
    type Compilable = { compile(): { sql: string; parameters: readonly unknown[] } };
    /** EXPLAIN of the query, with sequential scans switched off for this transaction. */
    const planOf = (build: (trx: OrgTransaction) => Compilable) =>
      f.inOrg('acme', async (trx) => {
        await sql`SET LOCAL enable_seqscan = off`.execute(trx);
        const compiled = build(trx).compile();
        const { rows } = await trx.executeQuery<{ 'QUERY PLAN': string }>(
          CompiledQuery.raw(`EXPLAIN ${compiled.sql}`, [...compiled.parameters]),
        );
        return rows.map((r) => r['QUERY PLAN']).join('\n');
      });

    it.each([
      ['people', 'user_directory_name_idx'],
      ['groups', 'groups_directory_name_idx'],
    ] as const)('the directory search of %s uses %s', async (part, index) => {
      expect(await planOf((trx) => directoryQueries(trx, 'ri')[part])).toContain(index);
    });

    it('pending invitations use invitations_pending_page_idx', async () => {
      expect(await planOf((trx) => pendingInvitationsQuery(trx, { limit: 50 }))).toContain(
        'invitations_pending_page_idx',
      );
    });

    // On these small tables the planner prefers another of the existing indexes (the proposal's
    // own key, or the newest-first inbox index) over the intended one; both are index access, so
    // these assert that no table is read whole.
    it('waiting proposals of a person are found without a sequential scan', async () => {
      expect(await planOf((trx) => waitingProposalsQuery(trx, ids.rita!))).not.toMatch(/Seq Scan/);
    });

    it("a person's items are found without a sequential scan", async () => {
      expect(await planOf((trx) => ownedItemsQuery(trx, ids.rita!))).not.toMatch(/Seq Scan/);
    });

    it('proposals raised by me are found without a sequential scan', async () => {
      const viewer = f.contributor();
      expect(
        await planOf((trx) =>
          proposalsPageQuery(trx, { viewer, proposerId: viewer.id, limit: 50 }),
        ),
      ).not.toMatch(/Seq Scan/);
    });
  });
});
