/**
 * WF2 step 4 (AC6.1.3): the session ended mid-work. The screen and everything typed stay; sign-in
 * opens in a new tab (which closes itself), and the refused request is repeated once the session
 * is back (`lib/session.ts`). Leaving the page asks for confirmation meanwhile.
 */
import { useEffect } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useAppStatus } from '../lib/session.ts';

export function SessionEndedBanner() {
  const { sessionEnded } = useAppStatus();
  useEffect(() => {
    if (!sessionEnded) return;
    const keep = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', keep);
    return () => window.removeEventListener('beforeunload', keep);
  }, [sessionEnded]);
  if (!sessionEnded) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 border-b border-amber-400 bg-amber-50 px-4 py-3 text-amber-950 dark:bg-amber-950 dark:text-amber-50"
    >
      <p>Your session ended. Sign in again to keep working; your changes are still here.</p>
      <Button variant="outline" onClick={() => window.open('/sign-in?close=1', '_blank')}>
        Sign in again
      </Button>
    </div>
  );
}
