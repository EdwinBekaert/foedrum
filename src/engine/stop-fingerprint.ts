import type { StuckReason } from '../schemas/events.ts';

/**
 * The structure of a stop: what recurs when a batch stops the same way again. It holds the kind, the
 * step and the sub-kind, and leaves out what differs each time (summaries, times, heads, people)
 * and the flags that say how a stop is retried (`pushRejected`, a failing reading's `pass`), ADR 1308a.
 */
export function stopFingerprint(reason: StuckReason): string {
  switch (reason.kind) {
    case 'routing':
      return reason.kind;
    case 'blocked':
      return [
        reason.kind,
        reason.stepId,
        reason.blockerKind,
        reason.roundsOut === undefined ? 'open' : 'rounds-out',
      ].join(':');
    case 'pull_request_failed':
      return [reason.kind, reason.stepId, reason.cause?.kind ?? 'no-cause'].join(':');
    case 'needs_input':
    case 'attempts_exhausted':
    case 'deadline_passed':
    case 'waiting_for_session':
    case 'failing':
    case 'stalled':
    case 'plan_review':
    case 'order_changed':
    case 'push_refused':
    case 'stopped':
      return `${reason.kind}:${reason.stepId}`;
    default: {
      const unhandled: never = reason;
      throw new Error(`Unhandled stuck reason ${JSON.stringify(unhandled)}`);
    }
  }
}
