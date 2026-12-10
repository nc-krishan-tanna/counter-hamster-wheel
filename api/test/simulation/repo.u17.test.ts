import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteExpiredSandboxes,
  deleteSandbox,
  insertScenarioRun,
  insertSandbox,
  openSandbox,
  runsOf,
} from '../../src/simulation/repo.ts';
import type { Assessment } from '../../src/impact-assessment/index.ts';
import type { SandboxChange } from '../../src/simulation/index.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

const HOUR = 3_600_000;
const T0 = new Date('2026-12-10T10:00:00.000Z');
const at = (hours: number) => new Date(T0.getTime() + hours * HOUR);

/** U17 plan Steps 9 to 11 (BR1.2, BR2.5): the sandbox store, always inside an organisation transaction. */
describe('simulation repository', () => {
  let f: U2Fixture;
  let alice: string;
  let bob: string;

  const assessment: Assessment = {
    status: 'complete',
    riskLevel: 'low',
    reasons: [],
    directlyAffected: [],
    oneLinkFurther: [],
    contradictions: [],
    assessedAt: T0,
  };
  const changes: SandboxChange[] = [
    {
      action: 'update',
      itemId: randomUUID(),
      typeKey: 'process',
      title: 'T',
      baseVersionId: randomUUID(),
    },
  ];

  beforeAll(async () => {
    f = await u2Fixture();
    alice = f.s.acme.contributorId;
    bob = f.s.acme.ownerId;
  });
  afterAll(() => f.close());
  beforeEach(() => f.su('DELETE FROM sandbox_sessions'));

  const make = (org: 'acme' | 'globex' = 'acme', user = alice, now = T0) =>
    f.inOrg(org, (trx) =>
      insertSandbox(trx, {
        sandboxId: randomUUID(),
        userId: user,
        actorRole: 'contributor',
        changes,
        assessment,
        now,
      }),
    );
  const open = (id: string, user = alice, now = T0, org: 'acme' | 'globex' = 'acme') =>
    f.inOrg(org, (trx) => openSandbox(trx, id, user, now));

  it('creates a sandbox that expires 24 hours after it was made, and reads it back for its creator', async () => {
    const made = await make();
    expect(made).toMatchObject({ userId: alice, actorRole: 'contributor', changes, createdAt: T0 });
    expect(made.expiresAt).toEqual(at(24));
    const read = await open(made.sandboxId, alice, at(1));
    expect(read).toMatchObject({ sandboxId: made.sandboxId, changes });
    expect(read?.assessment.assessedAt).toEqual(T0);
    expect(read?.assessment.assessedAt).toBeInstanceOf(Date);
  });

  it('reads as missing for another user, another organisation and an expired sandbox (BR1.2)', async () => {
    const made = await make();
    expect(await open(made.sandboxId, bob)).toBeUndefined();
    expect(await open(made.sandboxId, f.s.globex.ownerId, T0, 'globex')).toBeUndefined();
    expect(await open(made.sandboxId, alice, at(24))).toBeUndefined();
    expect(await open(randomUUID())).toBeUndefined();
    // Still stored until the sweep: only the read treats it as gone.
    expect((await f.su('SELECT 1 FROM sandbox_sessions')).rows).toHaveLength(1);
  });

  it('each use moves last_used_at to now and expires_at to 24 hours on (BR2.5)', async () => {
    const made = await make();
    const used = await open(made.sandboxId, alice, at(10));
    expect(used?.lastUsedAt).toEqual(at(10));
    expect(used?.expiresAt).toEqual(at(34));
    // 25 hours after creation but 15 after the last use: still open.
    expect(await open(made.sandboxId, alice, at(25))).toMatchObject({ expiresAt: at(49) });
  });

  it('deleting a sandbox removes its scenario runs; a missing sandbox deletes nothing', async () => {
    const made = await make();
    await f.inOrg('acme', (trx) =>
      insertScenarioRun(trx, {
        sandboxId: made.sandboxId,
        processItemId: randomUUID(),
        prompt: 'p',
        status: 'unavailable',
        citations: [],
        citationsDropped: 0,
        now: T0,
      }),
    );
    expect(await f.inOrg('acme', (trx) => runsOf(trx, made.sandboxId))).toHaveLength(1);
    expect(await f.inOrg('globex', (trx) => deleteSandbox(trx, made.sandboxId))).toBe(false);
    expect(await f.inOrg('acme', (trx) => deleteSandbox(trx, made.sandboxId))).toBe(true);
    expect((await f.su('SELECT 1 FROM scenario_runs')).rows).toEqual([]);
    expect(await f.inOrg('acme', (trx) => deleteSandbox(trx, made.sandboxId))).toBe(false);
  });

  it('stores a run with its citations and returns it as a ScenarioRun', async () => {
    const made = await make();
    const itemId = randomUUID();
    const run = await f.inOrg('acme', (trx) =>
      insertScenarioRun(trx, {
        sandboxId: made.sandboxId,
        processItemId: itemId,
        prompt: 'What now?',
        status: 'complete',
        walkthrough: 'Steps.',
        citations: [{ itemId, usedVersion: 'sandbox', note: 'why' }],
        citationsDropped: 2,
        now: T0,
      }),
    );
    expect(run).toMatchObject({
      sandboxId: made.sandboxId,
      status: 'complete',
      walkthrough: 'Steps.',
      citations: [{ itemId, usedVersion: 'sandbox', note: 'why' }],
      citationsDropped: 2,
      ranAt: T0,
    });
    expect(await f.inOrg('acme', (trx) => runsOf(trx, made.sandboxId))).toEqual([run]);
  });

  it('the expiry delete removes only expired sandboxes of the organisation it runs in (BR2.5)', async () => {
    const old = await make('acme', alice, T0);
    const fresh = await make('acme', alice, at(20));
    const otherOrg = await make('globex', f.s.globex.ownerId, T0);
    const deleted = await f.inOrg('acme', (trx) => deleteExpiredSandboxes(trx, at(25)));
    expect(deleted).toBe(1);
    const left = (await f.su('SELECT sandbox_id FROM sandbox_sessions')).rows.map(
      (r) => r.sandbox_id,
    );
    expect(left.sort()).toEqual([fresh.sandboxId, otherOrg.sandboxId].sort());
    expect(left).not.toContain(old.sandboxId);
  });
});
