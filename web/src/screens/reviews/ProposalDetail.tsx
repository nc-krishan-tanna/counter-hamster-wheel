/**
 * S4 proposal detail (WF3 steps 2 to 9): before and after, reason, parties, the stored impact
 * assessment (reloaded every 5 s while it is still null, for up to a minute; `POST /assessments` is
 * never called here), the out-of-date version choice, the decision with its ETag, Admin override,
 * Withdraw and Revise. A refusal keeps the typed reason.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { isAdmin, useApp } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { ConfirmDialog, ReasonDialog } from '../../components/ui/dialog.tsx';
import { ErrorText, Field, LiveStatus, Textarea } from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { SeenIn, SourceList, UnsureMark, type SourceView } from '../extraction/parts.tsx';
import { BlastRadiusPanel, DiffView, originLabel, RiskBadge, type Assessment } from './parts.tsx';

export const ASSESS_POLL_MS = 5000;
const ASSESS_POLL_FOR_MS = 60_000;

interface Detail {
  proposal: {
    proposalId: string;
    kind: string;
    itemId: string | null;
    status: string;
    origin: string;
    reason: string;
    proposer: { id: string; name: string | null };
    changes: Record<string, unknown>;
    assessment: Assessment | null;
    decision: { decider?: { name: string | null } } | null;
    /** U9 (BR6.6, BR5.3). */
    unsure?: boolean;
    reRaisedFrom?: string | null;
  };
  currentVersion: ({ versionId: string } & Record<string, unknown>) | null;
  baseVersion: Record<string, unknown> | null;
  parties?: { itemId: string; ownerKind: string; ownerRef: string; approved: boolean }[];
  changeRequests?: { comment: string }[];
  /** U9 BR7.1: the sources come only for Admins and the proposal's reviewers. */
  sightings?: { count: number; sources?: SourceView[] };
}

const UNDECIDED = ['open', 'changes-requested', 'out-of-date'];

