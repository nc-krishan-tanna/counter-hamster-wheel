/**
 * Connections (WF5; AC1.1 to AC1.4, AC1.9): each connection's state in words, add with tested
 * credentials, choose scopes, reconnect, sync now, disable, remove, and an import-only kind's
 * export uploads and reports. Credentials are write-only: only "set" is ever shown (NFR5.3).
 */
import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ConfirmDialog, Dialog } from '../../components/ui/dialog.tsx';
import { ErrorText, Field, Input, Label, LiveStatus } from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { ConnectionForm } from './forms.tsx';

interface Kind {
  kindId: string;
  displayName: string;
  scopeKinds: string[];
  credentialFields: { name: string; label: string; secret: boolean }[];
}
interface Connection {
  connectionId: string;
  kindId: string;
  displayName: string;
  scopes: { scopeId: string }[];
  state: 'active' | 'disabled';
  health: 'waiting-first-sync' | 'ok' | 'failed';
  lastError: { message: string } | null;
  lastSyncAt: string | null;
  failingOverAnHour: boolean;
  providerUnavailable: boolean;
  builtIn: boolean;
  credentialFieldsSet: string[];
}
interface ExportImport {
  exportImportId: string;
  status: string;
  counts: { imported: number; skipped: number } | null;
  problems: { items: { title?: string; reason: string }[]; more: number } | null;
  refusedReason: string | null;
  createdAt: string;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');
// shortcut: the kinds API does not say which kinds take exports; a kind with no credentials is
// treated as import only (ChatGPT projects today). Upgrade when connector-kinds exposes it.
const importOnly = (k: Kind | undefined) => Boolean(k && k.credentialFields.length === 0);

function stateText(c: Connection, kind: Kind | undefined) {
  if (c.state === 'disabled') return 'Disabled';
  if (importOnly(kind)) return 'Import only';
  if (c.health === 'failed')
    return `Failed: ${c.lastError?.message ?? 'no reason given'}. Last good sync ${when(c.lastSyncAt)}`;
  if (c.health === 'waiting-first-sync') return 'Waiting for first sync';
  return `Connected. Last sync ${when(c.lastSyncAt)}`;
}

function ScopesDialog({ c, onDone }: { c: Connection; onDone(message: string): void }) {
  const options = useResource<{ scopeOptions: { scopeId: string; label: string }[] }>(
    `/connections/${c.connectionId}/scope-options`,
  );
  const [chosen, setChosen] = useState(c.scopes.map((s) => s.scopeId));
  const [failure, setFailure] = useState('');
  const save = async () => {
    try {
      await api.patch(`/connections/${c.connectionId}`, { scopes: chosen });
      onDone(`What ${c.displayName} syncs was saved.`);
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };
  return (
    <>
      {options.error ? <ErrorText>{problemMessage(options.error)}</ErrorText> : null}
      {options.data ? (
        <fieldset className="mb-3">
          <legend className="font-semibold">Sync these</legend>
          {options.data.scopeOptions.map((o) => (
            <label key={o.scopeId} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(o.scopeId)}
                onChange={(e) =>
                  setChosen(
                    e.target.checked
                      ? [...chosen, o.scopeId]
                      : chosen.filter((x) => x !== o.scopeId),
                  )
                }
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      ) : (
        <p>Loading…</p>
      )}
      <ErrorText>{failure}</ErrorText>
      <Button onClick={() => void save()}>Save</Button>
    </>
  );
}

function ReconnectDialog({
  c,
  kind,
  onDone,
}: {
  c: Connection;
  kind: Kind;
  onDone(m: string): void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api.patch(`/connections/${c.connectionId}`, { credentials: values });
      onDone(`${c.displayName} reconnected.`);
    } catch (e) {
      if (e instanceof ApiProblem)
        setErrors(Object.fromEntries(e.errors.map((f) => [f.field, f.message])));
      setFailure(`${problemMessage(e)} Nothing was stored.`);
    }
  };
  return (
    <form onSubmit={(e) => void save(e)} noValidate>
      {kind.credentialFields.map((f) => (
        <Field
          key={f.name}
          id={`re-${f.name}`}
          label={f.label}
          error={errors[`credentials.${f.name}`]}
        >
          {(p) => (
            <Input
              {...p}
              type={f.secret ? 'password' : 'text'}
              autoComplete="off"
              value={values[f.name] ?? ''}
              onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
            />
          )}
        </Field>
      ))}
      <ErrorText>{failure}</ErrorText>
      <Button type="submit">Test and save</Button>
    </form>
  );
}

function ImportsDialog({ c }: { c: Connection }) {
  const imports = useResource<{ imports: ExportImport[] }>(
    `/connections/${c.connectionId}/exports`,
  );
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const upload = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    if (!file) return setFailure('Choose the export file.');
    const form = new FormData();
    form.append('file', file);
    try {
      await api.post(`/connections/${c.connectionId}/exports`, form, {
        headers: { 'idempotency-key': crypto.randomUUID() },
      });
      setStatus('Export uploaded. Its report appears below once it is read.');
      await imports.reload();
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };
  return (
    <div>
      <form onSubmit={(e) => void upload(e)} noValidate className="mb-4">
        <Label htmlFor="export-file">Export file (.zip)</Label>
        <input
          id="export-file"
          type="file"
          accept=".zip"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <Button type="submit" className="mt-2">
          Upload export
        </Button>
        <LiveStatus message={status} />
        <ErrorText>{failure}</ErrorText>
      </form>
      {imports.error ? <ErrorText>{problemMessage(imports.error)}</ErrorText> : null}
      <ul className="flex flex-col gap-2">
        {(imports.data?.imports ?? []).map((i) => (
          <li key={i.exportImportId}>
            {new Date(i.createdAt).toLocaleString()} · {i.status}
            {i.counts ? ` · ${i.counts.imported} imported, ${i.counts.skipped} skipped` : ''}
            {i.refusedReason ? ` · refused: ${i.refusedReason}` : ''}
            {i.problems?.items.length ? (
              <ul className="list-disc pl-5 text-sm">
                {i.problems.items.map((p, n) => (
                  <li key={n}>
                    {p.title ?? 'A conversation'}: {p.reason}
                  </li>
                ))}
                {i.problems.more ? <li>and {i.problems.more} more</li> : null}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

type Open =
  { kind: 'scopes' | 'reconnect' | 'imports' | 'remove'; c: Connection } | { kind: 'add' } | null;

export function ConnectionsTab() {
  const list = useResource<{ connections: Connection[]; banner: string[] }>('/connections');
  const kinds = useResource<{ connectorKinds: Kind[] }>('/connector-kinds');
  const [open, setOpen] = useState<Open>(null);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const kindOf = (c: Connection) => kinds.data?.connectorKinds.find((k) => k.kindId === c.kindId);

  const act = async (c: Connection, run: () => Promise<unknown>, done: string) => {
    setFailure('');
    try {
      await run();
      setStatus(done);
      await list.reload();
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };
  const finish = (message: string) => {
    setOpen(null);
    setStatus(message);
    void list.reload();
  };

  if (list.error && !list.data)
    return (
      <div>
        <ErrorText>{problemMessage(list.error)}</ErrorText>
        <Button variant="outline" onClick={() => void list.reload()}>
          Retry
        </Button>
      </div>
    );
  if (!list.data) return <p>Loading…</p>;

  return (
    <div>
      {list.data.banner.length > 0 ? (
        <p role="alert" className="mb-3 rounded border border-red-600 p-2">
          Failing for over an hour: {list.data.banner.join(', ')}.
        </p>
      ) : null}
      <Button className="mb-3" onClick={() => setOpen({ kind: 'add' })}>
        Add a connection
      </Button>
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <ul data-testid="connections" className="flex flex-col gap-3">
        {list.data.connections.map((c) => {
          const kind = kindOf(c);
          const onlyImports = importOnly(kind);
          return (
            <li
              key={c.connectionId}
              aria-label={c.displayName}
              className="rounded border border-slate-300 p-3 dark:border-slate-700"
            >
              <h2 className="font-semibold">
                {c.displayName}{' '}
                <span className="text-sm font-normal">({kind?.displayName ?? c.kindId})</span>
              </h2>
              <p>{stateText(c, kind)}</p>
              {c.failingOverAnHour ? <p>Failing for over an hour.</p> : null}
              {c.providerUnavailable ? <p>The provider is not answering right now.</p> : null}
              {kind?.credentialFields.length ? (
                <p className="text-sm">
                  {kind.credentialFields
                    .map(
                      (f) =>
                        `${f.label}: ${c.credentialFieldsSet.includes(f.name) ? 'set' : 'not set'}`,
                    )
                    .join(' · ')}
                </p>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2">
                {!onlyImports && !c.builtIn && c.state === 'active' ? (
                  <Button
                    variant="outline"
                    onClick={() =>
                      void act(
                        c,
                        () => api.post(`/connections/${c.connectionId}/sync`, {}),
                        `Sync queued for ${c.displayName}.`,
                      )
                    }
                  >
                    Sync now<span className="sr-only"> {c.displayName}</span>
                  </Button>
                ) : null}
                {!onlyImports && kind?.scopeKinds.length ? (
                  <Button variant="outline" onClick={() => setOpen({ kind: 'scopes', c })}>
                    Choose what to sync<span className="sr-only"> for {c.displayName}</span>
                  </Button>
                ) : null}
                {kind?.credentialFields.length ? (
                  <Button variant="outline" onClick={() => setOpen({ kind: 'reconnect', c })}>
                    Reconnect<span className="sr-only"> {c.displayName}</span>
                  </Button>
                ) : null}
                {onlyImports ? (
                  <Button variant="outline" onClick={() => setOpen({ kind: 'imports', c })}>
                    Imports<span className="sr-only"> for {c.displayName}</span>
                  </Button>
                ) : null}
                {!c.builtIn ? (
                  <Button
                    variant="outline"
                    onClick={() =>
                      void act(
                        c,
                        () =>
                          api.patch(`/connections/${c.connectionId}`, {
                            state: c.state === 'active' ? 'disabled' : 'active',
                          }),
                        `${c.displayName} ${c.state === 'active' ? 'disabled' : 'enabled'}.`,
                      )
                    }
                  >
                    {c.state === 'active' ? 'Disable' : 'Enable'}
                    <span className="sr-only"> {c.displayName}</span>
                  </Button>
                ) : null}
                {!c.builtIn ? (
                  <Button variant="destructive" onClick={() => setOpen({ kind: 'remove', c })}>
                    Remove<span className="sr-only"> {c.displayName}</span>
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <Dialog
        open={open?.kind === 'add'}
        onOpenChange={() => setOpen(null)}
        title="Add a connection"
      >
        <ConnectionForm onCreated={() => finish('Connected. The first sync has started.')} />
      </Dialog>
      {open && open.kind === 'scopes' ? (
        <Dialog open onOpenChange={() => setOpen(null)} title={`What ${open.c.displayName} syncs`}>
          <ScopesDialog c={open.c} onDone={finish} />
        </Dialog>
      ) : null}
      {open && open.kind === 'reconnect' && kindOf(open.c) ? (
        <Dialog open onOpenChange={() => setOpen(null)} title={`Reconnect ${open.c.displayName}`}>
          <ReconnectDialog c={open.c} kind={kindOf(open.c) as Kind} onDone={finish} />
        </Dialog>
      ) : null}
      {open && open.kind === 'imports' ? (
        <Dialog open onOpenChange={() => setOpen(null)} title={`Imports for ${open.c.displayName}`}>
          <ImportsDialog c={open.c} />
        </Dialog>
      ) : null}
      {open && open.kind === 'remove' ? (
        <ConfirmDialog
          open
          onOpenChange={() => setOpen(null)}
          title={`Remove ${open.c.displayName}?`}
          description="Its credentials and synced content are deleted. This cannot be undone."
          confirmLabel="Remove"
          onConfirm={() => {
            const c = open.c;
            setOpen(null);
            void act(
              c,
              () => api.delete(`/connections/${c.connectionId}`),
              `${c.displayName} removed.`,
            );
          }}
        />
      ) : null}
    </div>
  );
}
