/**
 * The shell (US3.10; frontend components, AppShell): top bar with the brand, the theme switch and
 * the account menu; navigation (Settings for Admins only), collapsed into a menu button below
 * 768 px; the session-ended banner. Until U18, List and the item pages are U1's.
 */
import { Menu } from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink } from 'react-router';
import { Button } from '../components/ui/button.tsx';
import { Sheet } from '../components/ui/dialog.tsx';
import { authClient } from '../lib/api.ts';
import { useNarrow } from '../lib/media.ts';
import { appStatus } from '../lib/session.ts';
import { UploadDialog } from '../screens/upload/UploadDialog.tsx';
import { cn } from '../lib/utils.ts';
import { canPropose, isAdmin, useApp } from './context.ts';
import { AppRoutes } from './routes.tsx';
import { SessionEndedBanner } from './SessionEndedBanner.tsx';
import { ThemeSwitch } from './ThemeSwitch.tsx';

function NavMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { me } = useApp();
  const links = [
    { to: '/items', label: 'List' },
    { to: '/reviews', label: 'Reviews' },
    ...(canPropose(me) ? [{ to: '/items/new', label: 'New item' }] : []),
    { to: '/account/notifications', label: 'Notifications' },
    ...(isAdmin(me) ? [{ to: '/settings', label: 'Settings' }] : []),
  ];
  return (
    <nav aria-label="Main">
      <ul className="flex flex-col gap-1 md:flex-row md:gap-4">
        {links.map((l) => (
          <li key={l.to}>
            <NavLink
              to={l.to}
              end={l.to === '/items'}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'block rounded px-2 py-1 underline-offset-4 hover:underline',
                  isActive && 'font-semibold underline',
                )
              }
            >
              {l.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function AppShell() {
  const { me, organisation } = useApp();
  const narrow = useNarrow();
  const [menuOpen, setMenuOpen] = useState(false);
  const signOut = async () => {
    await authClient.signOut().catch(() => undefined);
    appStatus.reset();
    window.location.assign('/');
  };
  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:rounded focus:bg-white focus:p-2 dark:focus:bg-slate-900"
      >
        Skip to content
      </a>
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-300 px-4 py-2 dark:border-slate-700">
        {narrow ? (
          <Button variant="ghost" aria-label="Menu" onClick={() => setMenuOpen(true)}>
            <Menu aria-hidden="true" size={20} />
          </Button>
        ) : null}
        <Link to="/items" className="font-semibold">
          {organisation.name}
        </Link>
        {narrow ? null : <NavMenu />}
        <div className="ml-auto flex items-center gap-2">
          {canPropose(me) ? <UploadDialog /> : null}
          <ThemeSwitch />
          <span className="hidden text-sm sm:inline">{me.name ?? me.email}</span>
          <Button variant="outline" data-testid="signout" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </header>
      {narrow ? (
        <Sheet open={menuOpen} onOpenChange={setMenuOpen} title="Menu">
          <NavMenu onNavigate={() => setMenuOpen(false)} />
        </Sheet>
      ) : null}
      <SessionEndedBanner />
      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-6">
        <AppRoutes />
      </main>
    </div>
  );
}
