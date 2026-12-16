/**
 * U9 `content.changed` and `content.backfill` handler (functional spec WF1 to WF5; performance
 * design PD2 to PD7; reliability design, Lease and Retries; security design SC5, SC9).
 *
 * The run's state lives in api; this handler holds the document lease while it reads, sends the
 * unread passages to the organisation's model in batches, decides what each statement does and
 * records each batch in one call. Nothing from the source reaches a log line or a job error: logs
 * go through `logExtraction` (ids, codes, states, counts) and every error leaving the handler is an
 * `ExtractionError` whose message is its code.
 */
import { z, type ZodType } from 'zod';
import type { ModelResult } from '@ce/api/ai-gateway/index';
import { fingerprint } from '@ce/api/extraction/fingerprint';
import {
  confidenceRule,
  cutExcerpt,
  idempotencyKey,
  MAX_LINKS,
  pickSame,
} from '@ce/api/extraction/rules';
import type { Job } from '@ce/api/jobs/job-queue';
import { DeferError, type JobHandler } from '@ce/api/jobs/runner';
import { searchTermsOutput, searchTermsPrompt } from '@ce/api/query/prompt';
import type { ClientCompleteInput } from '../ai-gateway-client.ts';
import { ApiCallError } from '../ingestion/api-client.ts';
import type {
  ExtractionApi,
  OpenRunAnswer,
  PauseReason,
  ProposeBody,
  SightAnswer,
  SightBody,
  StatementRecord,
} from './api-client.ts';
import { logExtraction, type ExtractionLogEvent } from './log.ts';
import {
  batchesOf,
  unreadPassages,
  withContext,
  type IndexEntry,
  type Passage,
} from './passages.ts';
import {
  compareOutput,
  comparePrompt,
  sameOutput,
  samePrompt,
  statementsOutput,
  statementsPrompt,
  type Compared,
  type FoundStatement,
} from './prompt.ts';

export const BATCH_SIZE = 50;
export const MIN_SPLIT = 5;
export const YIELD_MS = 240_000;
export const RENEW_MS = 30_000;
export const BUSY_RETRY_MS = 2_000;
export const BUSY_MAX_MS = 30_000;
export const STATEMENT_CONCURRENCY = 2;
export const LEASE_RETRY_MS = 30_000;
export const INVALID_RETRY_MS = 60_000;
export const CANDIDATES = 8;
const EXTRACT_TIMEOUT_MS = 30_000;
const SMALL_TIMEOUT_MS = 15_000;
const CONTENT_BACKFILL = 'content.backfill';
/** BR6.1: the fixed reason U6 shows; never built from the source. */
const REASON = 'Found in a connected source document.';
const TRIGGERS = ['scheduled', 'push', 'sync-now', 'first-run', 'continuation', 'export', 'upload'];

/** Security design SC9: an error whose message is its code alone (safe for dead-letter rows). */
export class ExtractionError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, retryable = true) {
    super(code);
    this.name = 'ExtractionError';
    this.code = code;
    this.retryable = retryable;
  }
}

/** A model or pool outage: the run waits (WF3). */
class Unavailable extends Error {
  readonly reason: PauseReason;
  constructor(reason: PauseReason) {
    super(reason);
    this.reason = reason;
  }
}
/** A reply that does not fit its shape: one attempt used (WF4). */
class InvalidReply extends Error {
  constructor() {
    super('invalid-output');
  }
}
/** The lease lapsed or was taken: stop without writing (NFR10.2). */
class LeaseLost extends Error {
  constructor() {
    super('lease-lost');
  }
}

