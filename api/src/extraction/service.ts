/**
 * U9 extraction service (functional spec WF1 to WF7; reliability design): what api does for the
 * worker's internal routes, the Admin's settings and status, the U6 apply hook and the hourly
 * backlog check. Every call runs in the organisation's row-level-security transaction.
 */
import type { ExtractionQueue, ExtractionTrigger, ProposalChanges } from '@ce/db/schema';
import { sql } from 'kysely';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { Notify } from '../deps.ts';
import { ProblemError } from '../domain/errors.ts';
import { activeAdminIds } from '../identity/index.ts';
import { backfillPriority, CONTENT_BACKFILL, CONTENT_CHANGED } from '../jobs/content-queues.ts';
import type { Job, JobQueue } from '../jobs/job-queue.ts';
import { lockProposal } from '../repo/proposals.ts';
import { deferLabel, type ExtractionMetrics } from './metrics.ts';
import * as repo from './repo.ts';
import { exactMatch, isWaiting, ownerFor, reRaiseDue, type ExactMatch } from './rules.ts';

export const BACKLOG_CHECK = 'extraction.backlog-check';
/** Reliability design: a run reading with no heartbeat for this long has lost its job. */
export const STUCK_MINUTES = 15;
/** BR2.3: Admins are told when the oldest waiting run is older than this. */
export const WAITING_NOTICE_HOURS = 24;
/** SD2: usage rows kept for the Settings view. */
export const USAGE_KEEP_DAYS = 35;
const BACKLOG_BATCH = 500;

export interface ExtractionDeps {
  db: Db;
  queue: Pick<JobQueue, 'enqueue'>;
  notify: Notify;
  metrics?: ExtractionMetrics;
  now?: () => Date;
}

export interface OpenRunBody {
  sourceDocumentId: string;
  contentHash: string;
  changedAt: Date;
  queue: ExtractionQueue;
  trigger: ExtractionTrigger | null;
  jobCreatedAt: Date;
}

export interface SightBody {
  subjectKind: 'item' | 'proposal';
  subjectId: string;
  excerpt: string | null;
}

export type SightAnswer =
  | {
      outcome: 'sighted-item' | 'sighted-open-proposal' | 'sighted-rejected-proposal';
      subjectId: string;
    }
  | { outcome: 'raise' }
  | {
      outcome: 're-raise';
      reRaisedFrom: string;
      kind: string;
      itemId: string;
      changes: Omit<ProposalChanges, 'sources'>;
      sources: { title: string; url?: string; excerpt?: string }[];
    };

/** The UTC day of `d`, `YYYY-MM-DD`. */
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/** SD3: the next 00:00 UTC after `d`. */
export const nextUtcMidnight = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));

/**
 * BR7.4 (reliability design, Approval hook): inside U6's apply transaction, an approved extracted
 * proposal's own sources (its statements' documents) and its sightings become sightings on the
 * item, and the item's strength is recomputed. An error rolls the approval back.
 */
export async function onProposalApplied(trx: OrgTransaction, proposalId: string, itemId: string) {
  const own = await trx
    .selectFrom('extraction_statements as s')
    .innerJoin('extraction_runs as r', 'r.run_id', 's.run_id')
    .select([
      'r.source_document_id as sourceDocumentId',
      's.statement_id as statementId',
      's.excerpt',
    ])
    .where('s.proposal_id', '=', proposalId)
    .execute();
  const seen = await trx
    .selectFrom('sightings')
    .select(['source_document_id as sourceDocumentId', 'statement_id as statementId', 'excerpt'])
    .where('subject_kind', '=', 'proposal')
    .where('subject_id', '=', proposalId)
    .execute();
  for (const s of [...own, ...seen])
    await repo.addSighting(trx, {
      subjectKind: 'item',
      subjectId: itemId,
      sourceDocumentId: s.sourceDocumentId,
      statementId: s.statementId,
      excerpt: s.excerpt,
      afterRejection: false,
    });
}

