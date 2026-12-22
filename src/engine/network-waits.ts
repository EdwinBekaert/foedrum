// The batches whose attempt could not start because GitHub could not be reached: when each may try
// again, and the tries under way. A running driver's own, so a restart tries at once and waits
// short again (docs/design/engine/drivers.md).

/** The first wait after a try that could not reach GitHub; each wait after it is twice as long. */
export const firstWaitMs = 30_000;
/** The longest wait. */
export const longestWaitMs = 600_000;

interface NetworkWait {
  retryAt: number;
  waitMs: number;
  /** Why the latest try failed. */
  reason: string;
  /** The attempts started since that failure, by key: one that works ends the wait. */
  tries: Set<string>;
}

export const createNetworkWaits = () => {
  const waits = new Map<string, NetworkWait>();
  const delayMs = (batchId: string, now: Date): number =>
    Math.max(0, (waits.get(batchId)?.retryAt ?? 0) - now.getTime());
  return {
    /** How long `batchId` still waits before it may try again; 0 when it need not. */
    delayMs,
    /** Starts the next wait of `batchId` and gives its length; undefined during one. */
    failed: (batchId: string, reason: string, now: Date): number | undefined => {
      // The children of a group that fail side by side are one try.
      if (delayMs(batchId, now) > 0) return undefined;
      const last = waits.get(batchId)?.waitMs;
      const waitMs = last === undefined ? firstWaitMs : Math.min(last * 2, longestWaitMs);
      waits.set(batchId, { retryAt: now.getTime() + waitMs, waitMs, reason, tries: new Set() });
      return waitMs;
    },
    /** Whether `batchId` waits, or has waited with no try that worked since. */
    has: (batchId: string): boolean => waits.has(batchId),
    tried: (batchId: string, key: string): void => {
      waits.get(batchId)?.tries.add(key);
    },
    isTry: (batchId: string, key: string): boolean => waits.get(batchId)?.tries.has(key) === true,
    /** The next failure of `batchId` starts at the short wait again. */
    over: (batchId: string): void => {
      waits.delete(batchId);
    },
    all: (): [string, NetworkWait][] => [...waits],
  };
};
