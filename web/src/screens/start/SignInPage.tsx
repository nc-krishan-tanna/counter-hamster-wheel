/**
 * Sign-in (S15; WF2): the heading names the organisation; Google, Microsoft or email and password
 * through the authentication library (no password handling here, AC6.2.2). Google and Microsoft
 * return to the path asked for. "Wrong organisation?" only on the hosted service (AC7.3.2).
 */
import { useState } from 'react';
import type { PublicOrganisation } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText } from '../../components/ui/field.tsx';
import { authClient } from '../../lib/api.ts';
import { SignIn } from '../../pages/SignIn.tsx';

export function SignInPage({
  organisation,
  onSignedIn,
}: {
  organisation: PublicOrganisation;
  onSignedIn(): void;
}) {
  const [error, setError] = useState('');
  const social = async (provider: 'google' | 'microsoft') => {
    setError('');
    const back = window.location.pathname === '/sign-in' ? '/' : window.location.pathname;
    const res = await authClient.signIn
      .social({ provider, callbackURL: back + window.location.search })
      .catch(() => ({ error: { message: '' } }));
    if (res && 'error' in res && res.error) setError('That sign-in method is not available here.');
  };
  const bare = window.location.host.split('.').slice(1).join('.');
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-6">
      <h1 className="text-2xl font-semibold">Sign in to {organisation.name}</h1>
      <Button variant="outline" onClick={() => void social('google')}>
        Continue with Google
      </Button>
      <Button variant="outline" onClick={() => void social('microsoft')}>
        Continue with Microsoft
      </Button>
      <ErrorText>{error}</ErrorText>
      <SignIn onSignedIn={onSignedIn} />
      {organisation.hosted ? (
        <p className="text-sm">
          Wrong organisation?{' '}
          <a className="underline" href={`${window.location.protocol}//${bare}/`}>
            Go to the service&apos;s own address
          </a>
          .
        </p>
      ) : null}
    </main>
  );
}
