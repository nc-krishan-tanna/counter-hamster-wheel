import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { propose, proposeInTransaction, type ProposalInput } from '../../src/domain/propose.ts';
import type { OrgTransaction } from '../../src/db/with-organisation.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { listParties } from '../../src/proposals/repo.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 15: AC2.1.x, AC2.2.x, AC2.11.x with BR1.1 to BR1.5, BR4.1 and the assessment job's publication. */
describe('raising a proposal', () => {
  let f: U6Fixture;
  const jobs: { type: string; payload: object; key?: string; trx: OrgTransaction }[] = [];
  const queue = {
    enqueue: async (
      trx: OrgTransaction,
      type: string,
      payload: object,
      o?: { idempotencyKey?: string },
    ) => {
      jobs.push({ type, payload, key: o?.idempotencyKey, trx });
      return `${type}/1`;
    },
  };
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const raiseInput = (
    itemId: string,
    versionId: string,
    changes: ProposalInput['changes'] = { title: 'New title' },
  ): ProposalInput => ({
    kind: 'change',
    itemId,
    baseVersionId: versionId,
    reason: 'Because',
    changes,
  });
  const submit = (who: Principal, input: ProposalInput, over: Record<string, unknown> = {}) =>
    propose(f.db, who, input, { idempotencyKey: randomUUID(), channel: 'web', queue, ...over });
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof ProblemError) return e;
      throw e;
    }
    throw new Error('expected a refusal');
  };

  it('AC2.2.3: a Reader is refused; a Contributor and a service account may raise', async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const reader = await f.person('Reader');
    expect((await refusal(submit(reader, raiseInput(item.itemId, item.versionId)))).code).toBe(
      'forbidden',
    );
    expect((await submit(f.contributor(), raiseInput(item.itemId, item.versionId))).status).toBe(
      'open',
    );
    const agent = await submit(f.agent(), raiseInput(item.itemId, item.versionId));
    expect(agent).toMatchObject({ origin: 'ai-agent', proposerKind: 'service-account' });
  });

  it('AC2.1.2, AC2.2.2: names each problem, keeps nothing half-saved', async () => {
    const before = (await f.su('SELECT count(*)::int AS n FROM proposals')).rows[0]!.n;
    const problem = await refusal(
      submit(f.contributor(), {
        kind: 'create',
        reason: ' ',
        changes: { title: '', content: 'kept text' },
      }),
    );
    expect(problem.code).toBe('validation-failed');
    expect(problem.errors.map((e) => e.field).sort()).toEqual(['reason', 'title', 'type']);
    expect((await f.su('SELECT count(*)::int AS n FROM proposals')).rows[0]!.n).toBe(before);
  });

  it('AC2.1.1: stores revision 1, status open, origin and proposer; items are untouched; assessment is not there yet', async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const p = await submit(f.contributor(), raiseInput(item.itemId, item.versionId));
    expect(p).toMatchObject({
      status: 'open',
      revision: 1,
      assessment: null,
      origin: 'person',
      proposerId: f.contributor().id,
    });
    expect((await f.current(item.itemId)).versionId).toBe(item.versionId);
  });

  it('works the parties out in the same transaction', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id)] });
    const p = await submit(f.contributor(), raiseInput(item.itemId, item.versionId));
    const parties = await f.inOrg('acme', (trx) => listParties(trx, p.proposalId, 1));
    expect(parties.map((x) => x.ownerRef).sort()).toEqual([a.id, b.id].sort());
  });

  it('FR3.2: maps the contract origins to the stored ones', async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const stored = async (
      origin: 'web' | 'conversation' | 'tool' | 'extraction' | 'agent',
      who: Principal,
    ) =>
      (
        await submit(who, raiseInput(item.itemId, item.versionId, { title: `T ${origin}` }), {
          origin,
        })
      ).origin;
    expect(await stored('web', f.contributor())).toBe('person');
    expect(await stored('conversation', f.contributor())).toBe('person');
    expect(await stored('tool', f.agent())).toBe('ai-agent');
    expect(await stored('agent', f.agent())).toBe('ai-agent');
    expect(await stored('extraction', f.agent())).toBe('extraction');
  });

  it('BR1.5: a create with no owners is open, and its one party is the Approver and Admin pool', async () => {
    const p = await submit(f.contributor(), {
      kind: 'create',
      reason: 'Nobody knows who owns this',
      changes: { title: 'Orphan rule', type: 'process', content: 'Text' },
    });
    expect(p.status).toBe('open');
    const parties = await f.inOrg('acme', (trx) => listParties(trx, p.proposalId, 1));
    expect(parties).toMatchObject([{ ownerKind: 'pool' }]);
  });

  it('publishes proposal.reassess in the same transaction under the key <proposalId>:<revision>', async () => {
    jobs.length = 0;
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const p = await submit(f.contributor(), raiseInput(item.itemId, item.versionId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      type: 'proposal.reassess',
      payload: { proposalId: p.proposalId, revision: 1 },
      key: `${p.proposalId}:1`,
    });
    // A repeat of the same request enqueues nothing more.
    jobs.length = 0;
    const key = randomUUID();
    const first = await submit(
      f.contributor(),
      raiseInput(item.itemId, item.versionId, { title: 'Again' }),
      { idempotencyKey: key },
    );
    const second = await submit(
      f.contributor(),
      raiseInput(item.itemId, item.versionId, { title: 'Again' }),
      { idempotencyKey: key },
    );
    expect(second.proposalId).toBe(first.proposalId);
    expect(jobs).toHaveLength(1);
  });

  it('NFR5.4: the same key with another request is a conflict', async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const key = randomUUID();
    await submit(f.contributor(), raiseInput(item.itemId, item.versionId, { title: 'One' }), {
      idempotencyKey: key,
    });
    expect(
      (
        await refusal(
          submit(f.contributor(), raiseInput(item.itemId, item.versionId, { title: 'Two' }), {
            idempotencyKey: key,
          }),
        )
      ).code,
    ).toBe('conflict');
  });

  it('BR4.1: a conversion that brings its own assessment stores it for revision 1 and enqueues nothing', async () => {
    jobs.length = 0;
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const assessment = {
      status: 'complete',
      riskLevel: 'low',
      reasons: [],
      directlyAffected: [],
      oneLinkFurther: [],
      contradictions: [],
    };
    const p = await withOrganisation(f.db, f.contributor().organisationId, (trx) =>
      proposeInTransaction(trx, f.contributor(), raiseInput(item.itemId, item.versionId), {
        idempotencyKey: randomUUID(),
        channel: 'web',
        queue,
        assessment: assessment as never,
      }),
    );
    expect(p.assessment).toMatchObject({ riskLevel: 'low' });
    expect(p.assessmentRevision).toBe(1);
    expect(jobs).toHaveLength(0);
  });

  it('AC2.11.1: an agent proposal changes nothing live until a person approves', async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)], title: 'Before' });
    await submit(f.agent(), raiseInput(item.itemId, item.versionId, { title: 'Agent idea' }));
    const now = await f.inOrg('acme', async (trx) =>
      (
        await trx
          .selectFrom('item_versions')
          .select('title')
          .where('item_id', '=', item.itemId)
          .execute()
      ).map((v) => v.title),
    );
    expect(now).toEqual(['Before']);
  });
});
