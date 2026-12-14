/**
 * Settings forms shared by Settings (S9) and the setup guide (S12, WF7 step 3): the AI model
 * (U4; the key is write-only), inviting a person (U2), and adding a connection (U8; credentials
 * are tested by the server first and never shown again).
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText, Field, Input, LiveStatus, Select } from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';

const fieldErrors = (e: unknown) =>
  e instanceof ApiProblem ? Object.fromEntries(e.errors.map((f) => [f.field, f.message])) : {};

/** Disabled while in flight; "Still working…" after 5 seconds (frontend components). */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(t);
  }, [busy]);
  return { busy, slow, setBusy };
}

export const ROLES = ['Reader', 'Contributor', 'Approver', 'Admin'] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- AI model ----------

interface ModelView {
  configured: boolean;
  main?: {
    connection: string;
    provider?: string;
    endpoint?: string;
    model: string;
    keyStatus: { set: boolean; setAt?: string };
  };
  lastTestResult?: { outcome: 'ok' | 'error'; message?: string };
}

export function AiModelForm({ onSaved }: { onSaved?: () => void }) {
  const [view, setView] = useState<ModelView>();
  const [connection, setConnection] = useState<'provider' | 'openai-compatible'>('provider');
  const [provider, setProvider] = useState('anthropic');
  const [endpoint, setEndpoint] = useState('');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const { busy, slow, setBusy } = useBusy();

  useEffect(() => {
    api.get<ModelView>('/settings/ai-model').then(
      ({ data }) => {
        setView(data);
        if (data.main) {
          setConnection(data.main.connection as 'provider');
          setProvider(data.main.provider ?? 'anthropic');
          setEndpoint(data.main.endpoint ?? '');
          setModel(data.main.model);
        }
      },
      (e: unknown) => setFailure(problemMessage(e)),
    );
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const e: Record<string, string> = {};
    if (!model.trim()) e['main.model'] = 'Enter the model name.';
    if (connection === 'openai-compatible' && !/^https?:\/\//.test(endpoint))
      e['main.endpoint'] = 'Enter the endpoint address, starting with https://.';
    if (connection === 'provider' && !key && !view?.main?.keyStatus.set)
      e['main.key'] = 'Enter the key.';
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    setBusy(true);
    setFailure('');
    setStatus('Testing…');
    try {
      const main = {
        connection,
        model,
        ...(connection === 'provider' ? { provider } : { endpoint }),
        ...(key ? { key } : {}),
      };
      const { data } = await api.put<ModelView>('/settings/ai-model', { main });
      setView(data);
      setKey('');
      const r = data.lastTestResult;
      setStatus(
        r?.outcome === 'ok'
          ? 'Saved. The connection test passed.'
          : `Saved. The connection test failed: ${r?.message ?? 'no reason given'}`,
      );
      onSaved?.();
    } catch (error) {
      setStatus('');
      setErrors(fieldErrors(error));
      setFailure(problemMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} noValidate aria-label="AI model">
      <Field id="ai-connection" label="Connection">
        {(p) => (
          <Select
            {...p}
            value={connection}
            onChange={(e) => setConnection(e.target.value as 'provider')}
          >
            <option value="provider">Hosted provider</option>
            <option value="openai-compatible">Self-run endpoint</option>
          </Select>
        )}
      </Field>
      {connection === 'provider' ? (
        <Field id="ai-provider" label="Provider">
          {(p) => (
            <Select {...p} value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="anthropic">Anthropic</option>
              <option value="openai">OpenAI</option>
              <option value="google">Google</option>
              <option value="mistral">Mistral</option>
            </Select>
          )}
        </Field>
      ) : (
        <Field id="ai-endpoint" label="Endpoint address" error={errors['main.endpoint']}>
          {(p) => <Input {...p} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />}
        </Field>
      )}
      <Field id="ai-model" label="Model" error={errors['main.model']}>
        {(p) => <Input {...p} value={model} onChange={(e) => setModel(e.target.value)} />}
      </Field>
      <Field
        id="ai-key"
        label={view?.main?.keyStatus.set ? 'Replace key' : 'Key'}
        error={errors['main.key']}
        hint={
          view?.main?.keyStatus.set
            ? `Key set${view.main.keyStatus.setAt ? ` on ${new Date(view.main.keyStatus.setAt).toLocaleDateString()}` : ''}. It is never shown again.`
            : undefined
        }
      >
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        )}
      </Field>
      <LiveStatus message={slow ? 'Still working…' : status} />
      <ErrorText>{failure}</ErrorText>
      <Button type="submit" disabled={busy}>
        Save and test
      </Button>
    </form>
  );
}

// ---------- invite ----------

export function InviteForm({ onInvited }: { onInvited?: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<string>('Contributor');
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  const { busy, setBusy } = useBusy();
  const invite = async (event: FormEvent) => {
    event.preventDefault();
    setStatus('');
    setFailure('');
    if (!EMAIL.test(email)) return setError('Enter an email address.');
    setError('');
    setBusy(true);
    try {
      await api.post('/invitations', { email, role });
      setStatus(`Invitation sent to ${email}.`);
      setEmail('');
      onInvited?.();
    } catch (e) {
      setError(fieldErrors(e).email ?? '');
      setFailure(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void invite(e)} noValidate aria-label="Invite a person">
      <Field id="invite-email" label="Email" error={error}>
        {(p) => (
          <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        )}
      </Field>
      <Field id="invite-role" label="Role">
        {(p) => (
          <Select {...p} value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        )}
      </Field>
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <Button type="submit" disabled={busy}>
        Send invitation
      </Button>
    </form>
  );
}

// ---------- connection ----------

interface Kind {
  kindId: string;
  displayName: string;
  credentialFields: { name: string; label: string; secret: boolean }[];
}

export function ConnectionForm({ onCreated }: { onCreated?: () => void }) {
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [kindId, setKindId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  const { busy, slow, setBusy } = useBusy();
  useEffect(() => {
    api.get<{ connectorKinds: Kind[] }>('/connector-kinds').then(
      ({ data }) => {
        setKinds(data.connectorKinds);
        setKindId(data.connectorKinds[0]?.kindId ?? '');
      },
      (e: unknown) => setFailure(problemMessage(e)),
    );
  }, []);
  const kind = kinds.find((k) => k.kindId === kindId);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    setStatus('');
    setFailure('');
    const e: Record<string, string> = {};
    if (!displayName.trim()) e.displayName = 'Enter a name.';
    for (const f of kind?.credentialFields ?? [])
      if (!credentials[f.name]) e[`credentials.${f.name}`] = `Enter ${f.label}.`;
    setErrors(e);
    if (!kind || Object.keys(e).length > 0) return;
    setBusy(true);
    try {
      await api.post('/connections', { kindId, displayName, credentials });
      setCredentials({});
      setStatus('Connected. The first sync has started.');
      onCreated?.();
    } catch (error) {
      setErrors(fieldErrors(error));
      setFailure(`${problemMessage(error)} Nothing was stored.`);
    } finally {
      setBusy(false);
    }
  };
  if (kinds.length === 0 && !failure)
    return <p>No connector types are available on this install.</p>;
  return (
    <form onSubmit={(e) => void create(e)} noValidate aria-label="Add a connection">
      <Field id="conn-kind" label="Source">
        {(p) => (
          <Select {...p} value={kindId} onChange={(e) => setKindId(e.target.value)}>
            {kinds.map((k) => (
              <option key={k.kindId} value={k.kindId}>
                {k.displayName}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field id="conn-name" label="Name" error={errors.displayName}>
        {(p) => (
          <Input {...p} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        )}
      </Field>
      {kind?.credentialFields.map((f) => (
        <Field
          key={f.name}
          id={`conn-cred-${f.name}`}
          label={f.label}
          error={errors[`credentials.${f.name}`]}
        >
          {(p) => (
            <Input
              {...p}
              type={f.secret ? 'password' : 'text'}
              autoComplete="off"
              value={credentials[f.name] ?? ''}
              onChange={(e) => setCredentials((c) => ({ ...c, [f.name]: e.target.value }))}
            />
          )}
        </Field>
      ))}
      <LiveStatus message={slow ? 'Still working…' : status} />
      <ErrorText>{failure}</ErrorText>
      <Button type="submit" disabled={busy}>
        Test and connect
      </Button>
    </form>
  );
}
