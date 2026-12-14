/**
 * S14 hosted sign-up (WF8; US7.2), at the bare service address only. The browser checks the
 * address pattern for early feedback; availability is asked 300 ms after typing pauses and only
 * once the address matches (CC11). The server's 422 decides; its field errors show under fields.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText, Field, Input, LiveStatus } from '../../components/ui/field.tsx';
import { api, ApiProblem, query } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';

export const ADDRESS_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CHECK_DELAY_MS = 300;

/** An address suggested from the organisation's name. */
export const addressFrom = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

type Values = { organisationName: string; address: string; adminName: string; adminEmail: string };

export function SignUpPage() {
  const [v, setV] = useState<Values>({
    organisationName: '',
    address: '',
    adminName: '',
    adminEmail: '',
  });
  const [addressEdited, setAddressEdited] = useState(false);
  const [availability, setAvailability] = useState('');
  const [errors, setErrors] = useState<Partial<Record<keyof Values, string>>>({});
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAvailability('');
    if (!ADDRESS_PATTERN.test(v.address)) return;
    const timer = setTimeout(() => {
      api
        .get<{ available: boolean; suggestion?: string }>(
          `/signup/address-availability${query({ address: v.address })}`,
        )
        .then(({ data }) =>
          setAvailability(
            data.available
              ? 'Available'
              : `Taken${data.suggestion ? `, try ${data.suggestion}` : ''}`,
          ),
        )
        .catch((e: unknown) => setAvailability(problemMessage(e)));
    }, CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [v.address]);

  const set = (key: keyof Values, value: string) =>
    setV((old) => ({
      ...old,
      [key]: value,
      ...(key === 'organisationName' && !addressEdited ? { address: addressFrom(value) } : {}),
    }));

  const check = () => {
    const e: Partial<Record<keyof Values, string>> = {};
    if (!v.organisationName.trim() || v.organisationName.length > 120)
      e.organisationName = 'Enter a name of 1 to 120 characters.';
    if (!ADDRESS_PATTERN.test(v.address))
      e.address =
        'Use 3 to 40 lower-case letters, digits or hyphens, starting and ending with a letter or digit.';
    if (!v.adminName.trim()) e.adminName = 'Enter your name.';
    if (!EMAIL.test(v.adminEmail)) e.adminEmail = 'Enter your work email.';
    return e;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    const e = check();
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) {
      document.getElementById(`signup-${first}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const { data } = await api.post<{ url: string }>('/signup', v);
      window.location.assign(`${data.url}/setup`);
    } catch (error) {
      if (error instanceof ApiProblem && error.errors.length > 0)
        setErrors(Object.fromEntries(error.errors.map((f) => [f.field, f.message])));
      else if (
        error instanceof ApiProblem &&
        (error.code === 'address-taken' || error.code === 'address-reserved')
      )
        setErrors({ address: problemMessage(error) });
      else setFailure(problemMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-lg p-6">
      <h1 className="mb-4 text-2xl font-semibold">Create your organisation</h1>
      <form onSubmit={(e) => void submit(e)} noValidate aria-label="Sign up">
        <Field
          id="signup-organisationName"
          label="Organisation name"
          error={errors.organisationName}
        >
          {(p) => (
            <Input
              {...p}
              value={v.organisationName}
              onChange={(e) => set('organisationName', e.target.value)}
            />
          )}
        </Field>
        <Field
          id="signup-address"
          label="Address"
          error={errors.address}
          hint={`${v.address || 'your-address'}.${window.location.host}`}
        >
          {(p) => (
            <Input
              {...p}
              value={v.address}
              onChange={(e) => {
                setAddressEdited(true);
                set('address', e.target.value.toLowerCase());
              }}
            />
          )}
        </Field>
        <LiveStatus message={availability} testId="signup-availability" />
        <Field id="signup-adminName" label="Your name" error={errors.adminName}>
          {(p) => (
            <Input {...p} value={v.adminName} onChange={(e) => set('adminName', e.target.value)} />
          )}
        </Field>
        <Field id="signup-adminEmail" label="Work email" error={errors.adminEmail}>
          {(p) => (
            <Input
              {...p}
              type="email"
              value={v.adminEmail}
              onChange={(e) => set('adminEmail', e.target.value)}
            />
          )}
        </Field>
        <ErrorText>{failure}</ErrorText>
        <Button type="submit" disabled={busy}>
          Create organisation
        </Button>
      </form>
    </main>
  );
}
