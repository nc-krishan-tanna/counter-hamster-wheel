/** Shared API answers for the U19 screen tests (fetch is stubbed at the API boundary only). */
import { render } from '@testing-library/react';
import { App } from '../../src/app/App.tsx';
import { stubFetch } from '../fetch-stub.ts';

export const SESSION = {
  session: { id: 's', userId: 'u1', expiresAt: '2099-01-01T00:00:00.000Z' },
  user: { id: 'u1', email: 'admin@acme.example', name: 'Ada Admin' },
};
export const PUBLIC_ORG = { name: 'Acme', status: 'active', hosted: false, setupOpen: false };
export const me = (role = 'Admin') => ({
  kind: 'user',
  id: 'u1',
  name: 'Ada Admin',
  email: 'admin@acme.example',
  role,
});
export const SETTINGS = {
  privacyPreset: 'none',
  securityClassifications: [],
  sensitiveContentPolicy: 'keep-raw-admin-only',
  rawContentRetentionDays: null,
  personalDataRequests: false,
  defaultReviewPeriodDays: 180,
  logoRef: null,
  primaryColour: null,
  setupStep: null,
  setupCompletedAt: '2026-01-01T00:00:00.000Z',
};

type Routes = Parameters<typeof stubFetch>[0];

/** A signed-in person of acme with the given role, plus any screen's own routes. */
export function signedIn(role = 'Admin', extra: Routes = {}): Routes {
  return {
    'GET /v1/organisation/public': { body: PUBLIC_ORG },
    'GET /api/auth/get-session': { body: SESSION },
    'GET /v1/me': { body: me(role) },
    'GET /v1/settings/organisation': { body: SETTINGS },
    'GET /v1/items': { body: { items: [], nextCursor: null } },
    'GET /v1/proposals': { body: { proposals: [], nextCursor: null } },
    ...extra,
  };
}

/** Renders the whole app at `path` with these API answers. */
export function boot(path: string, routes: Routes) {
  window.history.replaceState(null, '', path);
  const fetch = stubFetch(routes);
  return { fetch, ...render(<App />) };
}
