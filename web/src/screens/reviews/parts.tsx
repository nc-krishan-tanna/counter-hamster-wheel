/**
 * S4 building blocks (frontend components): RiskBadge (text, icon and colour together),
 * OriginLabel, DiffView (side by side, one column on narrow screens) and BlastRadiusPanel.
 */
import { AlertTriangle, CircleCheck, CircleAlert } from 'lucide-react';
import { useNarrow } from '../../lib/media.ts';

export type Risk = 'low' | 'medium' | 'high';

export interface Assessment {
  status: 'complete' | 'contradiction-check-unavailable';
  riskLevel?: Risk;
  reasons: string[];
  directlyAffected: string[];
  oneLinkFurther: string[];
  contradictions: { itemId: string; explanation: string }[];
}

const RISK = {
  low: {
    label: 'LOW',
    Icon: CircleCheck,
    cls: 'border-green-700 text-green-800 dark:text-green-300',
  },
  medium: {
    label: 'MEDIUM',
    Icon: CircleAlert,
    cls: 'border-amber-700 text-amber-800 dark:text-amber-300',
  },
  high: {
    label: 'HIGH',
    Icon: AlertTriangle,
    cls: 'border-red-700 text-red-800 dark:text-red-300',
  },
} as const;

export function RiskBadge({ level }: { level: Risk | null | undefined }) {
  if (!level) return <span className="text-sm">Assessing</span>;
  const { label, Icon, cls } = RISK[level];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 text-xs font-semibold ${cls}`}
    >
      <Icon aria-hidden="true" size={14} />
      Risk {label}
    </span>
  );
}

export const originLabel = (origin: string) =>
  origin === 'ai-agent' ? 'AI agent' : origin === 'extraction' ? 'Extraction' : 'Person';

const text = (v: unknown) =>
  v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2);

export function DiffView({
  before,
  after,
}: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}) {
  const narrow = useNarrow();
  const keys = Object.keys(after).filter((k) => text(before[k]) !== text(after[k]));
  if (keys.length === 0) return <p>No field changes.</p>;
  return (
    <dl data-testid="diff" className="flex flex-col gap-3">
      {keys.map((k) => (
        <div key={k}>
          <dt className="font-semibold">{k}</dt>
          <dd className={narrow ? 'flex flex-col gap-1' : 'grid grid-cols-2 gap-3'}>
            <div className="whitespace-pre-wrap rounded border border-red-300 p-2">
              <span className="font-semibold">{narrow ? 'Removed: ' : 'Before: '}</span>
              {text(before[k]) || '(empty)'}
            </div>
            <div className="whitespace-pre-wrap rounded border border-green-400 p-2">
              <span className="font-semibold">{narrow ? 'Added: ' : 'After: '}</span>
              {text(after[k]) || '(empty)'}
            </div>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function BlastRadiusPanel({
  assessment,
  assessing,
  directLinks,
}: {
  assessment: Assessment | null;
  assessing: boolean;
  directLinks: string[];
}) {
  const link = (id: string) => (
    <li key={id}>
      <a className="underline" href={`/items/${id}`}>
        {id}
      </a>
    </li>
  );
  return (
    <section
      aria-labelledby="impact-heading"
      data-testid="impact"
      className="rounded border border-slate-300 p-4 dark:border-slate-700"
    >
      <h2 id="impact-heading" className="mb-2 text-lg font-semibold">
        Impact
      </h2>
      {assessment ? (
        <>
          <RiskBadge level={assessment.riskLevel} />
          {assessment.status === 'contradiction-check-unavailable' ? (
            <p>The contradiction check was not available for this assessment.</p>
          ) : null}
          <ul className="my-2 list-disc pl-5">
            {assessment.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          {assessment.contradictions.length > 0 ? (
            <>
              <h3 className="font-semibold">Contradictions</h3>
              <ul className="list-disc pl-5">
                {assessment.contradictions.map((c) => (
                  <li key={c.itemId}>
                    <a className="underline" href={`/items/${c.itemId}`}>
                      {c.itemId}
                    </a>
                    : {c.explanation}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h3 className="font-semibold">Directly affected</h3>
          <ul className="list-disc pl-5">{assessment.directlyAffected.map(link)}</ul>
          <h3 className="font-semibold">One link further</h3>
          <ul className="list-disc pl-5">{assessment.oneLinkFurther.map(link)}</ul>
        </>
      ) : assessing ? (
        <p role="status">Assessing impact…</p>
      ) : (
        <>
          <p>Impact assessment unavailable right now.</p>
          <h3 className="font-semibold">Directly linked</h3>
          <ul className="list-disc pl-5">{directLinks.map(link)}</ul>
        </>
      )}
    </section>
  );
}
