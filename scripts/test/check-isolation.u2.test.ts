import { describe, expect, it } from 'vitest';
import { collectFromRepo, findMissing } from '../check-isolation.ts';

/** NFR14.3 (U2): job types need isolation tests too, and the repository has them all. */
describe('isolation check: job types', () => {
  it('reports a job type with no isolation test', () => {
    expect(findMissing({ routes: [], tools: [], jobs: ['email.send'], testNames: [] })).toEqual([
      'isolation: job email.send',
    ]);
  });

  it("reads U2's job types and routes from the repository, all covered", async () => {
    const found = await collectFromRepo();
    // U7 adds freshness.daily-check, U8 its nine ingestion job types (C3, additive).
    expect(found.jobs).toEqual([
      'email.send',
      'user.deactivated',
      'freshness.daily-check',
      'connection.sync',
      'connection.push-setup',
      'connection.listen',
      'upload.process',
      'source.remove-content',
      'source.purge-raw',
      'source.retention',
      'source.orphan-cleanup',
      'content.changed',
      // U9: the hourly backlog check and the first-sync backfill queue.
      'extraction.backlog-check',
      'content.backfill',
      // U13: the two export jobs.
      'export.scan',
      'export.import',
      // U6: assesses a proposal revision.
      'proposal.reassess',
      // U14: the daily conversation expiry.
      'conversation.expire',
      'notification.deliver', // U16
    ]);
    expect(found.routes).toContain('POST /v1/invitations');
    expect(findMissing(found)).toEqual([]);
  });
});
