/**
 * WF1, the start-up order: the organisation at this address (sign-up at the bare service address,
 * "no organisation", suspended, first-run setup open), then the session, then the caller. An
 * Admin whose organisation has not finished the setup guide is taken to it (AC6.7.3).
 */
import { useCallback, useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { api, ApiProblem } from '../lib/api.ts';
import { hasSession, useAppStatus } from '../lib/session.ts';
import { NoOrganisation } from '../screens/start/NoOrganisation.tsx';
import { SignInPage } from '../screens/start/SignInPage.tsx';
import { SignUpPage } from '../screens/start/SignUpPage.tsx';
import { SuspendedNotice } from '../screens/start/SuspendedNotice.tsx';
import { SetupWizard } from '../screens/setup/SetupWizard.tsx';
import { AppShell } from './AppShell.tsx';
import { AppContext, type Me, type PublicOrganisation } from './context.ts';

type Start =
  | { kind: 'loading' }
  | { kind: 'signup' }
  | { kind: 'none' }
  | { kind: 'suspended'; name?: string }
  | { kind: 'setup-open'; organisation: PublicOrganisation }
  | { kind: 'signed-out'; organisation: PublicOrganisation }
  | {
      kind: 'signed-in';
      organisation: PublicOrganisation;
      me: Me;
      setup: { step: number | null; done: boolean };
    }
  | { kind: 'failed' };

async function start(): Promise<Start> {
  let organisation: PublicOrganisation;
  try {
    organisation = (await api.get<PublicOrganisation>('/organisation/public')).data;
  } catch (error) {
    if (error instanceof ApiProblem && error.code === 'organisation-suspended')
      return { kind: 'suspended' };
    if (!(error instanceof ApiProblem) || error.code !== 'not-found') return { kind: 'failed' };
    const signup = await api.get('/signup').then(
      () => true,
      () => false,
    );
    return { kind: signup ? 'signup' : 'none' };
  }
  if (organisation.status === 'suspended') return { kind: 'suspended', name: organisation.name };
  if (organisation.setupOpen) return { kind: 'setup-open', organisation };
  if (!(await hasSession())) return { kind: 'signed-out', organisation };
  const me = (await api.get<Me>('/me')).data;
  let setup = { step: null as number | null, done: true };
  if (me.role === 'Admin') {
    const s = (
      await api.get<{ setupStep?: number | null; setupCompletedAt?: string | null }>(
        '/settings/organisation',
      )
    ).data;
    setup = { step: s.setupStep ?? null, done: Boolean(s.setupCompletedAt) };
  }
  return { kind: 'signed-in', organisation, me, setup };
}

export function OrganisationGate() {
  const [state, setState] = useState<Start>({ kind: 'loading' });
  const status = useAppStatus();
  const location = useLocation();
  const load = useCallback(() => {
    start().then(setState, () => setState({ kind: 'failed' }));
  }, []);
  useEffect(load, [load]);

  if (status.suspended) return <SuspendedNotice />;
  switch (state.kind) {
    case 'loading':
      return <p className="p-6">Loading…</p>;
    case 'failed':
      return (
        <p role="alert" className="p-6">
          Could not reach the server. Reload the page to try again.
        </p>
      );
    case 'signup':
      return <SignUpPage />;
    case 'none':
      return <NoOrganisation />;
    case 'suspended':
      return <SuspendedNotice {...(state.name ? { name: state.name } : {})} />;
    case 'setup-open':
      return (
        <SetupWizard
          mode="self-hosted"
          organisationName={state.organisation.name}
          onFinished={load}
        />
      );
    case 'signed-out':
      return <SignInPage organisation={state.organisation} onSignedIn={load} />;
    case 'signed-in': {
      const params = new URLSearchParams(location.search);
      if (location.pathname === '/sign-in') {
        // The tab the session-ended banner opened closes itself after sign-in (WF2 step 4).
        if (params.get('close') === '1') window.close();
        return <Navigate to="/" replace />;
      }
      const value = { me: state.me, organisation: state.organisation };
      const guide = !state.setup.done && state.me.role === 'Admin';
      return (
        <AppContext.Provider value={value}>
          {guide ? (
            location.pathname === '/setup' ? (
              <SetupWizard
                mode="hosted"
                organisationName={state.organisation.name}
                startStep={state.setup.step ?? 2}
                onFinished={load}
              />
            ) : (
              <Navigate to="/setup" replace />
            )
          ) : (
            <AppShell />
          )}
        </AppContext.Provider>
      );
    }
  }
}
