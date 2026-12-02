import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getConfig,
  getSealedCredential,
  insertCredential,
  markNeedsReentry,
  recordTest,
  removeConfig,
  saveConfig,
  type ChoiceRow,
} from '../../src/ai-gateway/repo.ts';
import type { OrgTransaction } from '../../src/db/with-organisation.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** U4 repository (BR2.4, BR2.3, R-02): settings and sealed keys inside `withOrganisation`. */
describe('AI gateway repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.su('DELETE FROM ai_model_configs');
    await f.su('DELETE FROM ai_provider_credentials');
  });

  const owner = () => f.s.acme.ownerId;
  const newCredential = async (trx: OrgTransaction) => {
    const id = randomUUID();
    await insertCredential(trx, {
      id,
      keyVersion: 1,
      nonce: randomBytes(12),
      ciphertext: randomBytes(24),
      authTag: randomBytes(16),
      createdBy: owner(),
    });
    return id;
  };
  const provider = (credentialId: string): ChoiceRow => ({
    connection: 'provider',
    provider: 'anthropic',
    endpoint: null,
    model: 'claude-test',
    credentialId,
  });
  const credentialIds = async () =>
    (await f.su('SELECT id FROM ai_provider_credentials ORDER BY created_at')).rows.map(
      (r) => r.id,
    );

  it('reads nothing when the organisation has no settings', async () => {
    expect(await f.inOrg('acme', (trx) => getConfig(trx))).toBeUndefined();
  });

  it('reads the settings with each key status, never the sealed key', async () => {
    const id = await f.inOrg('acme', async (trx) => {
      const c = await newCredential(trx);
      await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
      return c;
    });
    const config = await f.inOrg('acme', (trx) => getConfig(trx));
    expect(config).toMatchObject({
      main: provider(id),
      light: null,
      status: 'untested',
      updatedBy: owner(),
      keys: { [id]: { needsReentry: false } },
    });
    expect(config?.keys[id]?.setAt).toBeInstanceOf(Date);
    expect(JSON.stringify(config)).not.toMatch(/ciphertext|nonce|auth_tag|authTag/);
    // Row-level security: the other organisation sees none of it.
    expect(await f.inOrg('globex', (trx) => getConfig(trx))).toBeUndefined();
  });

  it('replacing a key deletes the old credential in the same transaction (BR2.4)', async () => {
    const first = await f.inOrg('acme', async (trx) => {
      const c = await newCredential(trx);
      await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
      return c;
    });
    // A failing save leaves the old key in place.
    await expect(
      f.inOrg('acme', async (trx) => {
        const c = await newCredential(trx);
        await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    expect(await credentialIds()).toEqual([first]);
    const second = await f.inOrg('acme', async (trx) => {
      const c = await newCredential(trx);
      await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
      return c;
    });
    expect(await credentialIds()).toEqual([second]);
    expect((await f.inOrg('acme', (trx) => getConfig(trx)))?.main.credentialId).toBe(second);
  });

  it('a save resets the status to untested and keeps the light tier optional', async () => {
    await f.inOrg('acme', async (trx) => {
      const c = await newCredential(trx);
      await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
      await recordTest(trx, 'passing', { outcome: 'ok', tier: 'main', durationMs: 5 });
    });
    expect((await f.inOrg('acme', (trx) => getConfig(trx)))?.status).toBe('passing');
    await f.inOrg('acme', async (trx) => {
      const current = await getConfig(trx);
      await saveConfig(trx, {
        main: current!.main,
        light: {
          connection: 'openai-compatible',
          provider: null,
          endpoint: 'https://models.example/v1',
          model: 'llama',
          credentialId: null,
        },
        updatedBy: owner(),
      });
    });
    const after = await f.inOrg('acme', (trx) => getConfig(trx));
    expect(after).toMatchObject({ status: 'untested', light: { model: 'llama' } });
    expect(after?.lastTestResult).toMatchObject({ outcome: 'ok' });
  });

  it('removing the settings deletes the config and every key (BR2.4)', async () => {
    await f.inOrg('acme', async (trx) => {
      const c = await newCredential(trx);
      await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
    });
    await f.inOrg('acme', (trx) => removeConfig(trx));
    expect(await f.inOrg('acme', (trx) => getConfig(trx))).toBeUndefined();
    expect(await credentialIds()).toEqual([]);
  });

  it('markNeedsReentry touches only that credential, and a replaced one not at all', async () => {
    const [main, light] = await f.inOrg('acme', async (trx) => {
      const m = await newCredential(trx);
      const l = await newCredential(trx);
      await saveConfig(trx, {
        main: provider(m),
        light: { ...provider(l), provider: 'openai', model: 'gpt-test' },
        updatedBy: owner(),
      });
      return [m, l];
    });
    expect(await f.inOrg('acme', (trx) => markNeedsReentry(trx, main))).toBe(1);
    const keys = (await f.inOrg('acme', (trx) => getConfig(trx)))!.keys;
    expect(keys[main]?.needsReentry).toBe(true);
    expect(keys[light]?.needsReentry).toBe(false);
    // An id that is gone (replaced in the meantime) or another organisation's marks nothing.
    expect(await f.inOrg('acme', (trx) => markNeedsReentry(trx, randomUUID()))).toBe(0);
    expect(await f.inOrg('globex', (trx) => markNeedsReentry(trx, light))).toBe(0);
  });

  it("reads the sealed parts of one of its own credentials, never another organisation's", async () => {
    const id = await f.inOrg('acme', async (trx) => {
      const c = await newCredential(trx);
      await saveConfig(trx, { main: provider(c), light: null, updatedBy: owner() });
      return c;
    });
    const sealed = await f.inOrg('acme', (trx) => getSealedCredential(trx, id));
    expect(sealed).toMatchObject({ id, keyVersion: 1 });
    expect(sealed?.nonce).toBeInstanceOf(Buffer);
    expect(await f.inOrg('globex', (trx) => getSealedCredential(trx, id))).toBeUndefined();
  });
});
