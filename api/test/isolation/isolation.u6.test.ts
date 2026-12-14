import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAssessJob } from '../../src/proposals/assess-job.ts';
import { apiFixture, type ApiFixture } from '../http/harness.ts';

/**
 * NFR14.3 for U6: every route, table and job acts as organisation B (Globex) on organisation A's
 * (Acme) proposal, draft and gap request, and gets nothing back and changes nothing.
 * Test names follow `isolation: <METHOD> <path>` / `isolation: table <name>` / `isolation: job <type>`.
 */
describe('U6 organisations kept apart', () => {
  let f: ApiFixture;
  let globex: string;
  let acme: string;
  let proposalId: string;
  let draftId: string;
  let gapId: string;
  let before: unknown;

  beforeAll(async () => {
    f = await apiFixture();
    acme = await f.signIn('acme', 'contributor');
    globex = await f.signIn('globex', 'owner');
    const created = await f.call({
      method: 'POST',
      url: '/v1/proposals',
      cookie: acme,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        kind: 'create',
        reason: 'r',
        changes: {
          title: 'Acme secret',
          type: 'system',
          content: 'Acme secret content',
          owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
        },
      },
    });
    proposalId = created.json().proposalId;
    draftId = (
      await f.call({
        method: 'POST',
        url: '/v1/drafts',
        cookie: acme,
        body: { kind: 'create', changes: { title: 'Acme draft' } },
      })
    ).json().draftId;
    gapId = (
      await f.call({
        method: 'POST',
        url: '/v1/gap-requests',
        cookie: acme,
        headers: { 'idempotency-key': randomUUID() },
        body: { question: 'Acme question' },
      })
    ).json().gapRequestId;
    await f.t
      .pool('superuser')
      .query(
        `INSERT INTO supports (organisation_id, proposal_id, user_id, role_at_support) VALUES ($1, $2, $3, 'admin')`,
        [f.s.acme.organisationId, proposalId, f.s.acme.ownerId],
      );
    before = await snapshot();
  });
  afterAll(() => f?.close());

  const snapshot = async () =>
    (
      await f.t.pool('superuser').query(
        `SELECT (SELECT count(*) FROM proposals WHERE organisation_id = $1) AS proposals,
                (SELECT status FROM proposals WHERE proposal_id = $2) AS status,
                (SELECT revision FROM proposals WHERE proposal_id = $2) AS revision,
                (SELECT count(*) FROM drafts WHERE organisation_id = $1) AS drafts,
                (SELECT count(*) FROM gap_requests WHERE organisation_id = $1 AND status = 'open') AS gaps,
                (SELECT count(*) FROM supports WHERE organisation_id = $1) AS supports,
                (SELECT count(*) FROM approval_parties WHERE organisation_id = $1) AS parties,
                (SELECT count(*) FROM support_settings WHERE organisation_id = $1) AS settings`,
        [f.s.acme.organisationId, proposalId],
      )
    ).rows[0];
  const unchanged = async () => expect(await snapshot()).toEqual(before);
  const asGlobex = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    f.call({
      method,
      url,
      org: 'globex',
      cookie: globex,
      ...(body === undefined ? {} : { body }),
      headers,
    });
  const key = () => ({ 'idempotency-key': randomUUID() });

  it('isolation: PUT /v1/proposals/{proposalId}', async () => {
    const res = await asGlobex(
      'PUT',
      `/v1/proposals/${proposalId}`,
      { changes: { title: 'x' } },
      { 'if-match': `"${proposalId}:open"` },
    );
    expect(res.statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/proposals/{proposalId}/withdrawal', async () => {
    expect((await asGlobex('POST', `/v1/proposals/${proposalId}/withdrawal`)).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/proposals/{proposalId}/support', async () => {
    expect((await asGlobex('POST', `/v1/proposals/${proposalId}/support`, {})).statusCode).toBe(
      404,
    );
    await unchanged();
  });
  it('isolation: GET /v1/settings/support', async () => {
    // Globex has its own settings: the defaults, never Acme's.
    const own = await asGlobex('GET', '/v1/settings/support');
    expect(own.json()).toEqual({ supporterCount: 5, activePeoplePercent: 10 });
  });
  it('isolation: PUT /v1/settings/support', async () => {
    expect(
      (
        await asGlobex('PUT', '/v1/settings/support', {
          supporterCount: 2,
          activePeoplePercent: 50,
        })
      ).statusCode,
    ).toBe(200);
    await unchanged();
  });
  it('isolation: GET /v1/drafts', async () => {
    expect((await asGlobex('GET', '/v1/drafts')).json().drafts).toEqual([]);
  });
  it('isolation: POST /v1/drafts', async () => {
    expect(
      (await asGlobex('POST', '/v1/drafts', { kind: 'create', changes: { title: 'Globex' } }))
        .statusCode,
    ).toBe(201);
    expect(((await snapshot()) as { drafts: string }).drafts).toBe(
      (before as { drafts: string }).drafts,
    );
  });
  it('isolation: GET /v1/drafts/{draftId}', async () => {
    expect((await asGlobex('GET', `/v1/drafts/${draftId}`)).statusCode).toBe(404);
  });
  it('isolation: PUT /v1/drafts/{draftId}', async () => {
    expect(
      (
        await asGlobex('PUT', `/v1/drafts/${draftId}`, {
          kind: 'create',
          changes: { title: 'Taken' },
        })
      ).statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: DELETE /v1/drafts/{draftId}', async () => {
    expect((await asGlobex('DELETE', `/v1/drafts/${draftId}`)).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/drafts/{draftId}/submission', async () => {
    expect(
      (await asGlobex('POST', `/v1/drafts/${draftId}/submission`, { reason: 'r' }, key()))
        .statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: GET /v1/gap-requests', async () => {
    expect((await asGlobex('GET', '/v1/gap-requests')).json().gapRequests).toEqual([]);
  });
  it('isolation: POST /v1/gap-requests', async () => {
    // A gap names a context only of the caller's own organisation.
    const res = await asGlobex(
      'POST',
      '/v1/gap-requests',
      { question: 'Q', nearestContextId: randomUUID() },
      key(),
    );
    expect(res.statusCode).toBe(422);
    await unchanged();
  });
  it('isolation: POST /v1/gap-requests/{gapRequestId}/acceptance', async () => {
    expect((await asGlobex('POST', `/v1/gap-requests/${gapId}/acceptance`)).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /v1/gap-requests/{gapRequestId}/dismissal', async () => {
    expect(
      (await asGlobex('POST', `/v1/gap-requests/${gapId}/dismissal`, { reason: 'r' })).statusCode,
    ).toBe(404);
    await unchanged();
  });
  it('isolation: job proposal.reassess', async () => {
    let assessed = 0;
    const handler = createAssessJob({
      db: f.db,
      assess: async () => {
        assessed += 1;
        throw new Error('must not be assessed');
      },
    });
    await handler({
      jobId: 'proposal.reassess/1',
      organisationId: f.s.globex.organisationId,
      type: 'proposal.reassess',
      version: 1,
      payload: { proposalId, revision: 1 },
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    });
    expect(assessed).toBe(0);
    await unchanged();
  });

  /** As Globex's own connection: no row of Acme's is seen and nothing reaches one. */
  const tableIsHidden = async (table: string) => {
    const client = await f.t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        f.s.globex.organisationId,
      ]);
      // Globex made rows of its own above; none of Acme's is seen.
      expect(
        (
          await client.query(`SELECT 1 FROM ${table} WHERE organisation_id = $1`, [
            f.s.acme.organisationId,
          ])
        ).rows,
      ).toEqual([]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // The statements the role is granted reach no row (an ungranted one is refused instead).
    for (const statement of [
      `DELETE FROM ${table} WHERE organisation_id = '${f.s.acme.organisationId}'`,
      `UPDATE ${table} SET organisation_id = organisation_id WHERE organisation_id = '${f.s.acme.organisationId}'`,
    ]) {
      const c = await f.t.pool('ce_api').connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.organisation_id', $1, true)", [
          f.s.globex.organisationId,
        ]);
        try {
          expect((await c.query(statement)).rowCount).toBe(0);
        } catch (error) {
          expect((error as { code?: string }).code).toBe('42501');
        }
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    }
    await unchanged();
  };
  // One literal name each: the CI isolation check reads the names from the source.
  it('isolation: table approval_parties', () => tableIsHidden('approval_parties'));
  it('isolation: table approvals', () => tableIsHidden('approvals'));
  it('isolation: table change_requests', () => tableIsHidden('change_requests'));
  it('isolation: table supports', () => tableIsHidden('supports'));
  it('isolation: table reassessment_links', () => tableIsHidden('reassessment_links'));
  it('isolation: table drafts', () => tableIsHidden('drafts'));
  it('isolation: table gap_requests', () => tableIsHidden('gap_requests'));
  it('isolation: table support_settings', () => tableIsHidden('support_settings'));
});
