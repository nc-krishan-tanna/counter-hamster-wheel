/** PD1: at most `concurrency` answers run at once and `waiting` more queue; beyond that, "busy". */
export function createQueue(o: { concurrency?: number; waiting?: number } = {}) {
  const concurrency = o.concurrency ?? 50;
  const maxWaiting = o.waiting ?? 200;
  const waiting: (() => Promise<void>)[] = [];
  let running = 0;
  let idleResolvers: (() => void)[] = [];

  const settle = () => {
    if (running === 0 && waiting.length === 0) {
      for (const done of idleResolvers) done();
      idleResolvers = [];
    }
  };
  const pump = () => {
    while (running < concurrency && waiting.length > 0) {
      const next = waiting.shift();
      if (!next) break;
      running += 1;
      // The job's own errors are its business; the queue only counts it as finished.
      void next()
        .catch(() => undefined)
        .finally(() => {
          running -= 1;
          pump();
          settle();
        });
    }
  };

  return {
    /** False when full: the caller tells the person the assistant is busy. */
    add(job: () => Promise<void>): boolean {
      if (running >= concurrency && waiting.length >= maxWaiting) return false;
      waiting.push(job);
      pump();
      return true;
    },
    size: () => ({ running, waiting: waiting.length }),
    idle: () =>
      running === 0 && waiting.length === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => idleResolvers.push(resolve)),
  };
}

export type WorkQueue = ReturnType<typeof createQueue>;
