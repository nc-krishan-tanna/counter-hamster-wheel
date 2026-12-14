/** WF1 step 1: neither an organisation nor the hosted sign-up answers at this address. */
export function NoOrganisation() {
  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="mb-3 text-2xl font-semibold">Not found</h1>
      <p>There is no organisation at this address. Check the address you were given.</p>
    </main>
  );
}
