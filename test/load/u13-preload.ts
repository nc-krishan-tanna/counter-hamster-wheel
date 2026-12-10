/**
 * Loaded with `node --import` into the worker process that `u13.load.ts` starts: gives each
 * fixture-kind token in `U13_LOAD_SYNC_TOKENS` a large made-up source, so the four syncs of
 * check 2 keep working (page after page at U8's page size) while the export imports. Every
 * document shares one text, so the source itself adds little to the worker's memory.
 */
import { testFixture } from '../../connectors/src/test-fixture/index.ts';

const DOCUMENTS = Number(process.env.U13_LOAD_SYNC_DOCUMENTS ?? 10_000);
const TEXT = 'Generated sync text for the U13 memory check. '.repeat(1_100);

for (const token of (process.env.U13_LOAD_SYNC_TOKENS ?? '').split(',').filter(Boolean))
  testFixture.script(
    token,
    {},
    Array.from({ length: DOCUMENTS }, (_, n) => ({
      scopeId: 'folder-1',
      doc: {
        externalId: `load-${n}`,
        kind: 'document' as const,
        title: `Generated load document ${n}`,
        sourceTimestamp: '2026-12-01T10:00:00.000Z',
        text: TEXT,
      },
    })),
  );
