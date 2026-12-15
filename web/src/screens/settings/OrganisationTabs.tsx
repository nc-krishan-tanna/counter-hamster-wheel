/**
 * Settings tabs over the organisation's own settings and records (WF5): Privacy (presets with a
 * preview, sensitive content, link to the Admin activity record), Brand (logo upload, CC7, and
 * colour with the server's contrast refusal), Background jobs (CC1 to CC3) and Support access
 * (hosted, read-only).
 */
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/button.tsx';
import { ReasonDialog } from '../../components/ui/dialog.tsx';
import {
  ErrorText,
  Field,
  FieldError,
  Input,
  Label,
  LiveStatus,
} from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';

export interface OrgSettings {
  privacyPreset: 'none' | 'gdpr' | 'uk-gdpr';
  sensitiveContentPolicy: 'keep-raw-admin-only' | 'discard-raw-keep-excerpt';
  rawContentRetentionDays: number | null;
  personalDataRequests: boolean;
  logoRef: string | null;
  primaryColour: string | null;
}

const fieldErrors = (e: unknown) =>
  e instanceof ApiProblem ? Object.fromEntries(e.errors.map((f) => [f.field, f.message])) : {};

// Mirrors the server's presets (U2 settings service, BR5.1) for the preview only.
const PRESET_PREVIEW: Record<OrgSettings['privacyPreset'], string> = {
  none: 'Keeps the current settings as they are.',
  gdpr: 'Raw content kept 90 days, sensitive content kept raw for Admins only, personal-data requests on.',
  'uk-gdpr':
    'Raw content kept 90 days, sensitive content kept raw for Admins only, personal-data requests on.',
};

export function PrivacyTab({
  settings,
  onSaved,
}: {
  settings: OrgSettings;
  onSaved(s: OrgSettings): void;
}) {
  const [preset, setPreset] = useState(settings.privacyPreset);
  const [policy, setPolicy] = useState(settings.sensitiveContentPolicy);
  const [existing, setExisting] = useState<'delete' | 'keep' | ''>('');
  const [needExisting, setNeedExisting] = useState('');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const switchingToExcerpts =
    policy === 'discard-raw-keep-excerpt' && settings.sensitiveContentPolicy !== policy;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setStatus('');
    setFailure('');
    if (switchingToExcerpts && !existing)
      return setNeedExisting('Choose what happens to raw content already stored.');
    setNeedExisting('');
    const body = {
      ...(preset !== settings.privacyPreset ? { privacyPreset: preset } : {}),
      ...(policy !== settings.sensitiveContentPolicy ? { sensitiveContentPolicy: policy } : {}),
      ...(switchingToExcerpts ? { existingRawContent: existing } : {}),
    };
    if (Object.keys(body).length === 0) return setStatus('Nothing changed.');
    try {
      const { data } = await api.put<OrgSettings>('/settings/organisation', body);
      onSaved(data);
      setStatus('Privacy settings saved.');
    } catch (e) {
      setFailure(problemMessage(e));
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} noValidate aria-label="Privacy">
      <fieldset className="mb-4">
        <legend className="font-semibold">Privacy preset</legend>
        {(
          [
            ['none', 'None'],
            ['gdpr', 'GDPR'],
            ['uk-gdpr', 'UK GDPR'],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="mr-4 inline-flex items-center gap-1">
            <input
              type="radio"
              name="preset"
              checked={preset === value}
              onChange={() => setPreset(value)}
            />
            {label}
          </label>
        ))}
        <p data-testid="preset-preview" className="mt-1 text-sm">
          {PRESET_PREVIEW[preset]}
        </p>
      </fieldset>
      <fieldset className="mb-4">
        <legend className="font-semibold">Sensitive content</legend>
        <label className="block">
          <input
            type="radio"
            name="policy"
            checked={policy === 'keep-raw-admin-only'}
            onChange={() => setPolicy('keep-raw-admin-only')}
          />{' '}
          Keep raw content, visible to Admins only
        </label>
        <label className="block">
          <input
            type="radio"
            name="policy"
            checked={policy === 'discard-raw-keep-excerpt'}
            onChange={() => setPolicy('discard-raw-keep-excerpt')}
          />{' '}
          Keep excerpts only and discard raw content
        </label>
      </fieldset>
      {switchingToExcerpts ? (
        <fieldset className="mb-4" aria-describedby={needExisting ? 'existing-error' : undefined}>
          <legend className="font-semibold">Raw content already stored</legend>
          <label className="block">
            <input
              type="radio"
              name="existing"
              checked={existing === 'delete'}
              onChange={() => setExisting('delete')}
            />{' '}
            Delete it
          </label>
          <label className="block">
            <input
              type="radio"
              name="existing"
              checked={existing === 'keep'}
              onChange={() => setExisting('keep')}
            />{' '}
            Keep it
          </label>
          <FieldError id="existing-error" message={needExisting} />
        </fieldset>
      ) : null}
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <Button type="submit">Save privacy settings</Button>
      <p className="mt-4">
        <Link className="underline" to="/settings/admin-activity">
          See the Admin activity record
        </Link>
      </p>
    </form>
  );
}

