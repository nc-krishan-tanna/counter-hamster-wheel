import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import type { Assessment, AssessmentRequest } from '../../src/impact-assessment/index.ts';
import { DeferError } from '../../src/jobs/runner.ts';
import type { Job } from '../../src/jobs/job-queue.ts';
import { createAssessJob } from '../../src/proposals/assess-job.ts';
import { getProposal, setProposalStatus } from '../../src/repo/proposals.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 24: BR4.1, NFR10.3, NFR10.4: assess a revision in a job, store it only if still current. */
describe('proposal.reassess job', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const complete = (r: AssessmentRequest): Assessment => ({
    status: 'complete',
    riskLevel: 'low',
    reasons: ['small'],
    directlyAffected: [],
    oneLinkFurther: [],
    contradictions: [],
    assessedAt: new Date(),
    subjectRevision: r.subjectRevision,
  });
  const unavailable = (): Assessment => ({
    status: 'contradiction-check-unavailable',
    reasons: [],
    directlyAffected: [],
    oneLinkFurther: [],
    contradictions: [],
    assessedAt: new Date(),
  });
  const jobFor = (proposalId: string, revision: number, createdAt = new Date()): Job => ({
    jobId: 'proposal.reassess/1',
    organisationId: f.orgId('acme'),
    type: 'proposal.reassess',
    version: 1,
    payload: { proposalId, revision },
    attempts: 1,
    maxAttempts: 3,
    createdAt,
    runAfter: createdAt,
  });
  const current = (id: string) =>
    withOrganisation(f.db, f.orgId('acme'), async (trx) => (await getProposal(trx, id))!);
  const raised = async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    return { item, p: await f.raise(f.contributor(), item, { title: 'Assess me' }) };
  };

  it('stores the assessment with its revision, and a repeat changes nothing', async () => {
    const { item, p } = await raised();
    const seen: AssessmentRequest[] = [];
    const results: string[] = [];
    const handler = createAssessJob({
      db: f.db,
      assess: async (r) => (seen.push(r), complete(r)),
      onResult: (x) => results.push(x),
    });
    await handler(jobFor(p.proposalId, 1));
    await handler(jobFor(p.proposalId, 1));
    const now = await current(p.proposalId);
    expect(results).toEqual(['stored', 'stored']);
    expect(now.assessmentRevision).toBe(1);
    expect(now.assessment).toMatchObject({ status: 'complete', riskLevel: 'low' });
    expect(seen[0]).toMatchObject({
      organisationId: f.orgId('acme'),
      subject: 'proposal',
      subjectId: p.proposalId,
      subjectRevision: 1,
      actorRole: 'contributor',
      changes: [{ action: 'update', itemId: item.itemId, title: 'Assess me' }],
    });
  });

  it('NFR10.3: a result for an older revision, or for a proposal that is final, is dropped', async () => {
    const { p } = await raised();
    const handler = createAssessJob({ db: f.db, assess: async (r) => complete(r) });
    await handler(jobFor(p.proposalId, 7));
    expect((await current(p.proposalId)).assessment).toBeNull();
    await withOrganisation(f.db, f.orgId('acme'), (trx) =>
      setProposalStatus(trx, p.proposalId, 'withdrawn'),
    );
    await handler(jobFor(p.proposalId, 1));
    expect((await current(p.proposalId)).assessment).toBeNull();
  });

  it('NFR10.4: an unavailable check is deferred 5 minutes, 30 minutes and 3 hours, then stored as unavailable', async () => {
    const { p } = await raised();
    const created = new Date('2026-01-01T10:00:00Z');
    const at = (minutes: number) =>
      createAssessJob({
        db: f.db,
        assess: async () => unavailable(),
        now: () => new Date(created.getTime() + minutes * 60_000),
      });
    const deferred = async (minutes: number) => {
      try {
        await at(minutes)(jobFor(p.proposalId, 1, created));
      } catch (e) {
        if (e instanceof DeferError) return (e.until.getTime() - created.getTime()) / 60_000;
        throw e;
      }
      return null;
    };
    expect(await deferred(0)).toBe(5);
    expect(await deferred(6)).toBe(35);
    expect(await deferred(40)).toBe(215);
    expect(await deferred(220)).toBeNull();
    const now = await current(p.proposalId);
    expect(now.assessment).toMatchObject({ status: 'contradiction-check-unavailable' });
    expect(now.assessmentRevision).toBe(1);
  });

  it('a re-assess request needs no assessment, and a missing proposal is not an error', async () => {
    const seen: unknown[] = [];
    const handler = createAssessJob({ db: f.db, assess: async (r) => (seen.push(r), complete(r)) });
    await handler(jobFor('00000000-0000-4000-8000-000000000000', 1));
    expect(seen).toEqual([]);
  });
});
