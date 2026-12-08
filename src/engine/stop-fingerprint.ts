import type { StuckReason } from '../schemas/events.ts';

/** The structure of a stop: what recurs when a batch stops the same way again. */
export function stopFingerprint(_reason: StuckReason): string {
  throw new Error('not implemented');
}
