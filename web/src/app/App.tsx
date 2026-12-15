/**
 * The web app (functional spec, Screens): path routes on the organisation's address, the operator
 * console on its own address, and U1's hash links redirected to their paths on load.
 */
import { useState } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { OperatorApp } from '../screens/operator/OperatorApp.tsx';
import { OrganisationGate } from './OrganisationGate.tsx';

/** U1's shared links (`#/items/<id>`, `#/proposals/<id>`, `#/signin`) as paths. */
export function pathFromHash(hash: string): string | null {
  const [, section, id] = hash.replace(/^#/, '').split('/');
  if (section === 'items') return id ? `/items/${id}` : '/items';
  if (section === 'proposals' && id) return `/reviews/${id}`;
  if (section === 'signin') return '/sign-in';
  return null;
}

export function App() {
  const moved = pathFromHash(window.location.hash);
  if (moved) window.history.replaceState(null, '', moved);
  if (window.location.hostname.startsWith('operator.')) return <OperatorApp />;
  return <OrganisationRoutes />;
}

/** A data router, so screens can block navigation (the editor's leave confirmation). */
function OrganisationRoutes() {
  const [router] = useState(() =>
    createBrowserRouter([{ path: '*', element: <OrganisationGate /> }]),
  );
  return <RouterProvider router={router} />;
}
