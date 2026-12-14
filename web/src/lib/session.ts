/**
 * What every screen shares about the session and the organisation (WF2 step 4, WF9): whether the
 * session ended mid-work, and whether the organisation is suspended. Nothing is written to the
 * device. The session check is the authentication library's own (`get-session`).
 */
import { useSyncExternalStore } from 'react';
import { createAuthClient } from 'better-auth/react';

// Look `fetch` up on each call rather than once at load, like every other call on this page.
export const authClient = createAuthClient({
  fetchOptions: { customFetchImpl: (input, init) => fetch(input, init) },
});

/** How often the banner checks for the new session, besides when the tab gets focus. */
export const SESSION_POLL_MS = 5000;

const state = { sessionEnded: false, suspended: false };
const listeners = new Set<() => void>();
let snapshot = { ...state };
const emit = () => {
  snapshot = { ...state };
  for (const l of listeners) l();
};

export const appStatus = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => snapshot,
  markSuspended() {
    state.suspended = true;
    emit();
  },
  /** For tests and sign-out: forget both flags and stop checking. */
  reset() {
    stopChecking();
    state.sessionEnded = false;
    state.suspended = false;
    waiting = undefined;
    emit();
  },
};

let stopChecking: () => void = () => undefined;

export const useAppStatus = () => useSyncExternalStore(appStatus.subscribe, appStatus.get);

export async function hasSession() {
  const res = await authClient.getSession().catch(() => undefined);
  return Boolean(res?.data);
}

let waiting: Promise<void> | undefined;

/**
 * Shows the session-ended banner and resolves once the person has signed in again (checked on
 * focus and every 5 seconds). Every refused request waits on the same promise.
 */
export function waitForSession(): Promise<void> {
  if (waiting) return waiting;
  state.sessionEnded = true;
  emit();
  waiting = new Promise<void>((resolve) => {
    const check = async () => {
      if (!(await hasSession())) return;
      stopChecking();
      state.sessionEnded = false;
      waiting = undefined;
      emit();
      resolve();
    };
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => void check(), SESSION_POLL_MS);
    stopChecking = () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  });
  return waiting;
}
