/**
 * S5 editor (WF4): new item, change to an item, and revise a proposal (`?revise=<proposalId>`;
 * the draft carries `proposalId`, CC13). A draft is saved 2 s after typing pauses; the impact is
 * previewed 3 s after a pause when the title, content, type or links changed, and not again
 * before a 429's `Retry-After`. Submit checks required fields first, then sends
 * `POST /drafts/{id}/submission` in every mode. Leaving with an unsaved change asks first.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import { canPropose, useApp } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { ConfirmDialog } from '../../components/ui/dialog.tsx';
import {
  ErrorText,
  Field,
  Input,
  LiveStatus,
  Select,
  Textarea,
} from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';
import { RiskBadge, type Assessment } from '../reviews/parts.tsx';
import { OwnerPicker, type Owner } from './OwnerPicker.tsx';
import { RichTextField, type Mentioned } from './RichTextField.tsx';

export const DRAFT_DELAY_MS = 2000;
/** Wait before trying a failed draft save again. */
export const SAVE_RETRY_MS = 5000;
export const PREVIEW_DELAY_MS = 3000;
const LINK_TYPE = 'relates-to';

interface TypeField {
  key: string;
  label: string;
  kind: 'text' | 'long-text' | 'number' | 'date' | 'choice' | 'person' | 'item';
  required: boolean;
  choices?: string[];
}
interface ItemType {
  typeKey: string;
  name: string;
  status?: string;
  fields: TypeField[];
}
interface Values {
  title: string;
  type: string;
  content: string;
  why: string;
  reviewPeriod: string;
  typeFields: Record<string, string>;
  owner: Owner | null;
  mentions: Mentioned[];
  ticked: string[];
}
interface Changes {
  title?: string;
  type?: string;
  content?: string;
  why?: string | null;
  owners?: { kind: string; ref_id?: string; refId?: string; name?: string | null }[];
  typeFields?: Record<string, unknown>;
  reviewPeriodDays?: number | null;
}
interface Loaded {
  kind: 'create' | 'change';
  itemId: string | null;
  proposalId: string | null;
  draftId: string | null;
  values: Values;
}

const EMPTY: Values = {
  title: '',
  type: '',
  content: '',
  why: '',
  reviewPeriod: '',
  typeFields: {},
  owner: null,
  mentions: [],
  ticked: [],
};

/** Form values from an item, a proposal's changes or a draft's changes (later ones win). */
function valuesFrom(base: Values, c: Changes): Values {
  const o = c.owners?.[0];
  return {
    ...base,
    ...(c.title !== undefined ? { title: c.title } : {}),
    ...(c.type !== undefined ? { type: c.type } : {}),
    ...(c.content !== undefined ? { content: c.content } : {}),
    ...(c.why !== undefined ? { why: c.why ?? '' } : {}),
    ...(c.reviewPeriodDays !== undefined
      ? { reviewPeriod: c.reviewPeriodDays ? String(c.reviewPeriodDays) : '' }
      : {}),
    ...(c.typeFields
      ? {
          typeFields: Object.fromEntries(
            Object.entries(c.typeFields).map(([k, v]) => [k, String(v ?? '')]),
          ),
        }
      : {}),
    ...(c.owners
      ? {
          owner: o
            ? {
                kind: o.kind === 'group' ? 'group' : 'user',
                id: String(o.ref_id ?? o.refId),
                name: o.name ?? String(o.ref_id ?? o.refId),
              }
            : null,
        }
      : {}),
  };
}

async function load(
  itemId: string | undefined,
  reviseId: string | null,
  draftId: string | null,
): Promise<Loaded> {
  if (draftId) {
    const { data: d } = await api.get<{
      kind: 'create' | 'change';
      itemId: string | null;
      proposalId: string | null;
      changes: Changes;
    }>(`/drafts/${draftId}`);
    return {
      kind: d.kind,
      itemId: d.itemId,
      proposalId: d.proposalId,
      draftId,
      values: valuesFrom(EMPTY, d.changes),
    };
  }
  let values = EMPTY;
  let kind: Loaded['kind'] = 'create';
  let id = itemId ?? null;
  if (reviseId) {
    const { data } = await api.get<{
      proposal: { kind: string; itemId: string | null; changes: Changes };
    }>(`/proposals/${reviseId}`);
    id = data.proposal.itemId;
    kind = data.proposal.kind === 'create' ? 'create' : 'change';
    if (id && kind === 'change')
      values = valuesFrom(values, (await api.get<Changes>(`/items/${id}`)).data);
    return {
      kind,
      itemId: kind === 'change' ? id : null,
      proposalId: reviseId,
      draftId: null,
      values: valuesFrom(values, data.proposal.changes),
    };
  }
  if (id) {
    values = valuesFrom(values, (await api.get<Changes>(`/items/${id}`)).data);
    kind = 'change';
  }
  return { kind, itemId: id, proposalId: null, draftId: null, values };
}

