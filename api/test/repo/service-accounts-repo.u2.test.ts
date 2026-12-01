import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  extractionAccount,
  getServiceAccount,
  insertServiceAccount,
  setServiceAccountStatus,
} from '../../src/identity/repo.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

describe('service accounts repository', () => {
  let f: U2Fixture;
  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f.close());

  async function apiKeyRow() {
    const id = randomUUID();
    await f.su(
      `INSERT INTO apikey (id, "configId", "referenceId", key, enabled, "createdAt", "updatedAt") VALUES ($1, 'default', 'x', $2, true, now(), now())`,
      [id, randomUUID()],
    );
    return id;
  }

  it('creates an agent account with its creator, purpose and role', async () => {
    const apiKeyId = await apiKeyRow();
    const id = randomUUID();
    await f.inOrg('acme', (trx) =>
      insertServiceAccount(trx, {
        serviceAccountId: id,
        name: 'Docs bot',
        role: 'Reader',
        apiKeyId,
        createdBy: f.s.acme.ownerId,
      }),
    );
    expect(await f.inOrg('acme', (trx) => getServiceAccount(trx, id))).toMatchObject({
      serviceAccountId: id,
      name: 'Docs bot',
      role: 'Reader',
      status: 'active',
      purpose: 'agent',
      createdBy: f.s.acme.ownerId,
      apiKeyId,
    });
  });

  it('revokes an account and returns its key id', async () => {
    const result = await f.inOrg('acme', (trx) =>
      setServiceAccountStatus(trx, f.s.acme.agent.serviceAccountId, 'deactivated'),
    );
    expect(result).toEqual({ apiKeyId: f.s.acme.agent.apiKeyId });
    expect(
      await f.inOrg('acme', (trx) => getServiceAccount(trx, f.s.acme.agent.serviceAccountId)),
    ).toMatchObject({ status: 'deactivated' });
  });

  it("cannot see or revoke another organisation's account", async () => {
    expect(
      await f.inOrg('acme', (trx) => getServiceAccount(trx, f.s.globex.agent.serviceAccountId)),
    ).toBeUndefined();
    expect(
      await f.inOrg('acme', (trx) =>
        setServiceAccountStatus(trx, f.s.globex.agent.serviceAccountId, 'deactivated'),
      ),
    ).toBeUndefined();
  });

  it('finds no extraction account where none was created', async () => {
    expect(await f.inOrg('acme', (trx) => extractionAccount(trx))).toBeUndefined();
  });
});
