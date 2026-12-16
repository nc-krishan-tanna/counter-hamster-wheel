/**
 * NFR5.7: at most 4 model calls in flight per organisation in each api copy; the slot is always
 * released in a `finally`, so a call that throws or is aborted frees it.
 * shortcut: the call limit is per api copy, so with two copies an organisation can run 8 calls at
 * once; move it to a shared counter if the hosted service runs more copies.
 */
export const CALLS_PER_ORGANISATION = 4;
/** U14 (performance design, Q1): the separate pool for people's questions, per organisation. */
export const ASK_CALLS_PER_ORGANISATION = 6;
/** U9 (scalability design SD1): extraction's own 2 slots, each also holding a shared slot. */
export const EXTRACTION_CALLS_PER_ORGANISATION = 2;

const FULL: unique symbol = Symbol('full');

export function createCallSlots(max = CALLS_PER_ORGANISATION) {
  const inFlight = new Map<string, number>();
  return {
    FULL,
    /** Runs `fn` in a slot, or returns `FULL` at once when the organisation has none free. */
    async run<T>(organisationId: string, fn: () => Promise<T>): Promise<T | typeof FULL> {
      const taken = inFlight.get(organisationId) ?? 0;
      if (taken >= max) return FULL;
      inFlight.set(organisationId, taken + 1);
      try {
        return await fn();
      } finally {
        const left = (inFlight.get(organisationId) ?? 1) - 1;
        if (left === 0) inFlight.delete(organisationId);
        else inFlight.set(organisationId, left);
      }
    },
  };
}

export type CallSlots = ReturnType<typeof createCallSlots>;