export interface HandlerDeps {
  api: ExtractionApi;
  model: {
    complete<T>(organisationId: string, input: ClientCompleteInput<T>): Promise<ModelResult<T>>;
  };
  store: { get(organisationId: string, key: string): Promise<Buffer> };
  log?: (e: ExtractionLogEvent) => void;
  metrics?: { modelCalls: { inc(labels: { call: string; result: string }): void } };
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const payloadSchema = z.object({
  sourceDocumentId: z.uuid(),
  connectionId: z.uuid().optional(),
  contentHash: z.string().regex(/^[0-9a-f]{1,128}$/i),
  changedAt: z.iso.datetime({ offset: true }),
  trigger: z.enum(TRIGGERS).optional(),
});

/** WF3: 1, 2, 5, then every 15 minutes, by how long the run has waited. */
export function unavailableDelayMs(waitedMs: number) {
  const minutes = waitedMs / 60_000;
  return (minutes < 1 ? 1 : minutes < 3 ? 2 : minutes < 8 ? 5 : 15) * 60_000;
}

const isLeaseLost = (e: unknown) =>
  e instanceof LeaseLost || (e instanceof ApiCallError && e.code === 'lease-lost');

/** Runs `fn` over `items`, at most `limit` at once, keeping their order. */
async function inPool<T, R>(items: readonly T[], limit: number, fn: (t: T) => Promise<R>) {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

export function createExtractionHandler(d: HandlerDeps): JobHandler {
  const now = d.now ?? (() => new Date());
  const random = d.random ?? Math.random;
  const log = d.log ?? logExtraction;

  return async function handle(job: Job) {
    const parsed = payloadSchema.safeParse(job.payload);
    if (!parsed.success) throw new ExtractionError('invalid-payload', false);
    const p = parsed.data;
    const org = job.organisationId;
    const started = now();
    const state = {
      runId: null as string | null,
      from: 'waiting',
      batchesDone: 0,
      found: 0,
      waitingSince: undefined as number | undefined,
    };
    const note = (to: string, reason?: string) => {
      log({
        event: 'extraction.run',
        jobId: job.jobId,
        organisationId: org,
        runId: state.runId,
        sourceDocumentId: p.sourceDocumentId,
        from: state.from,
        to,
        ...(reason ? { reason } : {}),
        batchesDone: state.batchesDone,
        statementsFound: state.found,
      });
      state.from = to;
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      const run = await d.api.openRun(org, {
        sourceDocumentId: p.sourceDocumentId,
        contentHash: p.contentHash,
        changedAt: p.changedAt,
        queue: job.type === CONTENT_BACKFILL ? 'backfill' : 'changed',
        trigger: p.trigger ?? null,
        jobCreatedAt: job.createdAt.toISOString(),
      });
      state.runId = run.runId;
      state.batchesDone = run.batchesDone;
      state.from = run.status;
      state.waitingSince = Date.parse(run.waitingSince);
      if (run.status !== 'waiting' && run.status !== 'reading') return; // BR1.1, BR1.5
      const end = async (to: 'done' | 'gone' | 'superseded') => {
        await d.api.finish(org, run.runId, { end: to });
        note(to);
        await d.api.release(org, p.sourceDocumentId, p.contentHash); // BR2.5
      };
      if (run.newer && run.status === 'waiting') return await end('superseded');
      const claim = await d.api.claim(org, run.runId);
      if (claim.outcome === 'busy') {
        await d.api.pause(org, run.runId, { reason: 'lease' });
        throw new DeferError(new Date(now().getTime() + LEASE_RETRY_MS), 'lease');
      }
      note('reading');
      if (claim.newer) return await end('superseded');
      timer = setInterval(() => {
        d.api.renew(org, run.runId).catch(() => undefined);
      }, RENEW_MS);

      const version = await d.api.version(org, p.sourceDocumentId, p.contentHash);
      if ('gone' in version) return await end('gone');
      const text = await d.store
        .get(org, version.textKey)
        .then((b) => b.toString('utf8'))
        .catch(() => undefined);
      if (text === undefined) return await end('gone');
      const { passageHashes } = await d.api.readPassages(org, p.sourceDocumentId);
      const unread = unreadPassages(version.excerptIndex, passageHashes);
      const ctx = new StatementContext(d, job, run, p, text, version.excerptIndex);

      let batchIndex = claim.batchesDone;
      let first = true;
      for (const batch of batchesOf(unread, BATCH_SIZE)) {
        if (now().getTime() - started.getTime() > YIELD_MS) {
          note('yield');
          throw new DeferError(now(), 'yield'); // PD7
        }
        if (!first) {
          const again = await d.api.claim(org, run.runId);
          if (again.outcome === 'busy') throw new LeaseLost();
          if (again.newer) return await end('superseded');
        }
        first = false;
        const { granted, retryAt } = await d.api.reserve(org, run.runId, {
          batchIndex,
          size: batch.length,
        });
        if (granted === 0) {
          await d.api.pause(org, run.runId, { reason: 'cap' });
          note('waiting', 'cap');
          throw new DeferError(
            new Date(Date.parse(retryAt) + Math.floor(random() * 60_000)),
            'cap',
          );
        }
        const reading = batch.slice(0, granted);
        const found = await ctx.extract(reading);
        const records = await ctx.decideAll(found);
        const answer = await d.api.recordBatch(org, run.runId, {
          batchIndex,
          passageHashes: reading.map((r) => r.hash),
          statements: records,
        });
        state.batchesDone = answer.batchesDone;
        state.found += records.length;
        batchIndex = answer.batchesDone;
        if (granted < batch.length) {
          await d.api.pause(org, run.runId, { reason: 'cap' });
          note('waiting', 'cap');
          throw new DeferError(
            new Date(Date.parse(retryAt) + Math.floor(random() * 60_000)),
            'cap',
          );
        }
      }
      await end('done');
    } catch (error) {
      if (error instanceof DeferError || error instanceof ExtractionError) throw error;
      if (isLeaseLost(error)) {
        note('lease-lost');
        return;
      }
      const runId = state.runId;
      if (runId && error instanceof Unavailable) {
        const paused = await d.api.pause(org, runId, { reason: error.reason });
        note(paused.status, error.reason);
        const waited = now().getTime() - (state.waitingSince ?? started.getTime());
        const delay = error.reason === 'busy' ? 60_000 : unavailableDelayMs(waited);
        throw new DeferError(new Date(now().getTime() + delay), error.reason);
      }
      if (runId && error instanceof InvalidReply) {
        const paused = await d.api.pause(org, runId, { reason: 'invalid-output' });
        note(paused.status, 'invalid-output');
        if (paused.status === 'failed') throw new ExtractionError('invalid-output', false);
        throw new DeferError(new Date(now().getTime() + INVALID_RETRY_MS), 'invalid-output');
      }
      // Catch-all (infrastructure review): a code only, never the error's own message.
      const code = error instanceof ApiCallError ? error.code : 'extraction-failed';
      note('error', code.slice(0, 60));
      throw new ExtractionError(code.slice(0, 60));
    } finally {
      if (timer) clearInterval(timer);
    }
  };
}

/** One run's model calls and statement decisions (WF1 step 7, WF2, WF5). */
class StatementContext {
  private types: string[] | undefined;
  private readonly d: HandlerDeps;
  private readonly job: Job;
  private readonly run: OpenRunAnswer;
  private readonly p: { sourceDocumentId: string; contentHash: string };
  private readonly text: string;
  private readonly index: readonly IndexEntry[];
  constructor(
    d: HandlerDeps,
    job: Job,
    run: OpenRunAnswer,
    p: { sourceDocumentId: string; contentHash: string },
    text: string,
    index: readonly IndexEntry[],
  ) {
    this.d = d;
    this.job = job;
    this.run = run;
    this.p = p;
    this.text = text;
    this.index = index;
  }

  private get org() {
    return this.job.organisationId;
  }
  private now() {
    return (this.d.now ?? (() => new Date()))();
  }

  /** A model call through the extraction pool; `busy` is retried every 2 s for 30 s (PD2). */
  private async model<T>(
    call: 'extract' | 'search-terms' | 'compare' | 'same',
    input: ClientCompleteInput<T>,
  ): Promise<ModelResult<T>> {
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const start = this.now().getTime();
    for (;;) {
      const r = await this.d.model.complete(this.org, { ...input, pool: 'extraction' });
      const result = r.status === 'unavailable' ? r.reason : r.status;
      this.d.metrics?.modelCalls.inc({ call, result });
      if (r.status !== 'ok')
        (this.d.log ?? logExtraction)({
          event: 'extraction.model-call',
          jobId: this.job.jobId,
          organisationId: this.org,
          runId: this.run.runId,
          call,
          result,
        });
      if (r.status === 'unavailable' && r.reason === 'busy') {
        if (this.now().getTime() - start >= BUSY_MAX_MS) return r;
        await sleep(BUSY_RETRY_MS);
        continue;
      }
      return r;
    }
  }

  private async ok<T>(
    call: 'extract' | 'compare' | 'same',
    prompt: string,
    outputSchema: ZodType<T>,
    o: { timeoutMs: number; maxOutputTokens?: number },
  ): Promise<T> {
    const r = await this.model(call, { task: 'extract', prompt, outputSchema, ...o });
    if (r.status === 'ok') return r.output;
    if (r.status === 'invalid-output') throw new InvalidReply();
    throw new Unavailable(r.reason);
  }

  /** WF1 step 7.1 with PD4: a timed-out batch is split in half, down to 5 passages. */
  async extract(batch: Passage[]): Promise<{ s: FoundStatement; passage: Passage }[]> {
    const r = await this.model('extract', {
      task: 'extract',
      prompt: statementsPrompt(withContext(this.text, this.index, batch)),
      outputSchema: statementsOutput,
      timeoutMs: EXTRACT_TIMEOUT_MS,
    });
    if (r.status === 'ok')
      return r.output.statements.flatMap((s) => {
        const passage = batch[s.passage];
        return passage ? [{ s, passage }] : []; // SC5: an index out of range drops it
      });
    if (r.status === 'invalid-output') throw new InvalidReply();
    if (r.reason === 'timeout' && batch.length >= 2 * MIN_SPLIT) {
      const half = Math.ceil(batch.length / 2);
      return [
        ...(await this.extract(batch.slice(0, half))),
        ...(await this.extract(batch.slice(half))),
      ];
    }
    throw new Unavailable(r.reason);
  }

  /** WF2 for a batch's statements, 2 at a time (PD2); same fingerprint once (BR5.4). */
  async decideAll(found: { s: FoundStatement; passage: Passage }[]) {
    const seen = new Set<string>();
    const unique = found.filter(({ s }) => {
      const fp = fingerprint(s.wording);
      if (seen.has(fp)) return false;
      seen.add(fp);
      return true;
    });
    return inPool(unique, STATEMENT_CONCURRENCY, (f) => this.decide(f.s, f.passage));
  }

  private record(
    s: FoundStatement,
    passage: Passage,
    over: Partial<StatementRecord> & Pick<StatementRecord, 'outcome'>,
  ): StatementRecord {
    return {
      fingerprint: fingerprint(s.wording),
      confidence: s.confidence,
      match: null,
      targetItemId: null,
      proposalId: null,
      excerpt: cutExcerpt(this.text.slice(passage.start, passage.end)),
      passageStart: passage.start,
      passageEnd: passage.end,
      ...over,
    };
  }

  private async itemTypes() {
    this.types ??= (await this.d.api.itemTypes(this.org)).itemTypes.map((t) => t.typeKey);
    return this.types;
  }

  /** WF2: match, then sight, join or raise. */
  private async decide(s: FoundStatement, passage: Passage): Promise<StatementRecord> {
    const rule = confidenceRule(s.confidence);
    if (!rule.raise)
      return this.record(s, passage, { outcome: 'dropped-low-confidence', excerpt: null });
    const fp = fingerprint(s.wording);
    const excerpt = cutExcerpt(this.text.slice(passage.start, passage.end));
    const exact = await this.d.api.nearby(this.org, { target: 'new', fingerprint: fp });
    if (exact.exact) {
      const subject: SightBody =
        exact.exact.kind === 'item'
          ? { subjectKind: 'item', subjectId: exact.exact.itemId, excerpt }
          : { subjectKind: 'proposal', subjectId: exact.exact.proposalId, excerpt };
      return this.act(s, passage, subject, { match: null, targetItemId: null }, () =>
        this.raiseNew(s, passage, undefined, []),
      );
    }

    // BR4.1: up to 8 readable candidates, found as the extraction account.
    const terms = await this.model('search-terms', {
      task: 'search-terms',
      prompt: searchTermsPrompt(s.wording),
      outputSchema: searchTermsOutput,
      timeoutMs: SMALL_TIMEOUT_MS,
      maxOutputTokens: 200,
    });
    const words = (terms.status === 'ok' && terms.output.words.trim()) || s.wording;
    const { results } = await this.d.api.search(this.org, words.slice(0, 500), CANDIDATES);
    const candidates = await Promise.all(
      results.slice(0, CANDIDATES).map((r) => this.d.api.item(this.org, r.itemId)),
    );
    const ids = new Set(candidates.map((c) => c.itemId));
    let compared: Compared = {
      decision: 'new-item',
      targetItemId: null,
      related: [],
      title: null,
      type: null,
      content: null,
    };
    if (candidates.length > 0) {
      compared = await this.ok(
        'compare',
        comparePrompt(
          s.wording,
          await this.itemTypes(),
          candidates.map((c) => ({ itemId: c.itemId, title: c.title, content: c.content })),
        ),
        compareOutput,
        { timeoutMs: SMALL_TIMEOUT_MS, maxOutputTokens: 300 },
      );
      // SC5: an id the model was not sent is dropped; a target that is not one is no match.
      if (!compared.targetItemId || !ids.has(compared.targetItemId))
        compared = { ...compared, decision: 'new-item', targetItemId: null };
    }
    const target = compared.decision === 'new-item' ? null : compared.targetItemId;
    const related = [...new Set(compared.related)]
      .filter((id) => ids.has(id) && id !== target)
      .slice(0, MAX_LINKS);
    const match = { match: compared.decision, targetItemId: target };
    if (compared.decision === 'already-says' && target)
      return this.act(s, passage, { subjectKind: 'item', subjectId: target, excerpt }, match, () =>
        this.raiseNew(s, passage, undefined, related),
      );

    // BR4.2: the model picks among the 10 nearest extracted proposals for this target.
    const near = await this.d.api.nearby(this.org, { target: target ?? 'new' });
    if (near.proposals.length > 0) {
      const same = await this.ok(
        'same',
        samePrompt(
          s.wording,
          near.proposals.map((n) => ({
            proposalId: n.proposalId,
            title: n.title,
            content: n.content,
          })),
        ),
        sameOutput,
        { timeoutMs: SMALL_TIMEOUT_MS, maxOutputTokens: 300 },
      );
      const chosen = pickSame(
        near.proposals
          .filter((n) => same.same.includes(n.proposalId))
          .map((n) => ({
            proposalId: n.proposalId,
            status: n.status as never,
            updatedAt: new Date(n.updatedAt),
          })),
      );
      if (chosen)
        return this.act(
          s,
          passage,
          { subjectKind: 'proposal', subjectId: chosen, excerpt },
          match,
          () => this.raiseFor(s, passage, compared, candidates, related),
        );
    }
    return this.raiseFor(s, passage, compared, candidates, related);
  }

  /** BR5.1 to BR5.3: the subject gains this source; api says what happened. */
  private async act(
    s: FoundStatement,
    passage: Passage,
    subject: SightBody,
    match: Pick<StatementRecord, 'match' | 'targetItemId'>,
    raise: () => Promise<StatementRecord>,
  ): Promise<StatementRecord> {
    const answer: SightAnswer = await this.d.api.sight(this.org, this.run.runId, subject);
    if (answer.outcome === 'raise') return raise();
    if (answer.outcome === 're-raise') return this.reRaise(s, passage, answer, match);
    return this.record(s, passage, {
      ...match,
      outcome: answer.outcome,
      ...(answer.outcome === 'sighted-item'
        ? { targetItemId: answer.subjectId }
        : { proposalId: answer.subjectId }),
    });
  }

  private source(excerpt: string) {
    const url = this.run.document.url;
    return {
      title: this.run.document.title.slice(0, 200),
      ...(url && /^https?:\/\//i.test(url) && url.length <= 2000 ? { url } : {}),
      excerpt,
    };
  }

  private async raiseFor(
    s: FoundStatement,
    passage: Passage,
    compared: Compared,
    candidates: { itemId: string; content: string; version: { versionId: string } }[],
    related: string[],
  ) {
    const target =
      compared.decision === 'changes-item'
        ? candidates.find((c) => c.itemId === compared.targetItemId)
        : undefined;
    return this.raiseNew(
      s,
      passage,
      target && { ...target, content: compared.content },
      related,
      compared,
    );
  }

  /** WF5: a new proposal through U6 as the extraction account (BR6.1 to BR6.6). */
  private async raiseNew(
    s: FoundStatement,
    passage: Passage,
    target: { itemId: string; version: { versionId: string }; content: string | null } | undefined,
    related: string[],
    compared?: Compared,
  ): Promise<StatementRecord> {
    const excerpt = cutExcerpt(this.text.slice(passage.start, passage.end));
    const rule = confidenceRule(s.confidence);
    const addLinks = related.map((toItemId) => ({ toItemId, linkType: 'relates-to' }));
    let body: ProposeBody;
    if (target) {
      body = {
        kind: 'change',
        itemId: target.itemId,
        baseVersionId: target.version.versionId,
        reason: REASON,
        changes: {
          content: target.content ?? s.wording,
          sources: [this.source(excerpt)],
          ...(addLinks.length ? { addLinks } : {}),
        },
      };
    } else {
      const types = await this.itemTypes();
      const owner = this.run.document.ownerUserId;
      body = {
        kind: 'create',
        reason: REASON,
        changes: {
          title: (compared?.title ?? s.wording).slice(0, 200),
          type:
            compared?.type && types.includes(compared.type) ? compared.type : defaultType(s, types),
          content: compared?.content ?? s.wording,
          sources: [this.source(excerpt)],
          ...(owner ? { owners: [{ kind: 'user' as const, ref_id: owner }] } : {}),
          ...(addLinks.length ? { addLinks } : {}),
        },
      };
    }
    if (rule.unsure) body.unsure = true;
    return this.propose(s, passage, body, 'proposed', {
      match: compared?.decision ?? 'new-item',
      targetItemId: target?.itemId ?? null,
    });
  }

  /** BR5.3: the rejected change again, with every sighting's source and `reRaisedFrom`. */
  private async reRaise(
    s: FoundStatement,
    passage: Passage,
    a: Extract<SightAnswer, { outcome: 're-raise' }>,
    match: Pick<StatementRecord, 'match' | 'targetItemId'>,
  ) {
    const change = a.kind === 'change';
    const base = change ? await this.d.api.item(this.org, a.itemId) : undefined;
    const body: ProposeBody = {
      kind: change ? 'change' : 'create',
      ...(change && base ? { itemId: a.itemId, baseVersionId: base.version.versionId } : {}),
      reason: REASON,
      changes: { ...a.changes, sources: a.sources },
      reRaisedFrom: a.reRaisedFrom,
      ...(confidenceRule(s.confidence).unsure ? { unsure: true } : {}),
    };
    return this.propose(s, passage, body, 're-raised', match);
  }

  private async propose(
    s: FoundStatement,
    passage: Passage,
    body: ProposeBody,
    outcome: 'proposed' | 're-raised',
    match: Pick<StatementRecord, 'match' | 'targetItemId'>,
  ) {
    const key = idempotencyKey(this.p.sourceDocumentId, this.p.contentHash, fingerprint(s.wording));
    try {
      const { proposalId } = await this.d.api.propose(this.org, body, key);
      return this.record(s, passage, { ...match, outcome, proposalId });
    } catch (error) {
      // BR6.1: U6 refused it; the statement is recorded as failed and the run goes on.
      if (error instanceof ApiCallError && error.status >= 400 && error.status < 500)
        return this.record(s, passage, { ...match, outcome: 'failed' });
      throw error;
    }
  }
}

/** The closest built-in type for a statement's kind, else the first the organisation has. */
function defaultType(s: FoundStatement, types: string[]) {
  const wanted =
    s.kind === 'process-step'
      ? 'process'
      : s.kind === 'decision'
        ? 'decision'
        : 'business-rule-or-policy';
  return types.includes(wanted) ? wanted : (types[0] ?? wanted);
}