const MESSAGES = {
  title: 'Enter a title of 1 to 200 characters.',
  type: 'Choose a type.',
  why: 'Say why this change is needed.',
  reviewPeriod: 'Use a whole number of days from 1 to 3650, or leave it empty.',
};

export function EditorPage() {
  const { me } = useApp();
  const { itemId } = useParams();
  const [search] = useSearchParams();
  const reviseId = search.get('revise');
  const draftId = search.get('draft');
  const [loaded, setLoaded] = useState<Loaded>();
  const [types, setTypes] = useState<ItemType[]>();
  const [error, setError] = useState<unknown>();

  const start = useCallback(() => {
    setError(undefined);
    Promise.all([
      api.get<{ itemTypes: ItemType[] }>('/item-types'),
      load(itemId, reviseId, draftId),
    ]).then(([t, l]) => {
      setTypes(t.data.itemTypes.filter((x) => !x.status || x.status === 'active'));
      setLoaded(l);
    }, setError);
  }, [itemId, reviseId, draftId]);
  useEffect(() => {
    if (canPropose(me)) start();
  }, [me, start]);

  if (!canPropose(me)) return <p>You can read but not propose changes.</p>;
  if (error)
    return (
      <div>
        <ErrorText>{problemMessage(error)}</ErrorText>
        <Button variant="outline" onClick={start}>
          Retry
        </Button>
      </div>
    );
  if (!loaded || !types) return <p>Loading…</p>;
  return <ItemEditor loaded={loaded} types={types} />;
}

