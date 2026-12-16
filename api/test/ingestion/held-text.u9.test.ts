import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/jobs/job-queue.ts';
import { u8Api, type U8Api } from './harness.ts';

const DAY = 86_400_000;

/**
 * U9 plan Step 3 (BR2.2; reliability design, Holding text): U8's `source.purge-raw` and
 * `source.retention` sweeps keep the text of a version whose extraction run is `waiting` or
 * `reading`, however old, and remove it once the run has ended (`done`, `gone`, `superseded`
 * or `failed`). `source.remove-content` is unchanged.
 */
describe('U8 sweeps hold text that extraction still needs', () => {
  let f: U8Api;
  let connection: string;

  beforeAll(async () => {
    f = await u8Api();
    await f.kind();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    connection = await f.connection('acme');
  });

  const org = () => f.s.acme.organisationId;
  const job = (type: string): Job => ({
    jobId: `${type}/${randomUUID()}`,
    organisationId: org(),
    type,
    version: 1,
    payload: {},
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });

  /** A stored version 10 days old, its text in the store, with an extraction run in `status`. */
  async function versionWithRun(status: string) {
    const doc = await f.document('acme', connection);
    const hash = randomUUID().replace(/-/g, '').padEnd(64, '0');
    const textRef = `${org()}/docs/${doc}/1/text`;
    await f.store
      .forOrganisation(org())
      .put(textRef, Buffer.from('held text'), { contentType: 'text/plain' });
    await f.docVersion('acme', doc, {
      n: 1,
      hash,
      textRef,
      storedAt: new Date(Date.now() - 10 * DAY),
    });
    await f.su(
      `INSERT INTO extraction_runs (organisation_id, source_document_id, content_hash, status, queue, changed_at, waiting_since, queued_at)
       VALUES ($1, $2, $3, $4, 'changed', now(), now(), now())`,
      [org(), doc, hash, status],
    );
    return { doc, hash, textRef };
  }
  const textOf = async (doc: string) =>
    (await f.row('source_document_versions', { source_document_id: doc }))?.text_ref;

  it.each(['waiting', 'reading'])('source.purge-raw keeps the text of a %s run', async (status) => {
    const v = await versionWithRun(status);
    await f.ingestion.contentJobs['source.purge-raw'](job('source.purge-raw'));
    expect(await textOf(v.doc)).toBe(v.textRef);
  });

  it.each(['done', 'gone', 'superseded', 'failed'])(
    'source.purge-raw removes the text once the run is %s',
    async (status) => {
      const v = await versionWithRun(status);
      await f.ingestion.contentJobs['source.purge-raw'](job('source.purge-raw'));
      expect(await textOf(v.doc)).toBeNull();
    },
  );

  it('source.retention keeps a waiting run past the retention period, then removes it when done', async () => {
    await f.su(
      `UPDATE organisation_settings SET raw_content_retention_days = 1 WHERE organisation_id = $1`,
      [org()],
    );
    const v = await versionWithRun('waiting');
    await f.ingestion.contentJobs['source.retention'](job('source.retention'));
    expect(await textOf(v.doc)).toBe(v.textRef);
    await f.su(`UPDATE extraction_runs SET status = 'done' WHERE source_document_id = $1`, [v.doc]);
    await f.ingestion.contentJobs['source.retention'](job('source.retention'));
    expect(await textOf(v.doc)).toBeNull();
  });
});
