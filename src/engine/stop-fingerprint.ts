import type { StuckReason } from '../schemas/events.ts';

/**
 * The structure of a stop: what recurs when a batch stops the same way again. It holds
 * the kind, the step and the sub-kind, and leaves out what differs each time (summaries, times,
 * heads, people). A blocked stop is `blocked:<step>:<blockerKind>:<open|rounds-out>`, with
 * `:push-rejected` after it when the remote refused its push or another pull request holds its
 * branch, two stops that share the mark and so count as the same stop (a held stop recorded
 * without the mark fingerprints as an unmarked one); a failed pull request is
 * `pull_request_failed:<step>:<cause kind or no-cause>`; a missed routing deadline is `routing`;
 * broken files are `broken_project:<repo>`; every other stop is `<kind>:<step>`. The fold works it
 * out from the stored reason; no event stores it.
 */
export function stopFingerprint(reason: StuckReason): string {
  switch (reason.kind) {
    case 'routing':
      return reason.kind;
    case 'broken_project':
      return `${reason.kind}:${reason.repo}`;
    case 'blocked':
      return [
        reason.kind,
        reason.stepId,
        reason.blockerKind,
        reason.roundsOut === undefined ? 'open' : 'rounds-out',
        ...(reason.pushRejected === true ? ['push-rejected'] : []),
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
    case 'head_moved':
    case 'sanitize':
    case 'proof_changed':
    case 'push_refused':
    case 'stopped':
    case 'guest_brief':
      return `${reason.kind}:${reason.stepId}`;
    default: {
      const unhandled: never = reason;
      throw new Error(`Unhandled Stuck reason ${JSON.stringify(unhandled)}`);
    }
  }
}
