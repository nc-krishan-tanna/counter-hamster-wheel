/**
 * S12 first-run setup (WF7; US6.7): 1 Sign-in, 2 AI model, 3 First connection, 4 Invite people.
 * Self-hosted: step 1 creates the first Admin (`POST /setup`) and signs them in. Hosted: step 1 was
 * done by sign-up. Any step can be skipped; the step is kept (`setupStep`) so a reload resumes, and
 * finishing records `setupCompleted` so the guide never returns (AC6.7.3).
 */
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText, Field, Input } from '../../components/ui/field.tsx';
import { api, ApiProblem, authClient } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';
import { AiModelForm, ConnectionForm, InviteForm, useBusy } from '../settings/forms.tsx';

const TITLES = [
  'Create the first Admin',
  'Choose the AI model',
  'Connect a first source',
  'Invite people',
];

function FirstAdmin({ onDone }: { onDone(): void }) {
  const [v, setV] = useState({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const { busy, setBusy } = useBusy();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const e: Record<string, string> = {};
    if (!v.name.trim()) e.name = 'Enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) e.email = 'Enter your email.';
    if (v.password.length < 12) e.password = 'Use at least 12 characters.';
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    setBusy(true);
    setFailure('');
    try {
      await api.post('/setup', v);
      await authClient.signIn.email({ email: v.email, password: v.password });
      onDone();
    } catch (error) {
      if (error instanceof ApiProblem)
        setErrors(Object.fromEntries(error.errors.map((f) => [f.field, f.message])));
      setFailure(problemMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label="First Admin">
      <Field id="setup-name" label="Your name" error={errors.name}>
        {(p) => (
          <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        )}
      </Field>
      <Field id="setup-email" label="Email" error={errors.email}>
        {(p) => (
          <Input
            {...p}
            type="email"
            value={v.email}
            onChange={(e) => setV({ ...v, email: e.target.value })}
          />
        )}
      </Field>
      <Field id="setup-password" label="Password" error={errors.password}>
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="new-password"
            value={v.password}
            onChange={(e) => setV({ ...v, password: e.target.value })}
          />
        )}
      </Field>
      <ErrorText>{failure}</ErrorText>
      <Button type="submit" disabled={busy}>
        Create Admin
      </Button>
    </form>
  );
}

export function SetupWizard({
  mode,
  organisationName,
  startStep = 1,
  onFinished,
}: {
  mode: 'self-hosted' | 'hosted';
  organisationName: string;
  startStep?: number;
  onFinished(): void;
}) {
  const [step, setStep] = useState(Math.min(Math.max(startStep, mode === 'hosted' ? 2 : 1), 4));
  const [skipped, setSkipped] = useState<number[]>([]);
  const [failure, setFailure] = useState('');

  const go = async (next: number) => {
    setFailure('');
    try {
      if (next > 4) {
        await api.put('/settings/organisation', { setupCompleted: true });
        onFinished();
        return;
      }
      await api.put('/settings/organisation', { setupStep: next });
      setStep(next);
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };

  if (mode === 'self-hosted' && step === 1)
    return (
      <main className="mx-auto max-w-lg p-6">
        <p className="text-sm">Step 1 of 4</p>
        <h1 className="mb-4 text-2xl font-semibold">Create the first Admin</h1>
        <p className="mb-4">
          You are setting up {organisationName}. The first person becomes its Admin.
        </p>
        <FirstAdmin onDone={onFinished} />
      </main>
    );

  return (
    <main className="mx-auto max-w-lg p-6">
      <p className="text-sm">Step {step} of 4</p>
      <h1 className="mb-4 text-2xl font-semibold">{TITLES[step - 1]}</h1>
      <ol aria-label="Steps" className="mb-4 flex flex-wrap gap-3 text-sm">
        {TITLES.map((t, i) => (
          <li key={t} aria-current={i + 1 === step ? 'step' : undefined}>
            {i + 1}. {t} (
            {i + 1 < step
              ? skipped.includes(i + 1)
                ? 'skipped'
                : 'done'
              : i + 1 === step
                ? 'current'
                : 'to do'}
            )
          </li>
        ))}
      </ol>
      {step === 2 ? <AiModelForm /> : step === 3 ? <ConnectionForm /> : <InviteForm />}
      <ErrorText>{failure}</ErrorText>
      <div className="mt-6 flex flex-wrap gap-2">
        {step > 2 ? (
          <Button variant="outline" onClick={() => void go(step - 1)}>
            Back
          </Button>
        ) : null}
        <Button
          variant="outline"
          onClick={() => {
            setSkipped((s) => [...s, step]);
            void go(step + 1);
          }}
        >
          Skip
        </Button>
        <Button onClick={() => void go(step + 1)}>{step === 4 ? 'Finish' : 'Continue'}</Button>
      </div>
    </main>
  );
}
