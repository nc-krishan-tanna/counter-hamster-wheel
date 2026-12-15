import { useState, type FormEvent } from 'react';
import { authClient } from '../api.ts';

/**
 * Email and password sign-in through Better Auth (U1; U19 S15 places it under the organisation's
 * heading). A refusal shows the server's reason in text (AC6.2.3, AC7.3.1).
 */
export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await authClient.signIn.email({ email, password });
      if (!result.error) onSignedIn();
      else if (result.error.status === 429)
        setError('Sign-in is blocked for a while after repeated wrong passwords. Try again later.');
      else if (result.error.status === 403)
        setError('This account is not part of this organisation.');
      else setError('Email or password is wrong, or there is no account here for this email.');
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label="Sign in with email" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Email and password</h2>
      <label className="flex flex-col gap-1">
        Email
        <input
          data-testid="signin-email"
          className="rounded-md border border-slate-400 px-3 py-2 dark:bg-slate-900"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </label>
      <label className="flex flex-col gap-1">
        Password
        <input
          data-testid="signin-password"
          className="rounded-md border border-slate-400 px-3 py-2 dark:bg-slate-900"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      {error && (
        <p role="alert" data-testid="signin-error" className="text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      <button
        data-testid="signin-submit"
        type="submit"
        disabled={busy}
        className="rounded-md bg-blue-700 px-4 py-2 text-white disabled:opacity-60"
      >
        Sign in
      </button>
    </form>
  );
}
