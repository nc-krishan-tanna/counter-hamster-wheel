/**
 * S18 operator console (WF10; US7.4, US7.5), on the operator address only. It calls the operator
 * API (`/operator/*`, operator.yaml) and never `/v1`. Sign-in is password and authenticator code
 * in one step. Suspend, Reactivate and Open for support each need a typed reason.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ReasonDialog } from '../../components/ui/dialog.tsx';
import { ErrorText, Field, Input } from '../../components/ui/field.tsx';
import { ApiProblem } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';

async function op<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/operator${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiProblem(0, 'network');
  }
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok)
    throw new ApiProblem(res.status, (data as { code?: string } | undefined)?.code ?? 'internal');
  return data as T;
}

interface Org {
  organisationId: string;
  name: string;
  address: string;
  status: 'active' | 'suspended';
  people: number;
  items: number;
  storageBytes: number;
}

export const formatBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : n < 1024 ** 3
        ? `${(n / 1024 ** 2).toFixed(1)} MB`
        : `${(n / 1024 ** 3).toFixed(1)} GB`;

function OperatorSignIn({ onSignedIn }: { onSignedIn(): void }) {
  const [v, setV] = useState({ email: '', password: '', code: '' });
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await op('POST', '/sign-in', v);
      onSignedIn();
    } catch (err) {
      setError(
        err instanceof ApiProblem && err.status === 401
          ? 'Email, password or code is wrong.'
          : problemMessage(err),
      );
    }
  };
  return (
    <form
      onSubmit={(e) => void submit(e)}
      aria-label="Operator sign-in"
      className="mx-auto max-w-md p-6"
    >
      <h1 className="mb-4 text-2xl font-semibold">Operator sign-in</h1>
      <Field id="op-email" label="Email">
        {(p) => (
          <Input
            {...p}
            type="email"
            autoComplete="username"
            value={v.email}
            onChange={(e) => setV({ ...v, email: e.target.value })}
          />
        )}
      </Field>
      <Field id="op-password" label="Password">
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="current-password"
            value={v.password}
            onChange={(e) => setV({ ...v, password: e.target.value })}
          />
        )}
      </Field>
      <Field id="op-code" label="Authenticator code">
        {(p) => (
          <Input
            {...p}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={v.code}
            onChange={(e) => setV({ ...v, code: e.target.value })}
          />
        )}
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type="submit">Sign in</Button>
    </form>
  );
}

function SupportView({
  org,
  sessionId,
  onClose,
}: {
  org: Org;
  sessionId: string;
  onClose(): void;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ itemId: string; title: string }[] | null>(null);
  const [error, setError] = useState('');
  const search = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const data = await op<{ results: { itemId: string; title: string }[] }>(
        'GET',
        `/support-sessions/${sessionId}/items?q=${encodeURIComponent(q)}`,
      );
      setResults(data.results);
    } catch (err) {
      setError(problemMessage(err));
    }
  };
  return (
    <section aria-labelledby="support-heading" className="p-6">
      <p role="note" className="mb-3 rounded border border-amber-500 p-2">
        Support access: recorded and visible to {org.name}&apos;s Admins.
      </p>
      <h2 id="support-heading" className="mb-2 text-xl font-semibold">
        {org.name} (read only)
      </h2>
      <form onSubmit={(e) => void search(e)} aria-label="Search items">
        <Field id="support-q" label="Search approved items">
          {(p) => <Input {...p} value={q} onChange={(e) => setQ(e.target.value)} required />}
        </Field>
        <Button type="submit">Search</Button>
      </form>
      <ErrorText>{error}</ErrorText>
      {results ? (
        results.length ? (
          <ul className="mt-3 list-disc pl-5">
            {results.map((r) => (
              <li key={r.itemId}>{r.title}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-3">No items found.</p>
        )
      ) : null}
      <Button variant="link" onClick={onClose}>
        Back to organisations
      </Button>
    </section>
  );
}

type Action = { kind: 'suspend' | 'reactivate' | 'support'; org: Org };

export function OperatorApp() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [support, setSupport] = useState<{ org: Org; sessionId: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setOrgs(
        (await op<{ organisations: Org[] }>('GET', '/organisations?limit=200')).organisations,
      );
      setSignedIn(true);
    } catch (e) {
      if (e instanceof ApiProblem && e.status === 401) setSignedIn(false);
      else {
        setSignedIn(true);
        setError(problemMessage(e));
      }
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (signedIn === null) return <p className="p-6">Loading…</p>;
  if (!signedIn) return <OperatorSignIn onSignedIn={() => void load()} />;
  if (support) return <SupportView {...support} onClose={() => setSupport(null)} />;

  const confirm = async (reason: string) => {
    if (!action) return;
    const path = `/organisations/${action.org.organisationId}`;
    try {
      if (action.kind === 'support') {
        const s = await op<{ supportSessionId: string }>('POST', `${path}/support-sessions`, {
          reason,
        });
        setSupport({ org: action.org, sessionId: s.supportSessionId });
      } else {
        await op(action.kind === 'suspend' ? 'PUT' : 'DELETE', `${path}/suspension`, { reason });
        await load();
      }
    } catch (e) {
      throw new Error(problemMessage(e));
    }
  };

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="mb-4 text-2xl font-semibold">Organisations</h1>
      <ErrorText>{error}</ErrorText>
      <table className="w-full border-collapse text-left max-md:block">
        <thead className="max-md:sr-only">
          <tr>
            {['Organisation', 'Address', 'People', 'Items', 'Storage', 'Status', 'Actions'].map(
              (h) => (
                <th key={h} scope="col" className="border-b p-2">
                  {h}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody className="max-md:block">
          {orgs.map((o) => (
            <tr
              key={o.organisationId}
              className="max-md:mb-3 max-md:block max-md:rounded max-md:border max-md:p-2"
            >
              <th scope="row" className="p-2 max-md:block">
                {o.name}
              </th>
              <td className="p-2 max-md:block">{o.address}</td>
              <td className="p-2 max-md:block">{o.people} people</td>
              <td className="p-2 max-md:block">{o.items} items</td>
              <td className="p-2 max-md:block">{formatBytes(o.storageBytes ?? 0)}</td>
              <td className="p-2 max-md:block">{o.status === 'active' ? 'Active' : 'Suspended'}</td>
              <td className="flex flex-wrap gap-2 p-2">
                <Button
                  variant="outline"
                  onClick={() =>
                    setAction({ kind: o.status === 'active' ? 'suspend' : 'reactivate', org: o })
                  }
                >
                  {o.status === 'active' ? 'Suspend' : 'Reactivate'}
                  <span className="sr-only"> {o.name}</span>
                </Button>
                <Button variant="outline" onClick={() => setAction({ kind: 'support', org: o })}>
                  Open for support<span className="sr-only"> {o.name}</span>
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ReasonDialog
        open={action !== null}
        onOpenChange={(open) => !open && setAction(null)}
        title={
          action?.kind === 'suspend'
            ? `Suspend ${action.org.name}?`
            : action?.kind === 'reactivate'
              ? `Reactivate ${action.org.name}?`
              : `Open ${action?.org.name ?? ''} for support?`
        }
        description={
          action?.kind === 'support'
            ? 'A 1-hour read-only session opens. Its Admins are told and every read is recorded.'
            : 'The organisation is told. Its knowledge is kept unchanged.'
        }
        confirmLabel={
          action?.kind === 'suspend'
            ? 'Suspend'
            : action?.kind === 'reactivate'
              ? 'Reactivate'
              : 'Open for support'
        }
        destructive={action?.kind === 'suspend'}
        onConfirm={confirm}
      />
    </main>
  );
}
