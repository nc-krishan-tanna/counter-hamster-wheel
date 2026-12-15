/**
 * 17a Reviews (S4; WF3): inbox filters, the stored assessment reloaded every 5 s for up to a
 * minute, decisions with the ETag, out-of-date version choice, already decided, ETag conflict
 * keeping the reason, Admin override and withdraw. Fetch is stubbed at the API boundary only.
 */
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bodyOf, problem } from '../fetch-stub.ts';
import { expectNoAxeViolations, stubMatchMedia } from '../setup.ts';
import { boot, signedIn } from '../app/fixtures.tsx';

const ASSESSMENT = {
  status: 'complete',
  riskLevel: 'high',
  reasons: ['Changes a safety process'],
  directlyAffected: ['i2'],
  oneLinkFurther: ['i3'],
  contradictions: [],
  assessedAt: '2026-01-01T00:00:00.000Z',
};

const row = (over: Record<string, unknown> = {}) => ({
  proposalId: 'p1',
  kind: 'change',
  itemId: 'i1',
  status: 'open',
  origin: 'ai-agent',
  reason: 'Tighten the wording',
  createdAt: '2026-01-01T00:00:00.000Z',
  changes: { title: 'Fire drill' },
  assessment: ASSESSMENT,
  ...over,
});

const detail = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  body: {
    proposal: {
      ...row(),
      proposer: { id: 'u2', name: 'Pat Proposer' },
      changes: { title: 'Fire drill', content: 'New steps' },
      decision: null,
      ...over,
    },
    currentVersion: { versionId: 'v2', title: 'Fire drill', content: 'Old steps' },
    baseVersion: { versionId: 'v1', title: 'Fire drill', content: 'Old steps' },
    parties: [{ itemId: 'i1', ownerKind: 'user', ownerRef: 'Olu Owner', approved: false }],
    changeRequests: [],
    ...extra,
  },
  headers: { etag: '"p1:1"' },
});

const urls = (fetch: ReturnType<typeof boot>['fetch'], path: string) =>
  fetch.mock.calls
    .map(([input]) => new URL(String(input), 'http://acme.localhost'))
    .filter((u) => u.pathname === path);

afterEach(() => {
  vi.useRealTimers();
});

describe('reviews inbox', () => {
  it('shows what waits for me by default, with risk in words and the origin', async () => {
    const { fetch, container } = boot(
      '/reviews',
      signedIn('Approver', {
        'GET /v1/proposals': { body: { proposals: [row()], nextCursor: null } },
      }),
    );
    const list = await screen.findByTestId('proposal-list');
    expect(within(list).getByRole('link', { name: 'Fire drill' }).getAttribute('href')).toBe(
      '/reviews/p1',
    );
    expect(list.textContent).toContain('Risk HIGH');
    expect(list.textContent).toContain('AI agent');
    expect(urls(fetch, '/v1/proposals')[0]?.searchParams.get('mine')).toBe('true');
    await expectNoAxeViolations(container);
  });

  it('asks for my own proposals under "Raised by me"', async () => {
    const { fetch } = boot('/reviews', signedIn('Contributor'));
    expect(await screen.findByText('Nothing waiting for you.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Raised by me' }));
    await vi.waitFor(() => expect(urls(fetch, '/v1/proposals')).toHaveLength(2));
    const asked = urls(fetch, '/v1/proposals')[1];
    expect(asked?.searchParams.get('proposer')).toBe('me');
    expect(asked?.searchParams.has('mine')).toBe(false);
    expect(await screen.findByText('No proposals.')).toBeTruthy();
  });
});

