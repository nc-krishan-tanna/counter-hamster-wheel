/**
 * U15 Settings → AI agents (BR4.1, BR4.2; SD6): Admins list agent accounts, create one with a name
 * and a role, and revoke one. The key from create lives only in this component's state while its
 * dialog is open: never in browser storage, the address, the list data or a log (NFR5.10).
 */
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ConfirmDialog, Dialog } from '../../components/ui/dialog.tsx';
import { ErrorText, Field, Input, LiveStatus, Select } from '../../components/ui/field.tsx';
import { api } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { useBusy } from './forms.tsx';

interface Agent {
  serviceAccountId: string;
  name: string;
  role: 'Reader' | 'Contributor';
  status: 'active' | 'deactivated';
  createdAt: string;
  createdBy: string | null;
}

const AGENT_ROLES = ['Reader', 'Contributor'] as const;

function KeyDialog({
  created,
  onDone,
}: {
  created: { name: string; token: string } | null;
  onDone(): void;
}) {
  const [copied, setCopied] = useState('');
  const address = `${window.location.origin}/mcp`;
  const close = () => {
    setCopied('');
    onDone();
  };
  return (
    <Dialog
      open={created !== null}
      onOpenChange={(open) => !open && close()}
      title={`Key for ${created?.name ?? ''}`}
      description="This key is shown only once. Copy it now; if it is lost, revoke the agent and create a new one."
    >
      {created ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Key: <code className="break-all">{created.token}</code>
          </p>
          <div>
            <Button
              variant="outline"
              onClick={() =>
                void navigator.clipboard.writeText(created.token).then(
                  () => setCopied('Key copied.'),
                  () => setCopied('Could not copy; select the key and copy it.'),
                )
              }
            >
              Copy key
            </Button>
          </div>
          <LiveStatus message={copied} />
          <p>
            MCP address: <code className="break-all">{address}</code>
          </p>
          <p>Connect Claude Code with:</p>
          <pre className="overflow-x-auto rounded bg-slate-100 p-2 whitespace-pre-wrap dark:bg-slate-800">
            {`claude mcp add --transport http context-engine ${address} --header "Authorization: Bearer ${created.token}"`}
          </pre>
          <div className="flex justify-end">
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

export function AgentsTab() {
  const agents = useResource<{ serviceAccounts: Agent[] }>('/service-accounts');
  const [name, setName] = useState('');
  const [role, setRole] = useState<string>('Reader');
  const [nameError, setNameError] = useState('');
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [revoking, setRevoking] = useState<Agent | null>(null);
  const { busy, setBusy } = useBusy();

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    setStatus('');
    const trimmed = name.trim();
    if (!trimmed) return setNameError('Enter a name.');
    setNameError('');
    setBusy(true);
    try {
      const { data } = await api.post<{ name: string; token: string }>('/service-accounts', {
        name: trimmed,
        role,
      });
      setCreated({ name: data.name, token: data.token });
      setName('');
      await agents.reload();
    } catch (e) {
      setFailure(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (a: Agent) => {
    setFailure('');
    try {
      await api.delete(`/service-accounts/${a.serviceAccountId}`);
      setStatus(`${a.name} is deactivated.`);
      await agents.reload();
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };

  const list = agents.data?.serviceAccounts ?? [];
  return (
    <div className="flex flex-col gap-6">
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <section aria-labelledby="agents-heading">
        <h2 id="agents-heading" className="mb-2 font-semibold">
          AI agents
        </h2>
        <p className="mb-2 text-sm">
          AI agents read your organisation&apos;s approved knowledge over MCP. Contributors can also
          propose changes, which wait for a person to approve them.
        </p>
        {agents.error ? (
          <div>
            <ErrorText>{problemMessage(agents.error)}</ErrorText>
            <Button variant="outline" onClick={() => void agents.reload()}>
              Retry
            </Button>
          </div>
        ) : agents.data && list.length === 0 ? (
          <p>No AI agents yet. Create one below.</p>
        ) : list.length > 0 ? (
          <table className="w-full text-left">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Created by</th>
                <th scope="col">Created</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.serviceAccountId} aria-label={a.name}>
                  <th scope="row">{a.name}</th>
                  <td>{a.role}</td>
                  <td>{a.status === 'active' ? 'Active' : 'Deactivated'}</td>
                  <td>{a.createdBy ?? 'Unknown'}</td>
                  <td>{new Date(a.createdAt).toLocaleDateString()}</td>
                  <td>
                    {a.status === 'active' ? (
                      <Button variant="outline" onClick={() => setRevoking(a)}>
                        Revoke<span className="sr-only"> {a.name}</span>
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>Loading…</p>
        )}
      </section>
      <section aria-labelledby="agent-create-heading">
        <h2 id="agent-create-heading" className="mb-2 font-semibold">
          Create an AI agent
        </h2>
        <form onSubmit={(e) => void create(e)} noValidate aria-label="Create an AI agent">
          <Field id="agent-name" label="Name" error={nameError}>
            {(p) => (
              <Input
                {...p}
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field id="agent-role" label="Role">
            {(p) => (
              <Select {...p} value={role} onChange={(e) => setRole(e.target.value)}>
                {AGENT_ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </Select>
            )}
          </Field>
          <Button type="submit" disabled={busy}>
            Create agent
          </Button>
        </form>
      </section>
      <KeyDialog created={created} onDone={() => setCreated(null)} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke ${revoking?.name ?? ''}?`}
        description="Its key stops working at once. This cannot be undone; create a new agent to connect again."
        confirmLabel="Revoke"
        onConfirm={() => {
          const a = revoking;
          if (a) void revoke(a);
        }}
      />
    </div>
  );
}
