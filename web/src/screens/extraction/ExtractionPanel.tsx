/**
 * U9 SD2, BR2.3 in Settings AI: what extraction is waiting on, the oldest wait, first-sync
 * documents left, today's passages against the daily limit, and the limit itself (Admin, 0 to
 * 100,000). A banner shows once something has waited more than a day.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { ErrorText, Field, Input, LiveStatus } from '../../components/ui/field.tsx';
import { api, ApiProblem } from '../../lib/api.ts';
import { problemMessage } from '../../problem-message.ts';

interface Status {
  waiting: { reason: string; count: number }[];
  oldestWaitingSince: string | null;
  waitingOverDay: boolean;
  backfillLeft: number;
  passagesToday: number;
  dailyPassageCap: number;
}

export const CAP_MAX = 100_000;

const REASONS: Record<string, string> = {
  'not-configured': 'no AI model set up',
  timeout: 'the model was too slow',
  connection: 'the model could not be reached',
  'rate-limited': 'the model provider limited calls',
  'provider-error': 'the model provider had an error',
  busy: 'other extraction work was running',
  cap: 'daily limit reached',
  lease: 'another run was reading the document',
  queued: 'queued',
};

export function ExtractionPanel() {
  const [status, setStatus] = useState<Status>();
  const [cap, setCap] = useState('');
  const [error, setError] = useState('');
  const [failure, setFailure] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Status>('/settings/ai/extraction-status').then(
      ({ data }) => {
        setStatus(data);
        setCap(String(data.dailyPassageCap));
      },
      (e: unknown) => setFailure(problemMessage(e)),
    );
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaved('');
    setFailure('');
    const n = Number(cap);
    if (!/^\d+$/.test(cap.trim()) || n > CAP_MAX) {
      setError('Enter a whole number from 0 to 100,000.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const { data } = await api.put<{ dailyPassageCap: number }>('/settings/ai/extraction', {
        dailyPassageCap: n,
      });
      setCap(String(data.dailyPassageCap));
      setSaved('Saved.');
    } catch (e) {
      const field =
        e instanceof ApiProblem ? e.errors.find((f) => f.field === 'dailyPassageCap') : undefined;
      if (field) setError(field.message);
      else setFailure(problemMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const waiting = status?.waiting.reduce((n, w) => n + w.count, 0) ?? 0;
  return (
    <section
      data-testid="extraction-status"
      aria-labelledby="extraction-heading"
      className="mt-6 flex flex-col gap-2"
    >
      <h2 id="extraction-heading" className="text-lg font-semibold">
        Reading connected sources
      </h2>
      {status?.waitingOverDay ? (
        <p role="alert" className="rounded border border-amber-600 p-2">
          Some content has been waiting for more than a day to be read. Check the AI model above.
        </p>
      ) : null}
      {status ? (
        <>
          {waiting === 0 ? (
            <p>Nothing is waiting to be read.</p>
          ) : (
            <>
              <p>
                {waiting} waiting
                {status.oldestWaitingSince
                  ? `, the oldest since ${new Date(status.oldestWaitingSince).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`
                  : ''}
                .
              </p>
              <ul className="list-disc pl-5">
                {status.waiting.map((w) => (
                  <li key={w.reason}>
                    {REASONS[w.reason] ?? w.reason}: {w.count}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p>{status.backfillLeft} documents left from first syncs.</p>
          <p>
            {status.passagesToday} of {status.dailyPassageCap} passages read today.
          </p>
          <form onSubmit={(e) => void save(e)} noValidate aria-label="Extraction limit">
            <Field
              id="extraction-cap"
              label="Daily passage limit"
              error={error}
              hint="0 pauses reading. Up to 100,000 passages a day."
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                />
              )}
            </Field>
            <LiveStatus message={saved} />
            <Button type="submit" disabled={busy}>
              Save limit
            </Button>
          </form>
        </>
      ) : null}
      <ErrorText>{failure}</ErrorText>
    </section>
  );
}
