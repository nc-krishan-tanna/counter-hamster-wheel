import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { LIMITS } from '../../src/access/rate-limits.ts';
import { limitAnswer } from '../../src/query/limit.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

/** U15 SD4 (BR2.2): one answer limit per organisation, shared by U14's routes and MCP `ask`. */
describe('U15 shared answer limit', () => {
  let f: U2Fixture;
  const as = (org: 'acme' | 'globex'): Principal => ({
    kind: 'service-account',
    id: f.s[org].agent.serviceAccountId,
    role: 'Reader',
    organisationId: f.s[org].organisationId,
    purpose: 'agent',
  });

  beforeAll(async () => {
    f = await u2Fixture();
  });
  afterAll(() => f?.close());

  it('allows 60 answers a minute per organisation, then refuses with retryAfter', async () => {
    await f.su('DELETE FROM rate_limit_counters');
    for (let i = 0; i < LIMITS.askAnswer.max; i++) await limitAnswer(f.db, as('acme'));
    const refused = await limitAnswer(f.db, as('acme')).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'rate-limited', retryAfter: expect.any(Number) });
    expect((refused as { retryAfter: number }).retryAfter).toBeGreaterThan(0);
    expect((refused as { retryAfter: number }).retryAfter).toBeLessThanOrEqual(60);
    // Another organisation keeps its own minute.
    await expect(limitAnswer(f.db, as('globex'))).resolves.toBeUndefined();
  });

  it('the MCP read limit is 300 a minute', () => {
    expect(LIMITS.mcpRead).toEqual({ name: 'mcp_read', windowSeconds: 60, max: 300 });
  });
});
