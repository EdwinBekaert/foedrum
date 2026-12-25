// serve's hourly reads of the code host, the schedules' and the rack issue's: polled on every pass,
// one runs at a time and the next begins an hour or more after the last began.

const EVERY_MS = 3_600_000;

export interface HourlyPollerOptions {
  /** One read, and what it opens. */
  check: () => Promise<void>;
  clock: () => Date;
  /** Stops a read or an open underway. */
  signal: AbortSignal;
  /** A read or an open that failed: the next read tries again. */
  failed: (error: unknown) => void;
}

export interface HourlyPoller {
  /** Starts a check unless one runs or the last began within the hour. */
  poll(): void;
  /** Settles once the check underway, if any, has. */
  settled(): Promise<void>;
}

export const createHourlyPoller = (options: HourlyPollerOptions): HourlyPoller => {
  const { check, clock, signal, failed } = options;
  let underway: Promise<void> | undefined;
  let next = Number.NEGATIVE_INFINITY;
  return {
    poll: () => {
      const at = clock().getTime();
      if (underway !== undefined || at < next) return;
      next = at + EVERY_MS;
      underway = check()
        // A read or an open the stop ended is no failure.
        .catch((error: unknown) => {
          if (!signal.aborted) failed(error);
        })
        .finally(() => {
          underway = undefined;
        });
    },
    settled: async () => {
      await underway;
    },
  };
};