export function BrandTab({
  settings,
  onSaved,
}: {
  settings: OrgSettings;
  onSaved(s: OrgSettings): void;
}) {
  const [logoRef, setLogoRef] = useState<string | null>(null);
  const [colour, setColour] = useState(settings.primaryColour ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setFailure('');
    setErrors({});
    const form = new FormData();
    form.append('file', file);
    try {
      const { data } = await api.post<{ logoRef: string }>('/settings/organisation/logo', form);
      setLogoRef(data.logoRef);
      setStatus('Logo uploaded. Save to use it.');
    } catch (e) {
      setErrors({ logo: problemMessage(e) });
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setStatus('');
    setFailure('');
    if (colour && !/^#[0-9a-fA-F]{6}$/.test(colour))
      return setErrors({ primaryColour: 'Use #rrggbb.' });
    setErrors({});
    const body = {
      ...(logoRef ? { logoRef } : {}),
      ...(colour !== (settings.primaryColour ?? '') ? { primaryColour: colour || null } : {}),
    };
    try {
      const { data } = await api.put<OrgSettings>('/settings/organisation', body);
      onSaved(data);
      setLogoRef(null);
      setStatus('Brand saved.');
    } catch (e) {
      setErrors(fieldErrors(e));
      setFailure(problemMessage(e));
    }
  };
  return (
    <form onSubmit={(e) => void save(e)} noValidate aria-label="Brand">
      {settings.logoRef ? (
        <img src="/v1/organisation/logo" alt="Current logo" className="mb-3 max-h-16" />
      ) : (
        <p className="mb-3 text-sm">No logo yet.</p>
      )}
      <Label htmlFor="brand-logo">Logo</Label>
      <input
        id="brand-logo"
        type="file"
        accept="image/png,image/svg+xml,image/webp"
        className="mb-1 block"
        {...(errors.logo ? { 'aria-invalid': true, 'aria-describedby': 'brand-logo-error' } : {})}
        onChange={(e) => void upload(e.target.files?.[0])}
      />
      <p className="mb-3 text-sm">PNG, SVG or WebP, up to 512 KB.</p>
      <FieldError id="brand-logo-error" message={errors.logo} />
      <Field
        id="brand-colour"
        label="Brand colour"
        error={errors.primaryColour}
        hint="As #rrggbb. It must be readable in light and dark themes."
      >
        {(p) => <Input {...p} value={colour} onChange={(e) => setColour(e.target.value)} />}
      </Field>
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      <Button type="submit">Save brand</Button>
    </form>
  );
}

interface DeadLetter {
  deadLetterId: string;
  type: string;
  error: string;
  attempts: number;
  failedAt: string;
}

export function JobsTab() {
  const list = useResource<{ deadLetters: DeadLetter[] }>('/dead-letters?limit=50');
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const [discarding, setDiscarding] = useState<DeadLetter | null>(null);
  const path = (d: DeadLetter, verb: string) =>
    `/dead-letters/${encodeURIComponent(d.deadLetterId)}/${verb}`;

  if (list.error && !list.data) return <ErrorText>{problemMessage(list.error)}</ErrorText>;
  if (!list.data) return <p>Loading…</p>;
  return (
    <div>
      <LiveStatus message={status} />
      <ErrorText>{failure}</ErrorText>
      {list.data.deadLetters.length === 0 ? (
        <p>No failed background jobs.</p>
      ) : (
        <table className="w-full text-left">
          <thead>
            <tr>
              <th scope="col">Job</th>
              <th scope="col">Error</th>
              <th scope="col">Attempts</th>
              <th scope="col">Failed</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {list.data.deadLetters.map((d) => (
              <tr key={d.deadLetterId} aria-label={d.type}>
                <th scope="row">{d.type}</th>
                <td>{d.error}</td>
                <td>{d.attempts}</td>
                <td>{new Date(d.failedAt).toLocaleString()}</td>
                <td className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setFailure('');
                      api.post(path(d, 'retry'), {}).then(
                        async () => {
                          setStatus(`${d.type} queued to run again.`);
                          await list.reload();
                        },
                        (e: unknown) => setFailure(problemMessage(e)),
                      );
                    }}
                  >
                    Retry<span className="sr-only"> {d.type}</span>
                  </Button>
                  <Button variant="outline" onClick={() => setDiscarding(d)}>
                    Discard<span className="sr-only"> {d.type}</span>
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ReasonDialog
        open={discarding !== null}
        onOpenChange={(open) => !open && setDiscarding(null)}
        title={`Discard ${discarding?.type ?? ''}?`}
        description="The job is dropped for good. Your reason is kept in the Admin activity record."
        confirmLabel="Discard"
        destructive
        onConfirm={async (reason) => {
          const d = discarding;
          if (!d) return;
          try {
            await api.post(path(d, 'discard'), { reason });
          } catch (e) {
            throw new Error(problemMessage(e));
          }
          setStatus(`${d.type} discarded.`);
          await list.reload();
        }}
      />
    </div>
  );
}

export function SupportTab() {
  const log = useResource<{
    entries: {
      supportAccessId: string;
      operatorId: string;
      subjectRef: string;
      reason: string;
      openedAt: string;
    }[];
  }>('/organisation/support-access?limit=50');
  if (log.error) return <ErrorText>{problemMessage(log.error)}</ErrorText>;
  if (!log.data) return <p>Loading…</p>;
  if (log.data.entries.length === 0)
    return <p>The service's operators have not opened anything.</p>;
  return (
    <ul className="flex flex-col gap-1">
      {log.data.entries.map((e) => (
        <li key={e.supportAccessId}>
          {new Date(e.openedAt).toLocaleString()}: operator {e.operatorId} opened {e.subjectRef}.
          Reason: {e.reason}
        </li>
      ))}
    </ul>
  );
}

export function AdminActivityPage() {
  const log = useResource<{
    entries: {
      entryId: string;
      actorId: string;
      action: string;
      subjectRef: string;
      occurredAt: string;
    }[];
  }>('/organisation/admin-activity?limit=100');
  return (
    <section aria-labelledby="activity-heading">
      <h1 id="activity-heading" className="mb-3 text-2xl font-semibold">
        Admin activity
      </h1>
      <Link className="underline" to="/settings">
        Back to settings
      </Link>
      {log.error ? <ErrorText>{problemMessage(log.error)}</ErrorText> : null}
      <ul className="mt-3 flex flex-col gap-1">
        {(log.data?.entries ?? []).map((e) => (
          <li key={e.entryId}>
            {new Date(e.occurredAt).toLocaleString()}: {e.action} on {e.subjectRef} by {e.actorId}
          </li>
        ))}
      </ul>
    </section>
  );
}
