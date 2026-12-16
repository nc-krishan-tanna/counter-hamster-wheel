import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPrincipal } from '../../src/identity/services.ts';
import { ensureExtractionAccount } from '../extraction/setup.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** U15 SD1 (AC2.11.3, BR1.3): a service account's principal carries the account's purpose. */
describe('U15 principal purpose', () => {
  let f: U2Fixture;

  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f?.close());

  it('an agent account is purpose agent', async () => {
    const p = await loadPrincipal(f.db, {
      kind: 'service-account',
      id: f.s.acme.agent.serviceAccountId,
      organisationId: f.s.acme.organisationId,
    });
    expect(p).toMatchObject({ kind: 'service-account', role: 'Contributor', purpose: 'agent' });
  });

  it('the extraction account is purpose extraction', async () => {
    const extraction = await ensureExtractionAccount(f.su, f.s.acme.organisationId);
    const p = await loadPrincipal(f.db, {
      kind: 'service-account',
      id: extraction.id,
      organisationId: f.s.acme.organisationId,
    });
    expect(p.purpose).toBe('extraction');
  });

  it('a person has no purpose', async () => {
    const p = await loadPrincipal(f.db, {
      kind: 'user',
      id: f.s.acme.ownerId,
      organisationId: f.s.acme.organisationId,
    });
    expect(p.kind).toBe('user');
    expect('purpose' in p).toBe(false);
  });
});
