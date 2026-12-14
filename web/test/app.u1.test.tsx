import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../src/app/App.tsx';
import { authClient } from '../src/api.ts';
import { stubFetch } from './fetch-stub.ts';

// U19 moved U1's pages from address fragments to paths (U19 Step 16).
const SESSION = {
  session: { id: 's', userId: 'u1', expiresAt: '2099-01-01T00:00:00.000Z' },
  user: { id: 'u1', email: 'owner@acme.example', name: 'Acme owner' },
};
const ORG = { 'GET /v1/organisation/public': { body: { name: 'Acme', status: 'active' } } };
const ITEM = {
  itemId: 'i1',
  type: 'process',
  title: 'Routed item',
  content: 'c',
  why: null,
  owners: [],
  sources: [],
  lastReviewedAt: null,
  version: { versionNumber: 1 },
  links: { outgoing: [], incoming: [] },
  history: [],
  openProposals: [],
  closedProposals: [],
};

const signedIn = {
  ...ORG,
  'GET /api/auth/get-session': { body: SESSION },
  'GET /v1/me': { body: { kind: 'user', id: 'u1', name: 'Acme owner', role: 'Contributor' } },
  'GET /v1/items': {
    body: { items: [{ itemId: 'i1', type: 'process', title: 'Listed item' }], nextCursor: null },
  },
  'GET /v1/proposals': {
    body: {
      proposals: [
        {
          proposalId: 'p1',
          kind: 'change',
          status: 'open',
          reason: 'Listed proposal',
          origin: 'ai-agent',
          createdAt: '2026-01-01T00:00:00.000Z',
          changes: {},
          assessment: null,
        },
      ],
    },
  },
  'GET /v1/items/i1': { body: ITEM },
  'GET /v1/item-types': { body: { itemTypes: [] } },
  'GET /v1/proposals/p1': {
    body: {
      proposal: {
        proposalId: 'p1',
        kind: 'change',
        status: 'open',
        origin: 'person',
        reason: 'r',
        proposer: { id: 'u2', name: null },
        changes: {},
        assessment: null,
        decision: null,
      },
      currentVersion: null,
      baseVersion: null,
    },
    headers: { etag: '"p1:open"' },
  },
};

describe('page routing', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['/items', 'item-list', 'Listed item'],
    ['/items/new', 'draft-status', ''],
    ['/items/i1', 'item-title', 'Routed item'],
    ['/reviews/p1', 'proposal-reason', 'r'],
  ])('%s shows its page', async (path, testId, text) => {
    window.history.replaceState(null, '', path);
    stubFetch(signedIn);
    render(<App />);
    const element = await screen.findByTestId(testId);
    await expect.poll(() => element.textContent).toContain(text);
    expect(screen.getByTestId('signout')).toBeTruthy();
  });

  it('shows the sign-in page without a session', async () => {
    stubFetch({
      ...ORG,
      'GET /api/auth/get-session': { body: null },
      'POST /api/auth/sign-out': { body: { success: true } },
    });
    // The client keeps one session store per page; ask it to read the session again.
    authClient.$store.notify('$sessionSignal');
    render(<App />);
    expect(await screen.findByTestId('signin-email')).toBeTruthy();
  });
});
