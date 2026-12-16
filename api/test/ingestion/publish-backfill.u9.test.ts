import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { OrgTransaction } from '../../src/db/with-organisation.ts';
import {
  backfillPriority,
  CONTENT_BACKFILL,
  CONTENT_CHANGED,
  publishChanged,
} from '../../src/ingestion/sync-service.ts';
import { u8Api, type U8Api } from './harness.ts';

const HASH = (n: number) => n.toString(16).padStart(64, '0');

/**
 * U9 plan Step 3 (performance design PD1, scalability design SD5): a connection's first sync goes
 * to `content.backfill`, newest first by pg-boss priority (whole days from 2020-01-01 to
 * `changedAt`); everyday versions go to `content.changed`; both payloads carry the sync trigger.
 */
describe('U8 publishes everyday and backfill content apart', () => {
  describe('publishChanged', () => {
    const sent: { type: string; payload: Record<string, unknown>; options: unknown }[] = [];
    const queue = {
      enqueue: async (_trx: OrgTransaction, type: string, payload: object, options?: unknown) => {
        sent.push({ type, payload: payload as Record<string, unknown>, options });
        return `${type}/1`;
      },
    };
    const trx = {} as OrgTransaction;
    const version = (changedAt: string) => ({
      sourceDocumentId: randomUUID(),
      versionNumber: 1,
      contentHash: HASH(7),
      changedAt: new Date(changedAt),
    });
    beforeEach(() => void (sent.length = 0));

    it('sends everyday versions to content.changed with the trigger and no priority', async () => {
      const v = version('2026-12-01T10:00:00Z');
      await publishChanged({ queue }, trx, 'conn-1', [v], { trigger: 'push', backfill: false });
      expect(sent).toEqual([
        {
          type: CONTENT_CHANGED,
          payload: {
            sourceDocumentId: v.sourceDocumentId,
            connectionId: 'conn-1',
            contentHash: v.contentHash,
            changedAt: '2026-12-01T10:00:00.000Z',
            trigger: 'push',
          },
          options: { idempotencyKey: `${v.sourceDocumentId}:${v.contentHash}` },
        },
      ]);
    });

    it('sends first-sync versions to content.backfill, newer documents at a higher priority', async () => {
      const older = version('2020-01-03T23:59:00Z');
      const newer = version('2026-12-01T00:00:01Z');
      await publishChanged({ queue }, trx, 'conn-1', [older, newer], {
        trigger: 'first-run',
        backfill: true,
      });
      expect(sent.map((s) => s.type)).toEqual([CONTENT_BACKFILL, CONTENT_BACKFILL]);
      expect(sent[0]!.options).toEqual({
        idempotencyKey: `${older.sourceDocumentId}:${older.contentHash}`,
        priority: 2,
      });
      expect(sent[1]!.payload.trigger).toBe('first-run');
      expect((sent[1]!.options as { priority: number }).priority).toBeGreaterThan(2);
    });

    it('counts whole days from 2020-01-01, and nothing before it', () => {
      expect(backfillPriority(new Date('2020-01-01T00:00:00Z'))).toBe(0);
      expect(backfillPriority(new Date('2020-01-02T12:00:00Z'))).toBe(1);
      expect(backfillPriority(new Date('2019-06-01T00:00:00Z'))).toBe(0);
      expect(backfillPriority(new Date('2026-12-15T00:00:00Z'))).toBe(2540);
    });
  });

  describe('through the page commit', () => {
    let f: U8Api;
    beforeAll(async () => {
      f = await u8Api({ garage: false });
    });
    afterAll(() => f.close());
    beforeEach(() => f.resetIngestion());

    async function commitOne(connectionId: string, syncRunId: string, n: number) {
      const id = randomUUID();
      const org = f.s.acme.organisationId;
      await f.ingestion.sync.pageCommit(org, syncRunId, {
        entries: [
          {
            externalId: `ext-${n}`,
            action: 'store',
            sourceDocumentId: id,
            scopeId: 'folder-1',
            metadata: {
              kind: 'document',
              title: 'Generated document',
              url: null,
              author: null,
              sourceTimestamp: '2026-12-01T10:00:00Z',
            },
            contentHash: HASH(n),
            textKey: `${org}/docs/${id}/1/text`,
            rawKey: null,
            excerptIndex: [],
            textLength: 10,
            mediaType: null,
            byteSize: null,
          },
        ],
        nextCursor: null,
      });
    }
    const start = async (
      connectionId: string,
      trigger: 'first-run' | 'scheduled' | 'continuation',
    ) => {
      const run = await f.ingestion.sync.start(f.s.acme.organisationId, connectionId, trigger);
      if (run.action !== 'run') throw new Error(`no run: ${JSON.stringify(run)}`);
      return run.syncRunId;
    };
    const finish = (syncRunId: string, more: boolean) =>
      f.ingestion.sync.finish(f.s.acme.organisationId, syncRunId, {
        documentsSeen: 1,
        documentsFetched: 1,
        documentsChanged: 1,
        documentsSkipped: 0,
        skippedCodes: {},
        failure: null,
        continue: more,
        storageErrors: 0,
      });

    it('a first-run sync and its continuation publish to content.backfill; a scheduled one does not', async () => {
      await f.kind();
      const connectionId = await f.connection('acme');
      const first = await start(connectionId, 'first-run');
      await commitOne(connectionId, first, 1);
      await finish(first, true);
      const next = await start(connectionId, 'continuation');
      await commitOne(connectionId, next, 2);
      await finish(next, false);
      const later = await start(connectionId, 'scheduled');
      await commitOne(connectionId, later, 3);
      const backfill = await f.jobs(CONTENT_BACKFILL);
      const everyday = await f.jobs(CONTENT_CHANGED);
      expect(backfill.map((j) => j.payload.trigger)).toEqual(['first-run', 'continuation']);
      expect(everyday.map((j) => j.payload.trigger)).toEqual(['scheduled']);
      const { rows } = await f.su(`SELECT priority FROM pgboss.job WHERE name = $1`, [
        CONTENT_BACKFILL,
      ]);
      expect(rows.map((r) => r.priority)).toEqual([2526, 2526]);
    });
  });
});
