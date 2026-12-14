/**
 * One deadline per model-backed request (performance design; NFR2.6): 28 seconds from arrival, 2
 * inside the 30-second caller time-out of C1. Each model call gets the smaller of its own budget
 * and the time left; under one second left, no call starts (U4 treats a limit under one second as
 * its 30-second maximum, so a smaller budget could never be passed on).
 */
export const REQUEST_DEADLINE_MS = 28_000;

/** Each call's own budget (performance design table). */
export const BUDGETS = {
  searchTerms: 1_500,
  answer: 25_000,
  classify: 4_000,
  draft: 10_000,
  summarise: 15_000,
} as const;

const MIN_CALL_MS = 1_000;

export interface Deadline {
  /** Milliseconds left, never below 0. */
  left(): number;
  /** The budget for one call; 0 means start no call. */
  budget(ownMs: number): number;
}

export function startDeadline(
  totalMs: number = REQUEST_DEADLINE_MS,
  now: () => number = () => performance.now(),
): Deadline {
  const end = now() + totalMs;
  const left = () => Math.max(0, end - now());
  return {
    left,
    budget(ownMs) {
      const l = left();
      // Whole milliseconds: timers refuse fractions.
      return l < MIN_CALL_MS ? 0 : Math.floor(Math.min(ownMs, l));
    },
  };
}
