import { randomBytes, randomUUID } from 'node:crypto';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAiGateway } from '../../src/ai-gateway/complete.ts';
import { insertCredential, saveConfig } from '../../src/ai-gateway/repo.ts';
import { parseKeyring, sealKey } from '../../src/ai-gateway/seal.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/**
 * U9 plan Step 3 (scalability design SD1): `pool: 'extraction'` allows 2 calls at once per
 * organisation and also takes a slot of the shared pool of 4; a full pool is unavailable/busy for
 * extraction (and Ask), rate-limited for every other caller as before; Ask's 6 slots are untouched.
 */
describe('AI gateway: the extraction pool', () => {
  let f: U2Fixture;
  let stub: StubProvider;
  const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);

  beforeAll(async () => {
    f = await u2Fixture();
    stub = await startStubProvider();
    await f.inOrg('acme', async (trx) => {
      const id = randomUUID();
      const sealed = sealKey(ring, 'test-key-not-real-u9', {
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
        light: null,
        updatedBy: f.s.acme.ownerId,
      });
    });
  });
  afterAll(async () => {
    await stub.close();
    await f.close();
  });
  beforeEach(() => {
    stub.mode = 'slow';
    stub.delayMs = 600;
    stub.requests.length = 0;
  });

  const gateway = () =>
    createAiGateway({
      db: f.db,
      installMode: 'self-hosted',
      keyring: ring,
      providerBaseURL: { anthropic: `${stub.url}/v1` },
      registry: new Registry(),
    }).forOrganisation(f.s.acme.organisationId);

  it('runs 2 extraction calls at once and answers the 3rd unavailable/busy', async () => {
    const g = gateway();
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        g.complete({ task: 'extract', prompt: 'p', pool: 'extraction' }),
      ),
    );
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(2);
    expect(results.filter((r) => r.status !== 'ok')).toEqual([
      { status: 'unavailable', reason: 'busy' },
    ]);
  });

  it('takes a shared slot too: 2 extraction calls leave 2 shared slots for everyone else', async () => {
    const g = gateway();
    const extraction = Array.from({ length: 2 }, () =>
      g.complete({ task: 'extract', prompt: 'p', pool: 'extraction' }),
    );
    // Both extraction calls hold their slots before anyone else asks.
    await vi.waitFor(() => expect(stub.requests).toHaveLength(2));
    const shared = await Promise.all(
      Array.from({ length: 3 }, () => g.complete({ task: 'summarise', prompt: 'p' })),
    );
    expect(shared.filter((r) => r.status === 'ok')).toHaveLength(2);
    expect(shared.filter((r) => r.status !== 'ok')).toEqual([
      { status: 'unavailable', reason: 'rate-limited' },
    ]);
    expect((await Promise.all(extraction)).every((r) => r.status === 'ok')).toBe(true);
  });

  it('a full shared pool is busy for extraction and still rate-limited for other callers', async () => {
    const g = gateway();
    const shared = Array.from({ length: 4 }, () => g.complete({ task: 'summarise', prompt: 'p' }));
    await vi.waitFor(() => expect(stub.requests).toHaveLength(4));
    const [extraction, other] = await Promise.all([
      g.complete({ task: 'extract', prompt: 'p', pool: 'extraction' }),
      g.complete({ task: 'contradiction', prompt: 'p' }),
    ]);
    expect(extraction).toEqual({ status: 'unavailable', reason: 'busy' });
    expect(other).toEqual({ status: 'unavailable', reason: 'rate-limited' });
    expect((await Promise.all(shared)).every((r) => r.status === 'ok')).toBe(true);
  });

  it('leaves the ask pool of 6 alone while extraction runs', async () => {
    const g = gateway();
    const extraction = Array.from({ length: 2 }, () =>
      g.complete({ task: 'extract', prompt: 'p', pool: 'extraction' }),
    );
    const asks = await Promise.all(
      Array.from({ length: 6 }, () => g.complete({ task: 'answer', prompt: 'p', pool: 'ask' })),
    );
    expect(asks.every((r) => r.status === 'ok')).toBe(true);
    expect((await Promise.all(extraction)).every((r) => r.status === 'ok')).toBe(true);
  });

  it('frees both slots when an extraction call fails', async () => {
    stub.mode = '500';
    const g = gateway();
    await Promise.all(
      Array.from({ length: 2 }, () =>
        g.complete({ task: 'extract', prompt: 'p', pool: 'extraction' }),
      ),
    );
    stub.mode = 'ok';
    const again = await Promise.all(
      Array.from({ length: 2 }, () =>
        g.complete({ task: 'extract', prompt: 'p', pool: 'extraction' }),
      ),
    );
    expect(again.every((r) => r.status === 'ok')).toBe(true);
  });
});
