import { randomUUID } from 'node:crypto';
import type PgBoss from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestQueue } from '../../../test/fixtures.ts';
import { createJobQueue, startBoss, type JobQueue } from '../../src/jobs/job-queue.ts';
import { insertLogo } from '../../src/web-admin/repo.ts';
import { createWebAdmin, type WebAdmin } from '../../src/web-admin/services.ts';
import { domainU2, type DomainU2 } from '../domain/u2-setup.ts';

const TYPE = 'u19.test-job';

/** U19 business logic (CC2, CC3, CC8, CC11; NFR5.5, NFR5.6, NFR9.1). */
describe('U19 web-admin services', () => {
  let f: DomainU2;
  let boss: PgBoss;
  let queue: JobQueue;
  let web: WebAdmin;

  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (error) {
      return error as { code: string; errors?: { field: string }[]; retryAfter?: number };
    }
    throw new Error('expected a refusal');
  };

  /** One job of the test type, failed for good: a dead letter of acme. */
  async function deadLetter() {
    await f.inOrg('acme', (trx) => queue.enqueue(trx, TYPE, { n: randomUUID() }));
    for (let i = 0; i < 50; i += 1) {
      const [job] = await queue.take([TYPE], 1);
      if (job) {
        await queue.fail(job.jobId, { code: 'broken', message: 'it broke' }, false);
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const { deadLetters } = await f.inOrg('acme', (trx) => queue.deadLetters(trx, { type: TYPE }));
    return deadLetters.at(-1)!.deadLetterId;
  }

  const activity = async (action: string) =>
    (
      await f.su(
        `SELECT subject_ref, changed_fields FROM admin_activity WHERE action = $1 ORDER BY occurred_at`,
        [action],
      )
    ).rows;

  beforeAll(async () => {
    f = await domainU2({ installMode: 'hosted' });
    await createTestQueue(f.t, TYPE);
    boss = await startBoss(f.t.url('ce_api'), 2);
    queue = createJobQueue(boss);
    web = createWebAdmin({ services: f.deps, jobs: queue, baseDomain: 'localhost' });
  });
  afterAll(async () => {
    await boss.stop({ graceful: false, wait: true });
    await f.close();
  });

  describe('address availability (CC11)', () => {
    it('answers available for a free address', async () => {
      expect(await web.addressAvailability('fresh-co', '10.0.0.1')).toEqual({ available: true });
    });

    it('answers taken with a free suggestion and never names the holder', async () => {
      const answer = await web.addressAvailability('acme', '10.0.0.1');
      expect(answer).toEqual({ available: false, suggestion: 'acme-ltd' });
      expect(JSON.stringify(answer)).not.toMatch(/Acme|organisationId/);
    });

    it("answers a reserved name as not available, with U2's validateAddress", async () => {
      expect(await web.addressAvailability('www', '10.0.0.1')).toMatchObject({
        available: false,
      });
    });

    it('refuses an address that does not match the sign-up pattern', async () => {
      expect(await refusal(web.addressAvailability('-bad', '10.0.0.1'))).toMatchObject({
        code: 'validation-failed',
        errors: [{ field: 'address' }],
      });
    });

    it('limits each client address to 60 checks a minute', async () => {
      for (let i = 0; i < 60; i += 1) await web.addressAvailability('fresh-co', '10.9.9.9');
      expect(await refusal(web.addressAvailability('fresh-co', '10.9.9.9'))).toMatchObject({
        code: 'rate-limited',
        retryAfter: expect.any(Number),
      });
      expect(await web.addressAvailability('fresh-co', '10.9.9.8')).toEqual({ available: true });
    });

    it('is not found on a self-hosted install', async () => {
      const selfHosted = createWebAdmin({
        services: { ...f.deps, install: { installMode: 'self-hosted' } },
        baseDomain: 'localhost',
      });
      expect(await refusal(selfHosted.addressAvailability('fresh-co', '10.0.0.1'))).toMatchObject({
        code: 'not-found',
      });
      expect(() => selfHosted.signupInfo()).toThrow(expect.objectContaining({ code: 'not-found' }));
      expect(web.signupInfo()).toEqual({ serviceAddress: 'localhost' });
    });
  });

  describe('dead letters (CC1 to CC3)', () => {
    it('lists type, error, attempts and time, never the payload', async () => {
      const id = await deadLetter();
      const page = await web.deadLetters(f.admin, { type: TYPE, limit: 50 });
      const row = page.deadLetters.find((d) => d.deadLetterId === id);
      expect(row).toEqual({
        deadLetterId: id,
        type: TYPE,
        error: { code: 'broken', message: 'it broke' },
        attempts: 1,
        failedAt: expect.any(Date),
      });
    });

    it('retries one and records it in the Admin activity record', async () => {
      const id = await deadLetter();
      await web.retryDeadLetter(f.admin, id);
      const { deadLetters } = await web.deadLetters(f.admin, { type: TYPE, limit: 50 });
      expect(deadLetters.map((d) => d.deadLetterId)).not.toContain(id);
      expect(await activity('dead-letter.retried')).toContainEqual({
        subject_ref: `dead-letter:${id}`,
        changed_fields: null,
      });
    });

    it('discards one with its reason, recorded', async () => {
      const id = await deadLetter();
      await web.discardDeadLetter(f.admin, id, 'Duplicate of a finished job');
      expect(await activity('dead-letter.discarded')).toContainEqual({
        subject_ref: `dead-letter:${id}`,
        changed_fields: { reason: 'Duplicate of a finished job' },
      });
    });

    it('needs a reason of 1 to 500 characters to discard', async () => {
      const id = await deadLetter();
      expect(await refusal(web.discardDeadLetter(f.admin, id, '  '))).toMatchObject({
        code: 'reason-required',
      });
      expect(await refusal(web.discardDeadLetter(f.admin, id, 'x'.repeat(501)))).toMatchObject({
        code: 'reason-required',
      });
    });

    it("answers not found for an unknown id or another organisation's dead letter", async () => {
      const id = await deadLetter();
      const globexAdmin = f.person('globex', f.s.globex.ownerId, 'Admin');
      expect(await refusal(web.retryDeadLetter(globexAdmin, id))).toMatchObject({
        code: 'not-found',
      });
      expect(await refusal(web.retryDeadLetter(f.admin, 'nonsense'))).toMatchObject({
        code: 'not-found',
      });
      expect(
        await refusal(web.discardDeadLetter(f.admin, `${TYPE}.dead/${randomUUID()}`, 'r')),
      ).toMatchObject({ code: 'not-found' });
    });

    it('answers 503 when the install has no job queue', async () => {
      const noQueue = createWebAdmin({ services: f.deps, baseDomain: 'localhost' });
      expect(await refusal(noQueue.deadLetters(f.admin, { limit: 50 }))).toMatchObject({
        code: 'dependency-unavailable',
      });
    });
  });

  describe('organisation settings (CC7, CC8)', () => {
    it("accepts a logoRef only when it is one of this organisation's logos", async () => {
      const org = f.s.acme.organisationId;
      const mine = await f.inOrg('acme', (trx) =>
        insertLogo(trx, { objectKey: `${org}/logo/x`, contentType: 'image/png', sizeBytes: 5 }),
      );
      const theirs = await f.inOrg('globex', (trx) =>
        insertLogo(trx, {
          objectKey: `${f.s.globex.organisationId}/logo/y`,
          contentType: 'image/png',
          sizeBytes: 5,
        }),
      );
      expect(
        await refusal(web.saveOrganisationSettings(f.admin, { logoRef: theirs.logoId })),
      ).toMatchObject({ code: 'validation-failed', errors: [{ field: 'logoRef' }] });
      expect(
        await refusal(web.saveOrganisationSettings(f.admin, { logoRef: 'not-a-logo' })),
      ).toMatchObject({ code: 'validation-failed' });
      const saved = await web.saveOrganisationSettings(f.admin, { logoRef: mine.logoId });
      expect(saved).toMatchObject({ logoRef: mine.logoId });
    });

    it('keeps the setup-guide step and finishing time, and refuses a step outside 1 to 4', async () => {
      await f.su(
        'UPDATE organisations SET setup_guide_completed_at = NULL, setup_guide_step = NULL WHERE organisation_id = $1',
        [f.s.acme.organisationId],
      );
      expect(await refusal(web.saveOrganisationSettings(f.admin, { setupStep: 5 }))).toMatchObject({
        code: 'validation-failed',
        errors: [{ field: 'setupStep' }],
      });
      expect(await web.saveOrganisationSettings(f.admin, { setupStep: 2 })).toMatchObject({
        setupStep: 2,
        setupCompletedAt: null,
      });
      const done = await web.saveOrganisationSettings(f.admin, { setupCompleted: true });
      expect(done.setupCompletedAt).toBeInstanceOf(Date);
      expect(await web.readOrganisationSettings(f.admin)).toMatchObject({
        setupStep: 2,
        setupCompletedAt: done.setupCompletedAt,
      });
    });

    it('shows members the branding only, without the setup guide', async () => {
      const read = await web.readOrganisationSettings(f.contributor);
      expect(Object.keys(read).sort()).toEqual([
        'defaultReviewPeriodDays',
        'logoRef',
        'primaryColour',
      ]);
    });
  });
});
