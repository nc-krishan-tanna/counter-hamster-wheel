/**
 * U9 additions to U19's screens (functional spec, Frontend): a source's excerpt under its title
 * and link (AC1.6.2), the "Unsure" mark (BR6.6) and "Seen in N places" with its sources when the
 * API sends them (BR7.1). Plain links, so the item page can use them outside the router too.
 */
export interface SourceView {
  title: string;
  url?: string | null;
  excerpt?: string | null;
}

const SAFE_URL = /^https?:\/\//i;

function SourceLine({ s }: { s: SourceView }) {
  return (
    <li>
      {s.url && SAFE_URL.test(s.url) ? (
        <a className="underline" href={s.url} rel="noreferrer noopener">
          {s.title}
        </a>
      ) : (
        s.title
      )}
      {s.excerpt ? (
        <blockquote className="mt-1 border-l-2 border-slate-400 pl-2 text-sm">
          {s.excerpt}
        </blockquote>
      ) : null}
    </li>
  );
}

/** AC1.6.2: each source with its excerpt under the title and link. */
export function SourceList({ sources, testId }: { sources: SourceView[]; testId?: string }) {
  return (
    <ul data-testid={testId} className="flex list-disc flex-col gap-2 pl-5">
      {sources.map((s, i) => (
        <SourceLine key={`${s.title}-${i}`} s={s} />
      ))}
    </ul>
  );
}

/** BR6.6: found with medium confidence. */
export function UnsureMark() {
  return (
    <p
      data-testid="unsure-mark"
      className="rounded border border-amber-600 px-2 py-1 text-sm text-amber-900 dark:text-amber-200"
    >
      <strong>Unsure</strong>: extraction is not sure this is a rule your organisation follows.
      Check the source before approving.
    </p>
  );
}

/** BR7.1: shown once something was seen; the list only when the API sends it. */
export function SeenIn({ count, sources }: { count: number; sources?: SourceView[] | undefined }) {
  if (count <= 0) return null;
  return (
    <section data-testid="seen-in" aria-label="Seen in sources">
      <p className="font-semibold">
        Seen in {count} {count === 1 ? 'place' : 'places'}
      </p>
      {sources?.length ? <SourceList sources={sources} /> : null}
    </section>
  );
}