function ItemEditor({ loaded, types }: { loaded: Loaded; types: ItemType[] }) {
  const navigate = useNavigate();
  const [v, setV] = useState<Values>(loaded.values);
  const [version, setVersion] = useState(0);
  const [savedVersion, setSavedVersion] = useState(0);
  const [saveStatus, setSaveStatus] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{
    assessment: Assessment | null;
    stale: boolean;
    failed: boolean;
  }>({
    assessment: null,
    stale: false,
    failed: false,
  });
  const draftId = useRef(loaded.draftId);
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));
  const previewed = useRef('');
  const blockedUntil = useRef(0);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [retryTick, setRetryTick] = useState(0);
  // The edit whose save last failed; each failure re-arms the save without new typing.
  const [failed, setFailed] = useState({ at: -1, n: 0 });
  const leaving = useRef(false);

  const type = types.find((t) => t.typeKey === v.type);
  const update = (patch: Partial<Values>) => {
    setV((old) => ({ ...old, ...patch }));
    setVersion((n) => n + 1);
  };
  const links = [...new Set([...v.mentions.map((m) => m.itemId), ...v.ticked])];

  const changes = (values: Values) => {
    const fields = Object.fromEntries(
      Object.entries(values.typeFields)
        .filter(([, x]) => x !== '')
        .map(([k, x]) => {
          const field = types
            .find((t) => t.typeKey === values.type)
            ?.fields.find((f) => f.key === k);
          return [k, field?.kind === 'number' ? Number(x) : x];
        }),
    );
    const ids = [...new Set([...values.mentions.map((m) => m.itemId), ...values.ticked])];
    return {
      title: values.title,
      ...(loaded.kind === 'create' ? { type: values.type } : {}),
      content: values.content,
      ...(values.why.trim() ? { why: values.why.trim() } : {}),
      owners: values.owner ? [{ kind: values.owner.kind, ref_id: values.owner.id }] : [],
      ...(Object.keys(fields).length > 0 ? { typeFields: fields } : {}),
      ...(/^\d+$/.test(values.reviewPeriod)
        ? { reviewPeriodDays: Number(values.reviewPeriod) }
        : {}),
      ...(ids.length > 0
        ? { addLinks: ids.map((toItemId) => ({ toItemId, linkType: LINK_TYPE })) }
        : {}),
    };
  };

  // Saves run one after another, so the first POST's draft id is known to the next save.
  const valuesRef = useRef(v);
  valuesRef.current = v;
  const save = useCallback(
    (at: number) => {
      saving.current = saving.current.then(async () => {
        setSaveStatus('Saving…');
        const values = valuesRef.current;
        const body = {
          kind: loaded.kind,
          itemId: loaded.itemId,
          changes: changes(values),
          reason: values.why.trim() || null,
          ...(loaded.proposalId ? { proposalId: loaded.proposalId } : {}),
        };
        try {
          if (draftId.current) await api.put(`/drafts/${draftId.current}`, body);
          else
            draftId.current = (await api.post<{ draftId: string }>('/drafts', body)).data.draftId;
          setSavedVersion((s) => Math.max(s, at));
          setSaveStatus(`Draft saved ${new Date().toTimeString().slice(0, 5)}`);
          return true;
        } catch {
          setSaveStatus('Not saved yet');
          setFailed((f) => ({ at, n: f.n + 1 }));
          return false;
        }
      });
      return saving.current;
    },
    // `changes` reads only `loaded` and `types`, both fixed for this editor.
    [loaded],
  );

  useEffect(() => {
    if (version === 0 || version === savedVersion) return;
    const wait = failed.at === version ? SAVE_RETRY_MS : DRAFT_DELAY_MS;
    const t = setTimeout(() => void save(version), wait);
    return () => clearTimeout(t);
  }, [version, savedVersion, save, failed]);

  // Impact preview.
  const previewKey = JSON.stringify([v.type, v.title, v.content, links]);
  useEffect(() => {
    if (!v.type || previewKey === previewed.current) return;
    const wait = Math.max(PREVIEW_DELAY_MS, blockedUntil.current - Date.now());
    const t = setTimeout(() => {
      previewed.current = previewKey;
      api
        .post<Assessment>('/assessments', {
          changes: [
            {
              action: loaded.kind === 'create' ? 'create' : 'update',
              ...(loaded.itemId ? { itemId: loaded.itemId } : {}),
              typeKey: v.type,
              title: v.title.slice(0, 200),
              content: v.content.slice(0, 20000),
              links,
            },
          ],
        })
        .then(
          ({ data }) => setPreview({ assessment: data, stale: false, failed: false }),
          (e: unknown) => {
            if (e instanceof ApiProblem && e.code === 'rate-limited') {
              blockedUntil.current = Date.now() + (e.retryAfter ?? 30) * 1000;
              previewed.current = '';
              setPreview((p) => ({ ...p, stale: true }));
              setRetryTick((n) => n + 1);
            } else setPreview({ assessment: null, stale: false, failed: true });
          },
        );
    }, wait);
    return () => clearTimeout(t);
    // `links` is part of `previewKey`; `retryTick` re-arms after a 429.
  }, [previewKey, retryTick]);

  // Leave confirmation while a change is not saved (WF4 step 6).
  const unsaved = version !== savedVersion;
  useEffect(() => {
    if (!unsaved) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [unsaved]);
  // Moving to another screen inside the app (links, Back) asks too.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !leaving.current && unsaved && currentLocation.pathname !== nextLocation.pathname,
  );

  const check = () => {
    const e: Record<string, string> = {};
    if (!v.title.trim() || v.title.length > 200) e.title = MESSAGES.title;
    if (!v.type) e.type = MESSAGES.type;
    if (
      v.reviewPeriod &&
      !(/^\d+$/.test(v.reviewPeriod) && +v.reviewPeriod >= 1 && +v.reviewPeriod <= 3650)
    )
      e.reviewPeriod = MESSAGES.reviewPeriod;
    for (const f of type?.fields ?? [])
      if (f.required && !v.typeFields[f.key]) e[`field-${f.key}`] = `Enter ${f.label}.`;
    if (loaded.kind === 'change' && !v.why.trim()) e.why = MESSAGES.why;
    return e;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure('');
    const e = check();
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) {
      document.getElementById(`editor-${first}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      if (!draftId.current || unsaved) {
        if (!(await save(version))) throw new Error('not saved');
      }
      const { data } = await api.post<{ proposalId: string }>(
        `/drafts/${draftId.current}/submission`,
        {},
        { headers: { 'idempotency-key': idempotencyKey } },
      );
      setSavedVersion(version);
      leaving.current = true;
      navigate(`/reviews/${data.proposalId}`, { state: { submitted: true } });
    } catch (error) {
      if (error instanceof ApiProblem && error.errors.length > 0) {
        setErrors(
          Object.fromEntries(
            error.errors.map((f) => [
              f.field.replace(/^changes\./, '').replace(/[.[].*$/, ''),
              f.message,
            ]),
          ),
        );
      }
      setFailure(
        error instanceof ApiProblem
          ? problemMessage(error)
          : 'The draft could not be saved. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const suggested = (preview.assessment?.directlyAffected ?? []).filter(
    (id) => id !== loaded.itemId,
  );
  const heading = loaded.proposalId
    ? 'Revise the proposal'
    : loaded.kind === 'create'
      ? 'New item'
      : `Change: ${loaded.values.title}`;

  return (
    <form
      onSubmit={(e) => void submit(e)}
      noValidate
      aria-label="Item editor"
      className="grid gap-6 md:grid-cols-[2fr_1fr]"
    >
      <div>
        <h1 className="mb-4 text-2xl font-semibold">{heading}</h1>
        <Field id="editor-title" label="Title" error={errors.title}>
          {(p) => (
            <Input
              {...p}
              value={v.title}
              maxLength={200}
              onChange={(e) => update({ title: e.target.value })}
            />
          )}
        </Field>
        <Field id="editor-type" label="Type" error={errors.type}>
          {(p) => (
            <Select
              {...p}
              value={v.type}
              disabled={loaded.kind === 'change'}
              onChange={(e) => update({ type: e.target.value })}
            >
              <option value="">Choose a type</option>
              {types.map((t) => (
                <option key={t.typeKey} value={t.typeKey}>
                  {t.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <OwnerPicker
          owner={v.owner}
          onChange={(owner) => update({ owner })}
          error={errors.owners}
        />
        <Field
          id="editor-reviewPeriod"
          label="Review every (days)"
          error={errors.reviewPeriod}
          hint="Leave empty for the organisation's default."
        >
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              value={v.reviewPeriod}
              onChange={(e) => update({ reviewPeriod: e.target.value })}
            />
          )}
        </Field>
        <RichTextField
          initial={v.content}
          onChange={(content, mentions) => update({ content, mentions })}
        />
        {type?.fields.map((f) => (
          <Field
            key={f.key}
            id={`editor-field-${f.key}`}
            label={`${f.label}${f.required ? ' (required)' : ''}`}
            error={errors[`field-${f.key}`]}
          >
            {(p) => {
              const value = v.typeFields[f.key] ?? '';
              const set = (x: string) => update({ typeFields: { ...v.typeFields, [f.key]: x } });
              if (f.kind === 'long-text')
                return <Textarea {...p} value={value} onChange={(e) => set(e.target.value)} />;
              if (f.kind === 'choice')
                return (
                  <Select {...p} value={value} onChange={(e) => set(e.target.value)}>
                    <option value="">Choose</option>
                    {(f.choices ?? []).map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </Select>
                );
              return (
                <Input
                  {...p}
                  type={f.kind === 'number' ? 'number' : f.kind === 'date' ? 'date' : 'text'}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              );
            }}
          </Field>
        ))}
        <Field
          id="editor-why"
          label={loaded.kind === 'change' ? 'Why (required)' : 'Why it exists'}
          error={errors.why}
        >
          {(p) => (
            <Textarea {...p} value={v.why} onChange={(e) => update({ why: e.target.value })} />
          )}
        </Field>
        <LiveStatus message={saveStatus} testId="draft-status" />
        <ErrorText>{failure}</ErrorText>
        <Button type="submit" disabled={busy}>
          Submit for review
        </Button>
        <p className="mt-2 text-sm">Nothing is live until an owner approves it.</p>
      </div>
      <aside className="flex flex-col gap-4">
        <section
          aria-labelledby="preview-heading"
          data-testid="impact-preview"
          className="rounded border border-slate-300 p-3 dark:border-slate-700"
        >
          <h2 id="preview-heading" className="font-semibold">
            Impact preview
          </h2>
          {preview.failed ? (
            <p>Impact preview unavailable</p>
          ) : preview.assessment ? (
            <p>
              <RiskBadge level={preview.assessment.riskLevel} />{' '}
              {preview.assessment.directlyAffected.length +
                preview.assessment.oneLinkFurther.length}{' '}
              items affected
              {preview.stale ? <span className="block text-sm">May be out of date</span> : null}
            </p>
          ) : (
            <p className="text-sm">Shown once a type and title are filled in.</p>
          )}
        </section>
        {suggested.length > 0 ? (
          <fieldset className="rounded border border-slate-300 p-3 dark:border-slate-700">
            <legend className="font-semibold">Suggested links</legend>
            {suggested.map((id) => (
              <label key={id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={v.ticked.includes(id)}
                  onChange={(e) =>
                    update({
                      ticked: e.target.checked
                        ? [...v.ticked, id]
                        : v.ticked.filter((x) => x !== id),
                    })
                  }
                />
                {id}
              </label>
            ))}
          </fieldset>
        ) : null}
      </aside>
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset();
        }}
        title="Leave without saving?"
        description="Your latest changes are not saved yet. If you leave now they will be lost."
        confirmLabel="Leave"
        onConfirm={() => blocker.state === 'blocked' && blocker.proceed()}
      />
    </form>
  );
}