describe('proposal detail', () => {
  it('shows before and after, reason, approvals and impact', async () => {
    const { container } = boot(
      '/reviews/p1',
      signedIn('Approver', { 'GET /v1/proposals/p1': detail() }),
    );
    expect((await screen.findByTestId('proposal-reason')).textContent).toBe('Tighten the wording');
    const diff = screen.getByTestId('diff');
    expect(diff.textContent).toMatch(/Before: Old steps/);
    expect(diff.textContent).toMatch(/After: New steps/);
    expect(screen.getByTestId('impact').textContent).toMatch(/Risk HIGH.*Changes a safety process/);
    expect(screen.getByText(/Olu Owner: waiting/)).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('stacks the diff on narrow screens', async () => {
    stubMatchMedia(true);
    boot('/reviews/p1', signedIn('Approver', { 'GET /v1/proposals/p1': detail() }));
    const diff = await screen.findByTestId('diff');
    expect(diff.textContent).toMatch(/Removed: Old steps/);
    expect(diff.textContent).toMatch(/Added: New steps/);
  });

  it('reloads the stored assessment every 5 s and never asks for a new one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    const { fetch } = boot(
      '/reviews/p1',
      signedIn('Approver', {
        'GET /v1/proposals/p1': () => (++calls >= 2 ? detail() : detail({ assessment: null })),
      }),
    );
    expect(await screen.findByText('Assessing impact…')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(4900));
    expect(calls).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(100));
    await vi.waitFor(() => expect(calls).toBe(2), { timeout: 200 });
    expect(await screen.findByText('Changes a safety process')).toBeTruthy();
    expect(urls(fetch, '/v1/assessments')).toHaveLength(0);
  });

  it('stops after a minute and lists the direct links instead', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fetch } = boot(
      '/reviews/p1',
      signedIn('Approver', { 'GET /v1/proposals/p1': detail({ assessment: null }) }),
    );
    expect(await screen.findByText('Assessing impact…')).toBeTruthy();
    for (let i = 0; i < 13; i++) await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(await screen.findByText('Impact assessment unavailable right now.')).toBeTruthy();
    const reloads = urls(fetch, '/v1/proposals/p1').length;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(urls(fetch, '/v1/proposals/p1')).toHaveLength(reloads);
    expect(within(screen.getByTestId('impact')).getByRole('link', { name: 'i1' })).toBeTruthy();
  });

  it('approves with the ETag it read', async () => {
    const { fetch } = boot(
      '/reviews/p1',
      signedIn('Approver', {
        'GET /v1/proposals/p1': detail(),
        'POST /v1/proposals/p1/decisions': {
          status: 201,
          body: { proposal: { status: 'approved' } },
        },
      }),
    );
    await userEvent.click(await screen.findByRole('radio', { name: 'Approve' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    expect((await screen.findByTestId('decision-status')).textContent).toBe(
      'Approved. The change is live.',
    );
    const sent = bodyOf(fetch, 'POST /v1/proposals/p1/decisions');
    expect(sent.body).toEqual({ outcome: 'approve' });
    expect(sent.headers.get('if-match')).toBe('"p1:1"');
  });

  it('needs a reason and a confirmation to reject', async () => {
    const { fetch, container } = boot(
      '/reviews/p1',
      signedIn('Approver', {
        'GET /v1/proposals/p1': detail(),
        'POST /v1/proposals/p1/decisions': {
          status: 201,
          body: { proposal: { status: 'rejected' } },
        },
      }),
    );
    await userEvent.click(await screen.findByRole('radio', { name: 'Reject' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    expect(screen.getByText('A reason is required.')).toBeTruthy();
    expect(urls(fetch, '/v1/proposals/p1/decisions')).toHaveLength(0);
    await expectNoAxeViolations(container);
    await userEvent.type(screen.getByLabelText('Reason or comment'), 'Wrong process');
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'POST /v1/proposals/p1/decisions').body).toEqual({
        outcome: 'reject',
        comment: 'Wrong process',
      }),
    );
  });

  it('keeps the typed reason when the proposal changed underneath (ETag conflict)', async () => {
    boot(
      '/reviews/p1',
      signedIn('Approver', {
        'GET /v1/proposals/p1': detail(),
        'POST /v1/proposals/p1/decisions': problem(412, 'precondition-failed'),
      }),
    );
    await userEvent.click(await screen.findByRole('radio', { name: 'Request changes' }));
    await userEvent.type(screen.getByLabelText('Reason or comment'), 'Add the muster point');
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/changed since you opened it/);
    expect((screen.getByLabelText('Reason or comment') as HTMLTextAreaElement).value).toBe(
      'Add the muster point',
    );
  });

  it('says so when someone else decided first, and hides the form', async () => {
    let decided = false;
    boot(
      '/reviews/p1',
      signedIn('Approver', {
        'GET /v1/proposals/p1': () => (decided ? detail({ status: 'approved' }) : detail()),
        'POST /v1/proposals/p1/decisions': () => {
          decided = true;
          return problem(409, 'already-decided');
        },
      }),
    );
    await userEvent.click(await screen.findByRole('radio', { name: 'Approve' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    expect(
      await screen.findByText('This proposal was already decided by someone else.'),
    ).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Decision' })).toBeNull();
  });

  it('asks which version wins before approving an out-of-date proposal', async () => {
    const { fetch } = boot(
      '/reviews/p1',
      signedIn('Approver', {
        'GET /v1/proposals/p1': detail({ status: 'out-of-date' }),
        'POST /v1/proposals/p1/decisions': {
          status: 201,
          body: { proposal: { status: 'approved' } },
        },
      }),
    );
    expect(await screen.findByText(/The item changed after this proposal was raised/)).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    expect(screen.getByText('Choose which version wins first.')).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'The current version' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send decision' }));
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'POST /v1/proposals/p1/decisions').body).toEqual({
        outcome: 'approve',
        winningVersionId: 'v2',
      }),
    );
  });

  it('lets an Admin approve for the owners with a typed reason', async () => {
    const { fetch } = boot(
      '/reviews/p1',
      signedIn('Admin', {
        'GET /v1/proposals/p1': detail(),
        'POST /v1/proposals/p1/decisions': {
          status: 201,
          body: { proposal: { status: 'approved' } },
        },
      }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Decide as Admin (override)' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Olu Owner');
    const confirm = within(dialog).getByRole('button', { name: 'Approve as Admin' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Owner on leave');
    await userEvent.click(confirm);
    await vi.waitFor(() =>
      expect(bodyOf(fetch, 'POST /v1/proposals/p1/decisions').body).toEqual({
        outcome: 'approve',
        comment: 'Owner on leave',
        override: true,
      }),
    );
  });

  it('lets the proposer withdraw', async () => {
    let withdrawn = false;
    const { fetch } = boot(
      '/reviews/p1',
      signedIn('Contributor', {
        'GET /v1/proposals/p1': () =>
          detail({
            proposer: { id: 'u1', name: 'Ada Admin' },
            status: withdrawn ? 'withdrawn' : 'open',
          }),
        'POST /v1/proposals/p1/withdrawal': () => {
          withdrawn = true;
          return { body: row({ status: 'withdrawn' }) };
        },
      }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Withdraw' }));
    expect((await screen.findByTestId('decision-status')).textContent).toBe('Withdrawn.');
    expect(urls(fetch, '/v1/proposals/p1/withdrawal')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });
});
