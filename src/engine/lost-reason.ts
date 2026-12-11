// The words of a lost attempt's end and how they are read back. A module of
// its own, with no engine import: session-resume and the supervisor both read them, and the
// supervisor's imports lead back to the comments, which would make a cycle.

import { CELLAR_OWNER } from '../schemas/commands.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';

/** The reason a lost attempt finishes with, which decide records. */
export const lostReason = (reason: string): string => `the attempt was lost: ${reason}`;

// The reason of an attempt lost because its lease ran out, as lostReason and expiredLeaseReason
// make it.
const LOST_REASON = new RegExp(
  `^${lostReason(String.raw`the lease of (.+) expired at (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)`)}$`,
);

/** The owner whose lease ran out, when `reason` is that of an attempt lost for it; else undefined. */
export const lostLeaseOwner = (reason: string): string | undefined => LOST_REASON.exec(reason)?.[1];

/** The instant the lease ran out, when `outcome` is the end of an attempt lost for it; else undefined. */
export const lostLeaseExpiry = (outcome: StepOutcome): number | undefined => {
  const expired = outcome.kind === 'failed' ? LOST_REASON.exec(outcome.reason)?.[2] : undefined;
  return expired === undefined ? undefined : Date.parse(expired);
};

/**
 * Why an attempt was lost, in a person's words: the driver that ran it stopped, named by what it
 * is rather than its owner, and no UTC time a reader would take as local. Undefined for any
 * other reason, which reads as it was recorded.
 */
export const lostBecause = (reason: string): string | undefined => {
  const owner = lostLeaseOwner(reason);
  if (owner === undefined) return undefined;
  const driver = owner === CELLAR_OWNER ? 'the Cellar' : 'the driver';
  return `${driver} running it stopped, so its lease ran out`;
};

/**
 * Whether `outcome` is the end of an attempt lost because its driver stopped: it counts
 * against no retry, and the next driver starts it again. A loss for any other reason is a failure.
 */
export const lostToStoppedDriver = (outcome: StepOutcome): boolean =>
  outcome.kind === 'failed' && lostBecause(outcome.reason) !== undefined;
