import { randomBytes, randomUUID } from 'node:crypto';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAiGateway, tierFor } from '../../src/ai-gateway/complete.ts';
import { insertCredential, saveConfig } from '../../src/ai-gateway/repo.ts';
import { parseKeyring, sealKey } from '../../src/ai-gateway/seal.ts';
import { TASKS } from '../../src/ai-gateway/types.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/**
 * U14 plan Step 3 (performance design, AI call slots for answers; C5 additive): the `search-terms`
 * task on the light tier, and the separate `ask` pool of 6 slots per organisation.
 */
describe('AI gateway: search-terms task and the ask pool', () => {
  let f: U2Fixture;
  let stub: StubProvider;
  const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);
  const registry = new Registry();

  beforeAll(async () => {
    f = await u2Fixture();
    stub = await startStubProvider();
    await f.inOrg('acme', async (trx) => {
      const id = randomUUID();
      const sealed = sealKey(ring, 'test-key-not-real-u14', {
        organisationId: f.s.acme.organisationId,
        credentialId: id,
      });
      await insertCredential(trx, { id, ...sealed, createdBy: f.s.acme.ownerId });
      await saveConfig(trx, {
        main: {
          connection: 'provider',
          provider: 'anthropic',
          endpoint: null,
          model: 'main-model',
          credentialId: id,
        },
        light: {
          connection: 'provider',
          provider: 'anthropic',
          endpoint: null,
          model: 'light-model',
          credentialId: id,
        },
        updatedBy: f.s.acme.ownerId,
      });
    });
  });
  afterAll(async () => {
    await stub.close();
    await f.close();
  });
  beforeEach(() => {
    stub.mode = 'ok';
    stub.delayMs = 0;
    stub.requests.length = 0;
  });

  const gateway = () =>
    createAiGateway({
      db: f.db,
      installMode: 'self-hosted',
      keyring: ring,
      providerBaseURL: { anthropic: `${stub.url}/v1` },
      registry,
    }).forOrganisation(f.s.acme.organisationId);

  it('search-terms is a known task and runs on the light model', async () => {
    expect(TASKS).toContain('search-terms');
    expect(tierFor('search-terms', true)).toBe('light');
    const r = await gateway().complete({ task: 'search-terms', prompt: 'words' });
    expect(r.status).toBe('ok');
    expect(stub.requests[0]?.body.model).toBe('light-model');
  });

  it('the 7th concurrent ask call is unavailable/busy while a shared-pool call still runs', async () => {
    stub.mode = 'slow';
    stub.delayMs = 400;
    const g = gateway();
    const shared = g.complete({ task: 'summarise', prompt: 'p' });
    const asks = Array.from({ length: 7 }, () =>
      g.complete({ task: 'answer', prompt: 'p', pool: 'ask' }),
    );
    const results = await Promise.all(asks);
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(6);
    expect(results.filter((r) => r.status !== 'ok')).toEqual([
      { status: 'unavailable', reason: 'busy' },
    ]);
    expect((await shared).status).toBe('ok');
  });

  it('a call without a pool keeps the shared limit of 4, unaffected by the ask pool', async () => {
    stub.mode = 'slow';
    stub.delayMs = 400;
    const g = gateway();
    const asks = Array.from({ length: 6 }, () =>
      g.complete({ task: 'answer', prompt: 'p', pool: 'ask' }),
    );
    const shared = await Promise.all(
      Array.from({ length: 5 }, () => g.complete({ task: 'extract', prompt: 'p' })),
    );
    expect(shared.filter((r) => r.status === 'ok')).toHaveLength(4);
    expect(shared.filter((r) => r.status !== 'ok')).toEqual([
      { status: 'unavailable', reason: 'rate-limited' },
    ]);
    expect((await Promise.all(asks)).every((r) => r.status === 'ok')).toBe(true);
  });
});
