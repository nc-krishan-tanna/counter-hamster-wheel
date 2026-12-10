import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ServiceDeps } from '../../src/deps.ts';
import { deleteExpiredSandboxes, insertSandbox } from '../../src/simulation/repo.ts';
import { startSimulationTimer } from '../../src/simulation/index.ts';
import type { Assessment } from '../../src/impact-assessment/index.ts';
import type { OrgName } from '../u2-fixture.ts';
import { HOUR, T0, u17Fixture, type U17Fixture } from './setup.ts';

/** U17 plan Steps 18 and 19 (BR2.5, AC3.8.2; NFR14.1): the timer that deletes expired sandboxes. */
describe('sandbox expiry timer', () => {
  let f: U17Fixture;
  let services: ServiceDeps;
  const timers: { stop(): void }[] = [];
  const assessment: Assessment = {
    status: 'complete',
    riskLevel: 'low',
    reasons: [],
    directlyAffected: [],
    oneLinkFurther: [],
    contradictions: [],
    assessedAt: T0,
  };

  beforeAll(async () => {
    f = await u17Fixture();
    services = {
      db: f.db,
      sys: f.sys,
      install: { installMode: 'self-hosted' },
      now: () => new Date(),
    } as unknown as ServiceDeps;
  });
  afterAll(async () => {
    for (const t of timers) t.stop();
    await f.closeAll();
  });
  beforeEach(() => f.su('DELETE FROM sandbox_sessions'));

  /** A timer that never fires by itself; the test calls `tick`. */
  const timer = (over: Partial<Parameters<typeof startSimulationTimer>[0]> = {}) => {
    const t = startSimulationTimer({
      services,
      now: () => new Date(T0.getTime() + 25 * HOUR),
      intervalMs: 3_600_000,
      runAtStart: false,
      ...over,
    });
    timers.push(t);
    return t;
  };
  const sandbox = (org: OrgName, hoursAfterT0: number) => {
    const sandboxId = randomUUID();
    return f
      .inOrg(org, (trx) =>
        insertSandbox(trx, {
          sandboxId,
          userId: org === 'acme' ? f.s.acme.contributorId : f.s.globex.ownerId,
          actorRole: 'contributor',
          changes: [],
          assessment,
          now: new Date(T0.getTime() + hoursAfterT0 * HOUR),
        }),
      )
      .then(() => sandboxId);
  };
  const left = async () =>
    (await f.su('SELECT sandbox_id FROM sandbox_sessions')).rows.map((r) => r.sandbox_id as string);

  it('deletes expired sandboxes in every active organisation, with their runs, and leaves live ones', async () => {
    const oldAcme = await sandbox('acme', 0);
    const oldGlobex = await sandbox('globex', 0);
    const live = await sandbox('acme', 20);
    await f.su(
      `INSERT INTO scenario_runs (sandbox_id, organisation_id, process_item_id, prompt, status)
       VALUES ($1, $2, $3, 'p', 'unavailable')`,
      [oldAcme, f.s.acme.organisationId, randomUUID()],
    );
    expect(await timer().tick()).toBe(2);
    expect(await left()).toEqual([live]);
    expect((await f.su('SELECT 1 FROM scenario_runs')).rows).toEqual([]);
    expect(await left()).not.toContain(oldGlobex);
  });

  it('a second tick finds nothing to delete', async () => {
    await sandbox('acme', 0);
    const t = timer();
    expect(await t.tick()).toBe(1);
    expect(await t.tick()).toBe(0);
  });

  it('two runs at once delete each row once, without error', async () => {
    for (let i = 0; i < 5; i += 1) await sandbox(i % 2 === 0 ? 'acme' : 'globex', 0);
    const [x, y] = await Promise.all([timer().tick(), timer().tick()]);
    expect(x + y).toBe(5);
    expect(await left()).toEqual([]);
  });

  it('a failing organisation does not stop the others, and is logged by code only', async () => {
    await sandbox('acme', 0);
    await sandbox('globex', 0);
    const lines: Record<string, unknown>[] = [];
    let calls = 0;
    const deleted = await timer({
      log: (line) => void lines.push(line),
      deleteExpired: async (trx, now) => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('boom with secret text'), { code: 'XX000' });
        return deleteExpiredSandboxes(trx, now);
      },
    }).tick();
    expect(calls).toBe(2);
    expect(deleted).toBe(1);
    expect(await left()).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ errCode: 'XX000' });
    expect(JSON.stringify(lines)).not.toContain('secret text');
  });

  it('never shows an expired sandbox before the sweep runs: nothing is created or changed by the sweep itself (AC3.8.2)', async () => {
    const live = await sandbox('acme', 20);
    const before = await f.counts();
    await timer().tick();
    expect(await f.counts()).toEqual(before);
    expect(await left()).toEqual([live]);
  });
});
