/**
 * The `proposal.reassess` job (BR4.1, NFR10.3, NFR10.4): assess one revision of a proposal with U5
 * and store the result beside it. The model call runs outside any transaction; storing is a
 * conditional update, so a result for an older revision or a finished proposal is dropped. An
 * unavailable contradiction check is retried later (5 minutes, 30 minutes, 3 hours after the job
 * was made); after that the "unavailable" result is stored so the approver is not left waiting.
 */
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { Assessment, AssessmentRequest, ProposedChange } from '../impact-assessment/index.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import type { Job } from '../jobs/job-queue.ts';
import { DeferError } from '../jobs/runner.ts';
import { getProposal, storeAssessment, type ProposalRow } from '../repo/proposals.ts';

/** Cumulative waits since the job was made: 5 minutes, then 30 more, then 3 hours more. */
const BACKOFF_MS = [5 * 60_000, 35 * 60_000, (3 * 60 + 35) * 60_000];

export interface AssessJobDeps {
  db: Db;
  assess: (request: AssessmentRequest) => Promise<Assessment>;
  now?: () => Date;
  /** Called with the outcome: stored, dropped, deferred or gave-up (metrics). */
  onResult?: (result: 'stored' | 'dropped' | 'deferred' | 'unavailable') => void;
}

const ASSESSABLE = ['open', 'changes-requested', 'out-of-date'];

export function createAssessJob(deps: AssessJobDeps) {
  const now = deps.now ?? (() => new Date());

  async function request(job: Job, proposal: ProposalRow): Promise<AssessmentRequest | undefined> {
    return withOrganisation(deps.db, job.organisationId, async (trx) => {
      const c = proposal.changes;
      let typeKey = c.type ?? '';
      if (proposal.kind !== 'create') {
        const [item] = await KnowledgeGraphReader.items(trx, [proposal.itemId]);
        typeKey = item?.type ?? typeKey;
      }
      const link = (l: { toItemId: string }) => l.toItemId;
      const changes: ProposedChange[] =
        proposal.kind === 'create'
          ? [
              {
                action: 'create',
                typeKey,
                title: c.title,
                content: c.content,
                links: (c.addLinks ?? []).map(link),
              },
            ]
          : proposal.kind === 'change'
            ? [
                {
                  action: 'update',
                  itemId: proposal.itemId,
                  typeKey,
                  title: c.title,
                  content: c.content,
                },
              ]
            : proposal.kind === 'add-link'
              ? [
                  {
                    action: 'link',
                    itemId: proposal.itemId,
                    typeKey,
                    links: (c.addLinks ?? []).map(link),
                  },
                ]
              : [
                  {
                    action: 'unlink',
                    itemId: proposal.itemId,
                    typeKey,
                    links: (c.removeLinks ?? []).map(link),
                  },
                ];
      let actorRole: AssessmentRequest['actorRole'] = 'contributor';
      if (proposal.proposerKind === 'user') {
        const u = await trx
          .selectFrom('user')
          .select('role')
          .where('id', '=', proposal.proposerId)
          .executeTakeFirst();
        const role = (u?.role ?? '').toLowerCase();
        if (role === 'reader' || role === 'approver' || role === 'admin') actorRole = role;
      }
      return {
        organisationId: job.organisationId,
        subject: 'proposal',
        subjectId: proposal.proposalId,
        subjectRevision: proposal.revision,
        actorRole,
        changes: changes.map((x) => JSON.parse(JSON.stringify(x)) as ProposedChange),
      };
    });
  }

  const store = (job: Job, proposalId: string, revision: number, assessment: Assessment) =>
    withOrganisation(deps.db, job.organisationId, (trx) =>
      storeAssessment(trx, proposalId, revision, JSON.parse(JSON.stringify(assessment))),
    );

  return async function handle(job: Job): Promise<void> {
    const { proposalId, revision } = job.payload as { proposalId: string; revision: number };
    const proposal = await withOrganisation(deps.db, job.organisationId, (trx) =>
      getProposal(trx, proposalId),
    );
    // Gone, final, a re-assess request (it applies nothing), or already moved on: nothing to do.
    if (
      !proposal ||
      proposal.kind === 'reassess' ||
      proposal.revision !== revision ||
      !ASSESSABLE.includes(proposal.status)
    ) {
      deps.onResult?.('dropped');
      return;
    }
    const req = await request(job, proposal);
    if (!req) return;
    const assessment = await deps.assess(req);
    if (assessment.status === 'contradiction-check-unavailable') {
      const age = now().getTime() - job.createdAt.getTime();
      const wait = BACKOFF_MS.find((limit) => age < limit);
      if (wait !== undefined) {
        deps.onResult?.('deferred');
        throw new DeferError(new Date(job.createdAt.getTime() + wait), 'assessment-unavailable');
      }
      deps.onResult?.('unavailable');
    }
    // Stored first: `onResult?.(...)` would not evaluate its argument when no callback is given.
    const stored = await store(job, proposalId, revision, assessment);
    deps.onResult?.(stored ? 'stored' : 'dropped');
  };
}
