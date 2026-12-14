import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiFixture, type ApiFixture } from '../http/harness.ts';

/** Step 32: the U6 routes over HTTP (C1 additive); the rules themselves are tested in the domain files. */
describe('U6 routes', () => {
  let f: ApiFixture;
  let owner: string;
  let contributor: string;

  beforeAll(async () => {
    f = await apiFixture();
    owner = await f.signIn('acme', 'owner');
    contributor = await f.signIn('acme', 'contributor');
  });
  afterAll(() => f?.close());

  const raise = async (title: string, cookie = contributor) => {
    const res = await f.call({
      method: 'POST',
      url: '/v1/proposals',
      cookie,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        kind: 'create',
        reason: 'Needed',
        changes: {
          title,
          type: 'glossary-term',
          content: 'A definition',
          owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
        },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { proposalId: string; revision: number; approvalCount: number };
  };
  const detail = async (id: string, cookie = owner) =>
    f.call({ url: `/v1/proposals/${id}`, cookie });

  it('GET /v1/proposals pages by keyset, filters by status and "mine", and shows revision and approvals', async () => {
    const a = await raise('Inbox A');
    await raise('Inbox B');
    const first = await f.call({ url: '/v1/proposals?limit=1', cookie: owner });
    expect(first.statusCode).toBe(200);
    expect(first.json().proposals).toHaveLength(1);
    expect(first.json().nextCursor).toBeTruthy();
    const second = await f.call({
      url: `/v1/proposals?limit=1&cursor=${first.json().nextCursor}`,
      cookie: owner,
    });
    expect(second.json().proposals[0].proposalId).not.toBe(first.json().proposals[0].proposalId);
    const open = await f.call({ url: '/v1/proposals?status=open&limit=200', cookie: owner });
    expect(
      open.json().proposals.find((p: { proposalId: string }) => p.proposalId === a.proposalId),
    ).toMatchObject({
      revision: 1,
      approvalCount: 0,
    });
    const mine = await f.call({ url: '/v1/proposals?mine=true&limit=200', cookie: owner });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().proposals.map((p: { proposalId: string }) => p.proposalId)).toContain(
      a.proposalId,
    );
    expect((await f.call({ url: '/v1/proposals?status=nonsense', cookie: owner })).statusCode).toBe(
      422,
    );
  });

  it('GET /v1/proposals/{id} adds parties, approvals, change requests and support', async () => {
    const p = await raise('Detail');
    const res = await detail(p.proposalId);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe(`"${p.proposalId}:open"`);
    expect(res.json()).toMatchObject({
      parties: [expect.objectContaining({ ownerKind: 'group', approved: false })],
      approvals: [],
      changeRequests: [],
      support: { count: 0, score: 0 },
    });
  });

  it('request changes, PUT resubmission with a fresh ETag, then approve; the decision answers with the new ETag', async () => {
    const p = await raise('Resubmit me');
    const url = `/v1/proposals/${p.proposalId}`;
    const asked = await f.call({
      method: 'POST',
      url: `${url}/decisions`,
      cookie: owner,
      headers: { 'if-match': `"${p.proposalId}:open"` },
      body: { outcome: 'request-changes', comment: 'Rename it' },
    });
    expect(asked.statusCode, asked.body).toBe(201);
    expect(asked.json().proposal.status).toBe('changes-requested');
    const etag = asked.headers.etag as string;
    // Someone else may not resubmit; a stale ETag is 412.
    const body = {
      changes: {
        title: 'Renamed',
        type: 'glossary-term',
        content: 'A definition',
        owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
      },
    };
    expect(
      (await f.call({ method: 'PUT', url, cookie: owner, headers: { 'if-match': etag }, body }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await f.call({
          method: 'PUT',
          url,
          cookie: contributor,
          headers: { 'if-match': '"stale"' },
          body,
        })
      ).statusCode,
    ).toBe(412);
    const done = await f.call({
      method: 'PUT',
      url,
      cookie: contributor,
      headers: { 'if-match': etag },
      body,
    });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ status: 'open', revision: 2 });
    expect(done.headers.etag).toBe(`"${p.proposalId}:open:2:0"`);
    const approved = await f.call({
      method: 'POST',
      url: `${url}/decisions`,
      cookie: owner,
      headers: { 'if-match': done.headers.etag as string },
      body: { outcome: 'approve' },
    });
    expect(approved.statusCode, approved.body).toBe(201);
    expect(approved.json().proposal.status).toBe('approved');
  });

  it('POST withdrawal: the proposer only; then it is final (409)', async () => {
    const p = await raise('Withdraw me');
    const url = `/v1/proposals/${p.proposalId}/withdrawal`;
    expect((await f.call({ method: 'POST', url, cookie: owner })).statusCode).toBe(403);
    const done = await f.call({ method: 'POST', url, cookie: contributor });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().status).toBe('withdrawn');
    expect((await f.call({ method: 'POST', url, cookie: contributor })).statusCode).toBe(409);
  });

  it('POST support once (409 twice), and GET and PUT /v1/settings/support for an Admin only', async () => {
    const p = await raise('Support me');
    const url = `/v1/proposals/${p.proposalId}/support`;
    const first = await f.call({
      method: 'POST',
      url,
      cookie: contributor,
      body: { comment: 'Yes' },
    });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ count: 1 });
    expect((await f.call({ method: 'POST', url, cookie: contributor, body: {} })).statusCode).toBe(
      409,
    );

    expect((await f.call({ url: '/v1/settings/support', cookie: contributor })).statusCode).toBe(
      403,
    );
    expect((await f.call({ url: '/v1/settings/support', cookie: owner })).json()).toEqual({
      supporterCount: 5,
      activePeoplePercent: 10,
    });
    const saved = await f.call({
      method: 'PUT',
      url: '/v1/settings/support',
      cookie: owner,
      body: { supporterCount: 3, activePeoplePercent: 20 },
    });
    expect(saved.json()).toEqual({ supporterCount: 3, activePeoplePercent: 20 });
    const bad = await f.call({
      method: 'PUT',
      url: '/v1/settings/support',
      cookie: owner,
      body: { supporterCount: 0, activePeoplePercent: 20 },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().errors).toEqual([expect.objectContaining({ field: 'supporterCount' })]);
  });

  it('drafts: create, read, replace, list, submit (draft removed, proposal open) and delete; private to the creator', async () => {
    const created = await f.call({
      method: 'POST',
      url: '/v1/drafts',
      cookie: contributor,
      body: {
        kind: 'create',
        changes: {
          title: 'Drafty',
          type: 'glossary-term',
          content: 'x',
          owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
        },
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().draftId as string;
    expect((await f.call({ url: `/v1/drafts/${id}`, cookie: owner })).statusCode).toBe(404);
    expect((await f.call({ url: `/v1/drafts/${id}`, cookie: contributor })).statusCode).toBe(200);
    const replaced = await f.call({
      method: 'PUT',
      url: `/v1/drafts/${id}`,
      cookie: contributor,
      body: {
        kind: 'create',
        changes: {
          title: 'Drafty 2',
          type: 'glossary-term',
          content: 'y',
          owners: [{ kind: 'group', ref_id: f.s.acme.groupId }],
        },
        reason: 'Ready',
      },
    });
    expect(replaced.json().changes.title).toBe('Drafty 2');
    expect(
      (await f.call({ url: '/v1/drafts', cookie: contributor }))
        .json()
        .drafts.map((d: { draftId: string }) => d.draftId),
    ).toContain(id);
    const submitted = await f.call({
      method: 'POST',
      url: `/v1/drafts/${id}/submission`,
      cookie: contributor,
      headers: { 'idempotency-key': randomUUID() },
      body: {},
    });
    expect(submitted.statusCode, submitted.body).toBe(201);
    expect(submitted.json()).toMatchObject({ status: 'open', kind: 'create' });
    expect((await f.call({ url: `/v1/drafts/${id}`, cookie: contributor })).statusCode).toBe(404);
    const other = await f.call({
      method: 'POST',
      url: '/v1/drafts',
      cookie: contributor,
      body: { kind: 'create', changes: {} },
    });
    expect(
      (await f.call({ method: 'DELETE', url: `/v1/drafts/${other.json().draftId}`, cookie: owner }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await f.call({
          method: 'DELETE',
          url: `/v1/drafts/${other.json().draftId}`,
          cookie: contributor,
        })
      ).statusCode,
    ).toBe(204);
  });

  it('gap requests: raise once per key, list for an Admin, accept into a draft, dismiss with a reason', async () => {
    const key = randomUUID();
    const raised = await f.call({
      method: 'POST',
      url: '/v1/gap-requests',
      cookie: contributor,
      headers: { 'idempotency-key': key },
      body: { question: 'Who owns refunds?' },
    });
    expect(raised.statusCode, raised.body).toBe(201);
    const again = await f.call({
      method: 'POST',
      url: '/v1/gap-requests',
      cookie: contributor,
      headers: { 'idempotency-key': key },
      body: { question: 'Who owns refunds?' },
    });
    expect(again.json().gapRequestId).toBe(raised.json().gapRequestId);
    const list = await f.call({ url: '/v1/gap-requests?status=open', cookie: owner });
    expect(list.json().gapRequests.map((g: { gapRequestId: string }) => g.gapRequestId)).toContain(
      raised.json().gapRequestId,
    );
    const accepted = await f.call({
      method: 'POST',
      url: `/v1/gap-requests/${raised.json().gapRequestId}/acceptance`,
      cookie: owner,
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().draft.changes.title).toContain('Who owns refunds?');
    const second = await f.call({
      method: 'POST',
      url: '/v1/gap-requests',
      cookie: contributor,
      headers: { 'idempotency-key': randomUUID() },
      body: { question: 'Already known?' },
    });
    const noReason = await f.call({
      method: 'POST',
      url: `/v1/gap-requests/${second.json().gapRequestId}/dismissal`,
      cookie: owner,
      body: { reason: ' ' },
    });
    expect(noReason.statusCode).toBe(422);
    const dismissed = await f.call({
      method: 'POST',
      url: `/v1/gap-requests/${second.json().gapRequestId}/dismissal`,
      cookie: owner,
      body: { reason: 'In the handbook' },
    });
    expect(dismissed.json()).toMatchObject({ status: 'dismissed' });
  });
});
