/** S16 (WF9, AC7.4.1): replaces every screen while the organisation is suspended. */
export function SuspendedNotice({ name }: { name?: string }) {
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="mb-3 text-2xl font-semibold">
        {name ? `${name} is suspended` : 'This organisation is suspended'}
      </h1>
      <p>
        Nobody can sign in or make changes while it is suspended. Its knowledge is kept unchanged
        and comes back as it was when the organisation is reactivated.
      </p>
    </main>
  );
}
