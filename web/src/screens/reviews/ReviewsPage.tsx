/**
 * S4 reviews inbox (WF3 step 1): Waiting for me (`mine=true`, the default), Raised by me
 * (`proposer=me`, CC4) or All; cursor-paged. Each row shows risk, title, origin and age. Opening a
 * row shows the detail beside the list (stacked below 768 px).
 */
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText, LiveStatus } from '../../components/ui/field.tsx';
import { api, query } from '../../lib/api.ts';
import { useResource } from '../../lib/use-resource.ts';
import { problemMessage } from '../../problem-message.ts';
import { originLabel, RiskBadge, type Assessment } from './parts.tsx';
import { ProposalDetail } from './ProposalDetail.tsx';

type Filter = 'mine' | 'raised' | 'all';
interface Row {
  proposalId: string;
  status: string;
  origin: string;
  reason: string;
  createdAt: string;
  changes: { title?: string };
  assessment: Assessment | null;
  /** U9 BR6.6. */
  unsure?: boolean;
}
interface Page {
  proposals: Row[];
  nextCursor: string | null;
}

const FILTERS: [Filter, string][] = [
  ['mine', 'Waiting for me'],
  ['raised', 'Raised by me'],
  ['all', 'All'],
];

const pathFor = (filter: Filter, cursor?: string) =>
  `/proposals${query({ mine: filter === 'mine' ? true : undefined, proposer: filter === 'raised' ? 'me' : undefined, limit: 50, cursor })}`;

export function ReviewsPage() {
  const { proposalId } = useParams();
  const navigate = useNavigate();
  // Set by the editor after a submit (WF4 step 7, AC2.1.1).
  const submitted = (useLocation().state as { submitted?: boolean } | null)?.submitted === true;
  const [filter, setFilter] = useState<Filter>('mine');
  const page = useResource<Page>(pathFor(filter));
  const [more, setMore] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [moreError, setMoreError] = useState('');
  const next = cursor ?? page.data?.nextCursor ?? null;

  const loadMore = async () => {
    if (!next) return;
    try {
      const { data } = await api.get<Page>(pathFor(filter, next));
      setMore((m) => [...m, ...data.proposals]);
      setCursor(data.nextCursor ?? '');
    } catch (e) {
      setMoreError(problemMessage(e));
    }
  };
  const rows = [...(page.data?.proposals ?? []), ...more];

  return (
    <div className="grid gap-6 md:grid-cols-[1fr_2fr]">
      <section aria-labelledby="reviews-heading">
        <h1 id="reviews-heading" className="mb-3 text-2xl font-semibold">
          Reviews
        </h1>
        <div role="group" aria-label="Show" className="mb-3 flex flex-wrap gap-2">
          {FILTERS.map(([f, label]) => (
            <Button
              key={f}
              variant={f === filter ? 'default' : 'outline'}
              aria-pressed={f === filter}
              onClick={() => {
                setFilter(f);
                setMore([]);
                setCursor(null);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
        {page.error ? (
          <div>
            <ErrorText>{problemMessage(page.error)}</ErrorText>
            <Button variant="outline" onClick={() => void page.reload()}>
              Retry
            </Button>
          </div>
        ) : page.loading && !page.data ? (
          <p>Loading…</p>
        ) : rows.length === 0 ? (
          <p>{filter === 'mine' ? 'Nothing waiting for you.' : 'No proposals.'}</p>
        ) : (
          <ul data-testid="proposal-list" className="flex flex-col gap-2">
            {rows.map((r) => (
              <li
                key={r.proposalId}
                className="rounded border border-slate-300 p-2 dark:border-slate-700"
              >
                <Link className="font-medium underline" to={`/reviews/${r.proposalId}`}>
                  {r.changes.title ?? r.reason}
                </Link>
                <p className="text-sm">
                  <RiskBadge level={r.assessment?.riskLevel ?? null} /> · {originLabel(r.origin)} ·{' '}
                  {new Date(r.createdAt).toLocaleDateString()} · {r.status.replace('-', ' ')}
                  {r.unsure ? ' · Unsure' : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
        {next ? (
          <Button variant="outline" className="mt-3" onClick={() => void loadMore()}>
            Show more
          </Button>
        ) : null}
        <ErrorText>{moreError}</ErrorText>
      </section>
      <section aria-label="Proposal">
        <LiveStatus
          message={submitted ? 'Submitted for review. Nothing is live until it is approved.' : ''}
        />
        {proposalId ? (
          <ProposalDetail
            key={proposalId}
            proposalId={proposalId}
            onChanged={() => {
              void page.reload();
              setMore([]);
              setCursor(null);
            }}
          />
        ) : (
          <p>Choose a proposal to see its change and impact.</p>
        )}
        {proposalId ? (
          <Button variant="link" onClick={() => navigate('/reviews')}>
            Back to the list
          </Button>
        ) : null}
      </section>
    </div>
  );
}