export function ProposalDetail({
  proposalId,
  onChanged,
}: {
  proposalId: string;
  onChanged(): void;
}) {
  const { me } = useApp();
  const res = useResource<Detail>(`/proposals/${proposalId}`);
  const [outcome, setOutcome] = useState<'approve' | 'request-changes' | 'reject' | ''>('');
  const [comment, setComment] = useState('');
  const [version, setVersion] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  const [alreadyDecided, setAlreadyDecided] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const started = useRef(Date.now());

  const p = res.data?.proposal;
  const waitingForAssessment = Boolean(p && !p.assessment && UNDECIDED.includes(p.status));
  const { reload, data } = res;
  useEffect(() => {
    if (!waitingForAssessment) return;
    if (Date.now() - started.current >= ASSESS_POLL_FOR_MS) return setGaveUp(true);
    const t = setTimeout(() => void reload(), ASSESS_POLL_MS);
    return () => clearTimeout(t);
    // `data` re-arms the timer after each reload.
  }, [waitingForAssessment, reload, data]);

  if (res.error && !res.data)
    return (
      <div>
        <ErrorText>{problemMessage(res.error)}</ErrorText>
        <Button variant="outline" onClick={() => void res.reload()}>
          Retry
        </Button>
      </div>
    );
  if (!res.data || !p) return <p>Loading…</p>;
  const detail = res.data;
  const outOfDate = p.status === 'out-of-date';
  const mine = p.proposer.id === me.id;
  const decided = !UNDECIDED.includes(p.status) || Boolean(alreadyDecided);
  const before = detail.baseVersion ?? detail.currentVersion ?? {};
  const sources = Array.isArray(p.changes.sources) ? (p.changes.sources as SourceView[]) : [];

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setFailure('');
    try {
      const { data } = await api.post<{ proposal: { status: string } }>(
        `/proposals/${proposalId}/decisions`,
        body,
        {
          ifMatch: res.etag,
        },
      );
      setStatus(
        data.proposal.status === 'approved'
          ? 'Approved. The change is live.'
          : data.proposal.status === 'open'
            ? 'Your approval is recorded; other owners still need to approve.'
            : `Done: ${data.proposal.status.replace('-', ' ')}.`,
      );
      setComment('');
      await res.reload();
      onChanged();
    } catch (error) {
      if (error instanceof ApiProblem && error.code === 'already-decided') {
        await res.reload();
        setAlreadyDecided('This proposal was already decided by someone else.');
      } else {
        if (error instanceof ApiProblem)
          setErrors(Object.fromEntries(error.errors.map((f) => [f.field, f.message])));
        setFailure(problemMessage(error));
      }
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const e: Record<string, string> = {};
    if (!outcome) e.outcome = 'Choose a decision.';
    if ((outcome === 'reject' || outcome === 'request-changes') && !comment.trim())
      e.comment = 'A reason is required.';
    if (outcome === 'approve' && outOfDate && !version)
      e.version = 'Choose which version wins first.';
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    if (outcome === 'reject') return setConfirmReject(true);
    void send({
      outcome,
      ...(comment.trim() ? { comment: comment.trim() } : {}),
      ...(outcome === 'approve' && outOfDate && version === 'current' && detail.currentVersion
        ? { winningVersionId: detail.currentVersion.versionId }
        : {}),
    }).catch(() => undefined);
  };

  const reviseUrl =
    p.kind === 'create' || !p.itemId
      ? `/items/new?revise=${p.proposalId}`
      : `/items/${p.itemId}/edit?revise=${p.proposalId}`;

  return (
    <article data-testid="proposal-detail" className="flex flex-col gap-4">
      <header>
        <h2 className="text-xl font-semibold">
          {String(p.changes.title ?? detail.currentVersion?.title ?? 'Proposal')}
        </h2>
        <p className="text-sm">
          {originLabel(p.origin)} · {p.proposer.name ?? 'Someone'} · status{' '}
          {p.status.replace('-', ' ')} <RiskBadge level={p.assessment?.riskLevel ?? null} />
        </p>
      </header>
      {p.unsure ? <UnsureMark /> : null}
      {p.reRaisedFrom ? (
        <p data-testid="re-raised" className="text-sm">
          Raised again after a rejection, because more sources say it.{' '}
          <Link className="underline" to={`/reviews/${p.reRaisedFrom}`}>
            See the rejected proposal
          </Link>
        </p>
      ) : null}
      {alreadyDecided ? <p role="alert">{alreadyDecided}</p> : null}
      {outOfDate ? (
        <div role="note" className="rounded border border-amber-500 p-3">
          The item changed after this proposal was raised. Choose which version wins before
          approving.
        </div>
      ) : null}
      <div className="grid gap-4 md:grid-cols-[2fr_1fr]">
        <div className="order-2 flex flex-col gap-3 md:order-1">
          <section aria-label="Change">
            <h3 className="font-semibold">Reason</h3>
            <p data-testid="proposal-reason">{p.reason}</p>
            <DiffView before={before} after={p.changes} />
          </section>
          {sources.length > 0 ? (
            <section aria-labelledby="proposal-sources-heading">
              <h3 id="proposal-sources-heading" className="font-semibold">
                Sources
              </h3>
              <SourceList sources={sources} testId="proposal-sources" />
            </section>
          ) : null}
          <SeenIn count={detail.sightings?.count ?? 0} sources={detail.sightings?.sources} />
          {detail.parties?.length ? (
            <p className="text-sm">
              Approvals:{' '}
              {detail.parties
                .map((x) => `${x.ownerKind} ${x.ownerRef}: ${x.approved ? 'approved' : 'waiting'}`)
                .join('; ')}
            </p>
          ) : null}
          {detail.changeRequests?.length && mine ? (
            <p>Changes requested: {detail.changeRequests.map((c) => c.comment).join(' ')}</p>
          ) : null}
        </div>
        <div className="order-1 md:order-2">
          <BlastRadiusPanel
            assessment={p.assessment}
            assessing={waitingForAssessment && !gaveUp}
            directLinks={[...new Set((detail.parties ?? []).map((x) => x.itemId))]}
          />
        </div>
      </div>
      <LiveStatus message={status} testId="decision-status" />
      {!decided && p.status !== 'changes-requested' ? (
        <form onSubmit={submit} noValidate aria-label="Decision">
          <fieldset
            className="mb-3"
            aria-describedby={errors.outcome ? 'outcome-error' : undefined}
          >
            <legend className="font-semibold">Decision</legend>
            {(
              [
                ['approve', 'Approve'],
                ['request-changes', 'Request changes'],
                ['reject', 'Reject'],
              ] as const
            ).map(([v, label]) => (
              <label key={v} className="mr-4 inline-flex items-center gap-1">
                <input
                  type="radio"
                  name="outcome"
                  value={v}
                  checked={outcome === v}
                  onChange={() => setOutcome(v)}
                />
                {label}
              </label>
            ))}
            {errors.outcome ? (
              <p id="outcome-error" className="text-sm text-red-700">
                {errors.outcome}
              </p>
            ) : null}
          </fieldset>
          {outOfDate ? (
            <fieldset className="mb-3">
              <legend className="font-semibold">Which version wins?</legend>
              <label className="mr-4 inline-flex items-center gap-1">
                <input
                  type="radio"
                  name="version"
                  checked={version === 'proposed'}
                  onChange={() => setVersion('proposed')}
                />
                The proposed change
              </label>
              <label className="inline-flex items-center gap-1">
                <input
                  type="radio"
                  name="version"
                  checked={version === 'current'}
                  onChange={() => setVersion('current')}
                />
                The current version
              </label>
              {errors.version ? <p className="text-sm text-red-700">{errors.version}</p> : null}
            </fieldset>
          ) : null}
          <Field id="decision-comment" label="Reason or comment" error={errors.comment}>
            {(fp) => (
              <Textarea {...fp} value={comment} onChange={(e) => setComment(e.target.value)} />
            )}
          </Field>
          <ErrorText>{failure}</ErrorText>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              Send decision
            </Button>
            {isAdmin(me) && !mine ? (
              <Button variant="outline" onClick={() => setOverrideOpen(true)}>
                Decide as Admin (override)
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {mine && UNDECIDED.includes(p.status) && !alreadyDecided ? (
          <Button variant="outline" onClick={() => setWithdrawOpen(true)}>
            Withdraw
          </Button>
        ) : null}
        {mine && (p.status === 'changes-requested' || outOfDate) ? (
          <Link className="underline" to={reviseUrl}>
            Revise
          </Link>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmReject}
        onOpenChange={setConfirmReject}
        title="Reject this proposal?"
        description="The proposer is told, with your reason. This cannot be undone."
        confirmLabel="Reject"
        onConfirm={() =>
          void send({ outcome: 'reject', comment: comment.trim() }).catch(() => undefined)
        }
      />
      <ReasonDialog
        open={overrideOpen}
        onOpenChange={setOverrideOpen}
        title="Approve as Admin?"
        description={`The owners still waiting (${
          (detail.parties ?? [])
            .filter((x) => !x.approved)
            .map((x) => x.ownerRef)
            .join(', ') || 'none'
        }) will be told that you decided for them.`}
        confirmLabel="Approve as Admin"
        onConfirm={async (reason) => {
          await send({ outcome: 'approve', comment: reason, override: true }).catch(
            (e: unknown) => {
              throw new Error(problemMessage(e));
            },
          );
        }}
      />
      <ConfirmDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        title="Withdraw this proposal?"
        description="It will no longer wait for a decision."
        confirmLabel="Withdraw"
        onConfirm={() => {
          api.post(`/proposals/${proposalId}/withdrawal`, {}).then(
            async () => {
              setStatus('Withdrawn.');
              await res.reload();
              onChanged();
            },
            (e: unknown) => setFailure(problemMessage(e)),
          );
        }}
      />
    </article>
  );
}
