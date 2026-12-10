import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { propose, proposeInTransaction, requestHash } from '../../src/domain/propose.ts';
import { domainFixture, userPrincipal, type DomainFixture } from './setup.ts';

/** U17 plan Steps 3 to 5, BR4.3: the proposal path split into a part that runs in a caller's transaction. */
describe('proposeInTransaction (U17 BR4.3)', () => {
  let f: DomainFixture;

  beforeAll(async () => {
    f = await domainFixture();
  });
  afterAll(() => f?.close());

  const inOrg = <T>(fn: Parameters<typeof withOrganisation<T>>[2]) =>
    withOrganisation(f.db, f.s.acme.organisationId, fn);
  const options = (key = randomUUID()) => ({ idempotencyKey: key, channel: 'web' as const });
  const count = async () =>
    Number((await f.t.pool('superuser').query(`SELECT count(*) AS n FROM proposals`)).rows[0].n);

  it('raises a proposal inside the caller transaction and commits with it', async () => {
    const before = await count();
    const proposal = await inOrg((trx) =>
      proposeInTransaction(trx, f.contributor, f.createInput(), options()),
    );
    expect(proposal).toMatchObject({
      kind: 'create',
      status: 'open',
      proposerId: f.contributor.id,
    });
    expect(await count()).toBe(before + 1);
  });

  it('rolls the proposal back when the caller transaction rolls back', async () => {
    const before = await count();
    await expect(
      inOrg(async (trx) => {
        await proposeInTransaction(trx, f.contributor, f.createInput(), options());
        throw new Error('caller refused');
      }),
    ).rejects.toThrow('caller refused');
    expect(await count()).toBe(before);
  });

  it('uses the caller-supplied item id for a create', async () => {
    const itemId = randomUUID();
    const proposal = await inOrg((trx) =>
      proposeInTransaction(trx, f.contributor, f.createInput(), {
        ...options(),
        createItemId: itemId,
      }),
    );
    expect(proposal.itemId).toBe(itemId);
  });

  it('with neither override, generates the item id and stores the standard request hash', async () => {
    const input = f.createInput();
    const proposal = await inOrg((trx) =>
      proposeInTransaction(trx, f.contributor, input, options()),
    );
    expect(proposal.itemId).toMatch(/^[0-9a-f-]{36}$/);
    expect(proposal.requestHash).toBe(requestHash(input));
  });

  it('stores a caller-supplied request hash, and a repeat with it replays, a different hash conflicts', async () => {
    const key = randomUUID();
    const first = await inOrg((trx) =>
      proposeInTransaction(trx, f.contributor, f.createInput(), {
        ...options(key),
        requestHash: 'sandbox-hash-1',
      }),
    );
    expect(first.requestHash).toBe('sandbox-hash-1');
    const again = await inOrg((trx) =>
      proposeInTransaction(trx, f.contributor, f.createInput({ title: 'Another title' }), {
        ...options(key),
        requestHash: 'sandbox-hash-1',
      }),
    );
    expect(again.proposalId).toBe(first.proposalId);
    await expect(
      inOrg((trx) =>
        proposeInTransaction(trx, f.contributor, f.createInput(), {
          ...options(key),
          requestHash: 'sandbox-hash-2',
        }),
      ),
    ).rejects.toMatchObject({ code: 'conflict', status: 409 });
  });

  it("refuses a Reader and a bad shape with the proposal path's own problems", async () => {
    const reader = userPrincipal(f.s.acme, f.s.acme.ownerId, 'Reader');
    await expect(
      inOrg((trx) => proposeInTransaction(trx, reader, f.createInput(), options())),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const bad = await inOrg((trx) =>
      proposeInTransaction(trx, f.contributor, f.createInput({ title: '' }), options()),
    ).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(ProblemError);
    expect((bad as ProblemError).code).toBe('validation-failed');
  });

  it('propose() still wraps it: same result as before for a plain call', async () => {
    const key = randomUUID();
    const a = await propose(f.db, f.contributor, f.createInput(), options(key));
    const b = await propose(f.db, f.contributor, f.createInput(), options(key));
    expect(b.proposalId).toBe(a.proposalId);
    await expect(
      propose(f.db, f.contributor, f.createInput({ title: 'Different' }), options(key)),
    ).rejects.toMatchObject({ code: 'conflict' });
  });
});