export function createExtraction(d: ExtractionDeps) {
  const now = d.now ?? (() => new Date());
  const inOrg = <T>(org: string, fn: (trx: OrgTransaction) => Promise<T>) =>
    withOrganisation(d.db, org, fn);
  /** NFR13.8: waiting runs per organisation, summed into the unlabelled-by-organisation gauges. */
  const waitingByOrg = new Map<string, Map<string, { count: number; oldestSeconds: number }>>();

  function observe(run: repo.RunRow, outcome: string, at: Date) {
    const m = d.metrics;
    if (!m) return;
    const queue = run.queue === 'backfill' ? 'backfill' : 'everyday';
    const path = run.everDeferred ? 'deferred' : 'direct';
    const trigger = run.trigger === 'push' ? 'push' : 'scheduled';
    const endToEnd = Math.max(0, (at.getTime() - run.changedAt.getTime()) / 1000);
    const inUnit = Math.max(0, (at.getTime() - run.queuedAt.getTime()) / 1000);
    m.endToEnd.observe({ outcome, queue, path, trigger }, endToEnd);
    m.inUnit.observe({ outcome, queue, path }, inUnit);
    if (queue === 'everyday' && path === 'direct') {
      m.sloInUnit.observe(inUnit);
      if (trigger === 'push') m.sloEndToEnd.observe(endToEnd);
    }
  }

  async function documentOf(trx: OrgTransaction, sourceDocumentId: string) {
    const doc = await trx
      .selectFrom('source_documents')
      .select(['title', 'url', 'author', 'connection_id as connectionId'])
      .where('source_document_id', '=', sourceDocumentId)
      .executeTakeFirst();
    if (!doc) throw new ProblemError('not-found');
    return doc;
  }

  /** BR6.5: the author's user id when the author is an active member with that verified email. */
  async function ownerOf(trx: OrgTransaction, author: string | null) {
    if (!author?.trim()) return null;
    const members = await trx
      .selectFrom('user')
      .select(['id as userId', 'email', 'emailVerified', 'status'])
      .where(sql<boolean>`lower(email) = lower(${author.trim()})`)
      .execute();
    return (
      ownerFor(
        author,
        members.map((m) => ({ ...m, active: m.status === 'active' })),
      ) ?? null
    );
  }

  async function requireReading(trx: OrgTransaction, runId: string) {
    const run = await repo.requireRun(trx, runId);
    if (run.status !== 'reading') throw new ProblemError('extraction-conflict');
    await repo.assertLease(trx, runId);
    return run;
  }

  async function resend(trx: OrgTransaction, run: repo.RunRow) {
    const doc = await documentOf(trx, run.sourceDocumentId);
    const resumeCount = run.resumeCount + 1;
    await trx
      .updateTable('extraction_runs')
      .set({ status: 'waiting', resume_count: resumeCount })
      .where('run_id', '=', run.runId)
      .execute();
    await trx
      .updateTable('extraction_documents')
      .set({ locked_by_run_id: null, locked_until: null })
      .where('locked_by_run_id', '=', run.runId)
      .execute();
    const backfill = run.queue === 'backfill';
    await d.queue.enqueue(
      trx,
      backfill ? CONTENT_BACKFILL : CONTENT_CHANGED,
      {
        sourceDocumentId: run.sourceDocumentId,
        connectionId: doc.connectionId,
        contentHash: run.contentHash,
        changedAt: run.changedAt.toISOString(),
        ...(run.trigger ? { trigger: run.trigger } : {}),
      },
      {
        // Reliability design: the C3 key would answer the old job, so each resume has its own.
        idempotencyKey: `${run.sourceDocumentId}:${run.contentHash}:resume-${resumeCount}`,
        ...(backfill ? { priority: backfillPriority(run.changedAt) } : {}),
      },
    );
  }

  /** A job for this run that pg-boss will still run (queued, deferred, retrying or running). */
  async function liveJob(trx: OrgTransaction, organisationId: string, run: repo.RunRow) {
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM pgboss.job
       WHERE name IN (${CONTENT_CHANGED}, ${CONTENT_BACKFILL})
         AND state IN ('created', 'retry', 'active')
         AND data->>'organisationId' = ${organisationId}
         AND data->'payload'->>'sourceDocumentId' = ${run.sourceDocumentId}
         AND data->'payload'->>'contentHash' = ${run.contentHash}
    `.execute(trx);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** SD4: the Admin's daily passage cap. */
  async function settings(organisationId: string) {
    return inOrg(organisationId, async (trx) => {
      const cap = await repo.getCap(trx);
      return {
        dailyPassageCap: cap.dailyPassageCap,
        updatedBy: cap.updatedBy,
        updatedAt: cap.updatedAt ? cap.updatedAt.toISOString() : null,
      };
    });
  }

  return {
    /** WF1 step 2: open, find or restart the run; the document's title, url and owner (BR6.5). */
    async openRun(organisationId: string, body: OpenRunBody) {
      return inOrg(organisationId, async (trx) => {
        const opened = await repo.openRun(trx, body);
        if (!opened) throw new ProblemError('not-found');
        const doc = await documentOf(trx, body.sourceDocumentId);
        const run = await repo.requireRun(trx, opened.runId);
        return {
          ...opened,
          // WF3: the worker spaces its retries by how long the run has waited.
          waitingSince: run.waitingSince,
          document: { title: doc.title, url: doc.url, ownerUserId: await ownerOf(trx, doc.author) },
        };
      });
    },

    /** NFR10.2 `claim`; counts a run's first start (observability design). */
    async claim(organisationId: string, runId: string) {
      const result = await inOrg(organisationId, async (trx) => {
        const claimed = await repo.claim(trx, runId);
        const run = claimed.outcome === 'claimed' ? await repo.getRun(trx, runId) : undefined;
        return { claimed, queue: run?.queue };
      });
      if (result.claimed.outcome === 'claimed' && result.claimed.first)
        d.metrics?.started.inc({ queue: result.queue === 'backfill' ? 'backfill' : 'everyday' });
      return result.claimed;
    },

    async renew(organisationId: string, runId: string) {
      return inOrg(organisationId, async (trx) => {
        await repo.requireRun(trx, runId);
        if (!(await repo.renew(trx, runId))) throw new ProblemError('lease-lost');
        return { renewed: true };
      });
    },

    /** BR1.2: the document's passage hashes already read. */
    async readPassages(organisationId: string, sourceDocumentId: string) {
      return inOrg(organisationId, async (trx) => {
        await documentOf(trx, sourceDocumentId);
        return { passageHashes: await repo.readPassages(trx, sourceDocumentId) };
      });
    },

    /** SD2: reserves today's allowance for a batch; `granted: 0` means wait until `retryAt` (SD3). */
    async reserve(
      organisationId: string,
      runId: string,
      body: { batchIndex: number; size: number },
    ) {
      const at = now();
      return inOrg(organisationId, async (trx) => {
        const run = await requireReading(trx, runId);
        const { dailyPassageCap } = await repo.getCap(trx);
        const granted = await repo.reserve(trx, {
          runId,
          batchIndex: body.batchIndex,
          size: body.size,
          cap: dailyPassageCap,
          day: utcDay(at),
        });
        if (granted > 0 && run.reservedBatch !== body.batchIndex)
          d.metrics?.passagesRead.inc(granted);
        return { granted, retryAt: nextUtcMidnight(at).toISOString() };
      });
    },

    /** WF3, WF4: back to waiting with the reason, or one attempt used for an invalid reply. */
    async pause(organisationId: string, runId: string, body: repo.PauseInput) {
      const at = now();
      const result = await inOrg(organisationId, async (trx) => {
        if (body.reason !== 'invalid-output') await repo.giveBack(trx, runId, utcDay(at));
        return repo.pause(trx, runId, body);
      });
      if (result.firstDeferral) d.metrics?.deferred.inc({ reason: deferLabel(body.reason) });
      if (result.run.status === 'failed') d.metrics?.runs.inc({ end: 'failed' });
      return { status: result.run.status, attempts: result.run.attempts };
    },

    /** WF1 step 7.4: one batch's statements, read passages and checkpoint, in one transaction. */
    async recordBatch(organisationId: string, runId: string, batch: repo.BatchRecord) {
      const at = now();
      const { result, run } = await inOrg(organisationId, async (trx) => {
        const before = await repo.requireRun(trx, runId);
        const recorded = await repo.recordBatch(trx, runId, batch);
        const fresh = recorded.batchesDone > before.batchesDone;
        return { result: recorded, run: fresh ? before : undefined };
      });
      if (run)
        for (const s of batch.statements) {
          d.metrics?.statements.inc({ confidence: s.confidence, outcome: s.outcome });
          if (s.outcome !== 'dropped-low-confidence' && s.outcome !== 'failed')
            observe(run, s.outcome, at);
        }
      return result;
    },

    /** WF2 act (BR5.1 to BR5.3, BR6.7): the matched subject gains this run's source. */
    async sight(organisationId: string, runId: string, body: SightBody): Promise<SightAnswer> {
      return inOrg(organisationId, async (trx) => {
        const run = await requireReading(trx, runId);
        const sighting = {
          sourceDocumentId: run.sourceDocumentId,
          statementId: null,
          excerpt: body.excerpt,
        };
        if (body.subjectKind === 'item') {
          const item = await trx
            .selectFrom('items')
            .select('item_id')
            .where('item_id', '=', body.subjectId)
            .executeTakeFirst();
          if (!item) throw new ProblemError('not-found');
          await repo.addSighting(trx, {
            ...sighting,
            subjectKind: 'item',
            subjectId: body.subjectId,
            afterRejection: false,
          });
          return { outcome: 'sighted-item', subjectId: body.subjectId };
        }
        const p = await lockProposal(trx, body.subjectId);
        if (!p) throw new ProblemError('not-found');
        if (p.origin !== 'extraction') throw new ProblemError('extraction-conflict');
        if (isWaiting(p.status)) {
          await repo.addSighting(trx, {
            ...sighting,
            subjectKind: 'proposal',
            subjectId: p.proposalId,
            afterRejection: false,
          });
          return { outcome: 'sighted-open-proposal', subjectId: p.proposalId };
        }
        if (p.status === 'approved') {
          await repo.addSighting(trx, {
            ...sighting,
            subjectKind: 'item',
            subjectId: p.itemId,
            afterRejection: false,
          });
          return { outcome: 'sighted-item', subjectId: p.itemId };
        }
        if (p.status !== 'rejected') return { outcome: 'raise' };
        const { afterRejectionSources } = await repo.addSighting(trx, {
          ...sighting,
          subjectKind: 'proposal',
          subjectId: p.proposalId,
          afterRejection: true,
        });
        if (!reRaiseDue(afterRejectionSources))
          return { outcome: 'sighted-rejected-proposal', subjectId: p.proposalId };
        const sources = (await repo.sightingsOf(trx, 'proposal', p.proposalId))
          .filter((s) => s.afterRejection)
          .map((s) => ({
            title: s.title.slice(0, 200),
            ...(s.url ? { url: s.url } : {}),
            ...(s.excerpt ? { excerpt: s.excerpt } : {}),
          }));
        const { sources: _sources, ...changes } = p.changes;
        void _sources;
        return {
          outcome: 're-raise',
          reRaisedFrom: p.proposalId,
          kind: p.kind,
          itemId: p.itemId,
          changes,
          sources,
        };
      });
    },

    /** BR4.2, PD3: the exact match for a fingerprint, else the 10 nearest extracted proposals. */
    async nearby(
      organisationId: string,
      q: { target: string | 'new'; fingerprint?: string },
    ): Promise<{ exact: ExactMatch | null; proposals: repo.NearbyProposal[] }> {
      return inOrg(organisationId, async (trx) => {
        const exact = q.fingerprint
          ? exactMatch(await repo.byFingerprint(trx, q.fingerprint))
          : undefined;
        if (exact) return { exact, proposals: [] };
        return { exact: null, proposals: await repo.nearby(trx, q.target) };
      });
    },

    /** WF1 steps 10 and 11: ends the run; the worker releases the text afterwards. */
    async finish(organisationId: string, runId: string, end: repo.RunEnd) {
      const at = now();
      const run = await inOrg(organisationId, async (trx) => {
        if (end !== 'done') await repo.giveBack(trx, runId, utcDay(at));
        return repo.finish(trx, runId, end);
      });
      d.metrics?.runs.inc({ end });
      return { status: run.status };
    },

    async status(organisationId: string) {
      return inOrg(organisationId, async (trx) => {
        const s = await repo.status(trx, utcDay(now()));
        const { dailyPassageCap } = await repo.getCap(trx);
        const oldest = s.oldestWaitingSince;
        return {
          waiting: s.waiting.map((w) => ({ reason: w.reason ?? 'queued', count: w.count })),
          oldestWaitingSince: oldest ? oldest.toISOString() : null,
          waitingOverDay:
            oldest !== null &&
            now().getTime() - oldest.getTime() > WAITING_NOTICE_HOURS * 3_600_000,
          backfillLeft: s.backfillLeft,
          passagesToday: s.passagesToday,
          dailyPassageCap,
        };
      });
    },

    settings,

    async saveSettings(organisationId: string, userId: string, dailyPassageCap: number) {
      await inOrg(organisationId, (trx) => repo.saveCap(trx, dailyPassageCap, userId));
      return settings(organisationId);
    },

    /**
     * Reliability design, Hourly backlog check (BR2.3): stuck and unqueued runs are sent again,
     * Admins hear of content waiting over a day, and old usage rows go.
     */
    async backlogCheck(job: Job) {
      const organisationId = job.organisationId;
      const recovered = await inOrg(organisationId, async (trx) => {
        let count = 0;
        const stuck = await trx
          .selectFrom('extraction_runs')
          .select('run_id')
          .where('status', '=', 'reading')
          .where('heartbeat_at', '<', sql<Date>`now() - make_interval(mins => ${STUCK_MINUTES})`)
          .limit(BACKLOG_BATCH)
          .execute();
        const waiting = await trx
          .selectFrom('extraction_runs')
          .select('run_id')
          .where('status', '=', 'waiting')
          .orderBy('waiting_since')
          .limit(BACKLOG_BATCH)
          .execute();
        for (const { run_id } of [...stuck, ...waiting]) {
          const run = await repo.requireRun(trx, run_id);
          if (await liveJob(trx, organisationId, run)) continue;
          await resend(trx, run);
          if (run.status === 'reading') count += 1;
        }
        const oldest = await trx
          .selectFrom('extraction_runs')
          .select(['source_document_id', 'waiting_since'])
          .where('status', '=', 'waiting')
          .where(
            'waiting_since',
            '<',
            sql<Date>`now() - make_interval(hours => ${WAITING_NOTICE_HOURS})`,
          )
          .orderBy('waiting_since')
          .limit(1)
          .executeTakeFirst();
        // U7's same-day rule keeps this to one notice per Admin per day.
        if (oldest)
          for (const admin of await activeAdminIds(trx))
            await d.notify.notify(
              trx,
              admin,
              'extraction-waiting',
              `source-document:${oldest.source_document_id}`,
            );
        await trx
          .deleteFrom('extraction_usage')
          .where('day', '<', sql<string>`current_date - ${USAGE_KEEP_DAYS}::int`)
          .execute();
        const gauges = await trx
          .selectFrom('extraction_runs')
          .select([
            'last_defer_reason as reason',
            sql<number>`count(*)::int`.as('count'),
            sql<number>`extract(epoch FROM now() - min(waiting_since))::float8`.as('oldest'),
          ])
          .where('status', '=', 'waiting')
          .groupBy('last_defer_reason')
          .execute();
        waitingByOrg.set(
          organisationId,
          new Map(
            gauges.map((g) => [g.reason ?? 'queued', { count: g.count, oldestSeconds: g.oldest }]),
          ),
        );
        return count;
      });
      if (recovered > 0) d.metrics?.stuckRecovered.inc(recovered);
      if (d.metrics) {
        d.metrics.waiting.reset();
        d.metrics.oldestWaiting.reset();
        const totals = new Map<string, { count: number; oldestSeconds: number }>();
        for (const byReason of waitingByOrg.values())
          for (const [reason, v] of byReason) {
            const t = totals.get(reason) ?? { count: 0, oldestSeconds: 0 };
            totals.set(reason, {
              count: t.count + v.count,
              oldestSeconds: Math.max(t.oldestSeconds, v.oldestSeconds),
            });
          }
        for (const [reason, v] of totals) {
          d.metrics.waiting.set({ reason }, v.count);
          d.metrics.oldestWaiting.set({ reason }, v.oldestSeconds);
        }
      }
    },
  };
}

export type Extraction = ReturnType<typeof createExtraction>;
