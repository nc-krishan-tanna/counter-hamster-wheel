/**
 * WF5 life summary (BR1.1, BR7.1 to BR7.4; AC4.5.1 to AC4.5.3; NFR2.7, NFR10.5). One entry per change
 * in U3's history, oldest first; the model writes only the overview and each entry's line, while
 * approvers, dates and flags come from the record. A stored summary is reused until the history
 * mark moves. A model that is down, slow or gives invalid output is `unavailable`: no old summary is
 * returned and nothing is stored.
 */
import type { Principal } from '../access/principal.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { notFound } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { check } from '../identity/index.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { displayNames } from '../repo/principals.ts';
import { BUDGETS, startDeadline } from './deadline.ts';
import { summaryOutput, summaryPrompt } from './prompt.ts';
import { getLifeSummary, saveLifeSummary } from './repo.ts';
import type { QueryContext } from './search.ts';
import { QUERY_LIMITS, type LifeSummary, type SummaryEntry, type SummaryKind } from './types.ts';

type History = Awaited<ReturnType<typeof KnowledgeGraphReader.history>>;

interface Change {
  kind: SummaryKind;
  versionNumber: number | null;
  at: Date;
  approvers: string[];
  flags: string[];
  /** What the model is told about the change (record data, never approvers). */
  facts: Record<string, unknown>;
}

const UNAVAILABLE: LifeSummary = { status: 'unavailable', aiGenerated: false };

/** BR7.1: the changes of the item's own history, oldest first (links are the other item's change). */
function changesOf(history: History): Change[] {
  const out: Change[] = [];
  for (const e of history) {
    if (e.kind === 'version') {
      const archived = e.changes.some((c) => c.field === 'status' && c.after === 'archived');
      const kind = e.versionNumber === 1 ? 'created' : archived ? 'archived' : 'changed';
      out.push({
        kind,
        versionNumber: e.versionNumber,
        at: e.at,
        approvers: [e.approvedBy],
        flags: e.flags,
        facts: { reason: e.reason, changes: e.changes.map((c) => c.text) },
      });
    } else if (e.kind === 'confirmation')
      out.push({
        kind: 'confirmed',
        versionNumber: null,
        at: e.at,
        approvers: [e.by],
        flags: [],
        facts: {},
      });
    else if (e.kind === 'ownership-change')
      out.push({
        kind: 'owners-changed',
        versionNumber: null,
        at: e.at,
        approvers: [],
        flags: [],
        facts: { reason: e.reason, becameUnowned: e.becameUnowned },
      });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** BR7.4: the latest version id, the latest confirmation time and the status. */
async function historyMark(trx: OrgTransaction, itemId: string) {
  const row = await trx
    .selectFrom('items')
    .select((eb) => [
      'current_version_id as versionId',
      'status',
      eb
        .selectFrom('review_confirmations')
        .select((c) => c.fn.max('confirmed_at').as('at'))
        .where('item_id', '=', itemId)
        .as('confirmedAt'),
    ])
    .where('item_id', '=', itemId)
    .executeTakeFirst();
  return (
    row &&
    `${row.versionId}|${row.confirmedAt ? new Date(row.confirmedAt).toISOString() : ''}|${row.status}`
  );
}

export function createLifeSummaries(ctx: QueryContext, deadlineMs?: number) {
  return async function lifeSummary(principal: Principal, itemId: string): Promise<LifeSummary> {
    if (!isUuid(itemId) || !check(principal, 'read').allow) throw notFound();
    const started = performance.now();
    const org = principal.organisationId;
    const read = await withOrganisation(
      ctx.db,
      org,
      async (trx) => {
        const mark = await historyMark(trx, itemId);
        if (!mark) throw notFound();
        const saved = await getLifeSummary(trx, itemId);
        if (saved?.historyMark === mark) return { mark, saved };
        const [item] = await KnowledgeGraphReader.getItems(trx, [itemId]);
        const changes = changesOf(await KnowledgeGraphReader.history(trx, itemId));
        const names = await displayNames(
          trx,
          changes.flatMap((c) => c.approvers),
        );
        return { mark, item, changes, names };
      },
      { readOnly: true },
    );
    const finish = (s: LifeSummary, reused: boolean) => {
      ctx.log({
        msg: 'life summary',
        organisationId: org,
        itemId,
        status: s.status,
        reused,
        ms: Math.round(performance.now() - started),
      });
      return s;
    };
    if ('saved' in read && read.saved) {
      const { overview, entries, generatedAt } = read.saved;
      return finish({ status: 'ok', overview, entries, aiGenerated: true, generatedAt }, true);
    }
    const { mark, item, changes, names } = read as Exclude<typeof read, { saved: unknown }>;
    if (!item || !('type' in item)) throw notFound();
    const recent = changes.slice(-QUERY_LIMITS.summaryEntries);
    const sent = recent.map((c, i) => ({
      entryId: `e${i + 1}`,
      kind: c.kind,
      versionNumber: c.versionNumber,
      at: c.at.toISOString(),
      flags: c.flags,
      ...c.facts,
    }));
    const timeoutMs = startDeadline(deadlineMs).budget(BUDGETS.summarise);
    const r = await ctx.metrics.timed('summary-model', () =>
      ctx.gateway.forOrganisation(org).complete({
        task: 'summarise',
        prompt: summaryPrompt(
          { title: item.title, type: item.type },
          sent,
          changes.length - recent.length,
        ),
        outputSchema: summaryOutput,
        timeoutMs,
      }),
    );
    if (r.status !== 'ok') return finish(UNAVAILABLE, false);
    // BR7.1: exactly one line per entry sent; a missing, unknown or repeated entry is invalid.
    const lines = new Map(r.output.entries.map((e) => [e.entryId, e.text]));
    if (
      lines.size !== sent.length ||
      r.output.entries.length !== sent.length ||
      sent.some((s) => !lines.has(s.entryId))
    )
      return finish(UNAVAILABLE, false);
    const entries: SummaryEntry[] = recent.map((c, i) => ({
      versionNumber: c.versionNumber,
      kind: c.kind,
      text: (lines.get(sent[i]?.entryId ?? '') ?? '').slice(0, QUERY_LIMITS.entryText),
      approvedBy: c.approvers.map((refId) => ({ refId, name: names.get(refId) ?? null })),
      at: c.at,
      flags: c.flags,
    }));
    const generatedAt = ctx.now();
    const overview = r.output.overview.slice(0, QUERY_LIMITS.overview);
    await withOrganisation(ctx.db, org, (trx) =>
      saveLifeSummary(trx, { itemId, historyMark: mark, overview, entries, generatedAt }),
    );
    return finish({ status: 'ok', overview, entries, aiGenerated: true, generatedAt }, false);
  };
}
