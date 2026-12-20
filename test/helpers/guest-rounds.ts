// The log of the guest tastings of one pull request, one batch per head it was tasted at: what a
// later round reads of the rounds before it. The batch of each is named as `foedrum pr` names it,
// `<alias>-<n>` and then `<alias>-<n>-<k>`.

import { randomUUID } from 'node:crypto';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { APPROVED_HEAD, claimOrigin, MOVED_HEAD } from './pull-request-claim.ts';

/** The head the first round tasted. */
export const REVIEWED_HEAD = APPROVED_HEAD;
/** The head its author pushed after it, which the second round tastes. */
export const NEW_HEAD = MOVED_HEAD;
/** The head a third round tastes. */
export const THIRD_HEAD = 'c3'.repeat(20);

const by = { by: 'ada', via: 'terminal' } as const;
const at = '2026-12-20T11:00:00.000Z';
const later = '2026-12-31T00:00:00.000Z';

/** What a later round's Taster says of one earlier finding, by the number its input lists it under. */
export interface Judgement {
  id: number;
  state: 'fixed' | 'argued' | 'open';
  reason: string;
}

export interface GuestRound {
  batchId: string;
  head: string;
  /** The pull request's repository and number. */
  repo?: string;
  issue: number;
  /** The findings the round's Taster raised. */
  findings?: readonly TastingFinding[];
  /** Its judgements of the earlier findings, which only a later round's Taster writes. */
  earlier?: readonly Judgement[];
  /** The Taster skipped, as for a Dependabot bump GitHub proves. */
  skipped?: boolean;
  /** A person stopped the round before its first step and retried it: a stop before the brief's. */
  retried?: boolean;
}

export const guestFinding = (why: string, file = 'src/export.ts', line = 3): TastingFinding => ({
  severity: 'minor',
  why,
  introduced: true,
  confidence: 0.9,
  file,
  line,
});

const ref = ({ batchId }: GuestRound, stepId: string) => ({ batchId, stepId, attempt: 1 }) as const;

const worktreeAt = (round: GuestRound, stepId: string) => {
  const path = `/work/${round.batchId}/${stepId}/1`;
  return {
    session: { id: randomUUID(), agent: 'claude_sub' as const, worktree: path },
    worktree: {
      repo: round.repo ?? 'acme/web',
      path,
      branch: `foedrum/${round.batchId}/${stepId}/1`,
      commit: round.head,
    },
  };
};

const stoppedAndRetried = ({ batchId }: GuestRound): Event[] => [
  eventBuilders['batch.stuck']({
    batchId,
    reason: { kind: 'stopped', stepId: 'checks', ...by },
    options: ['retry', 'cancel'],
    remindAt: later,
    at,
  }),
  eventBuilders['batch.resumed']({ batchId, ...by, action: 'retry' }),
];

const started = (round: GuestRound, stepId: string): Event[] => [
  eventBuilders['step.scheduled']({ ...ref(round, stepId), deadlineAt: later }),
  eventBuilders['step.started']({ ...ref(round, stepId), at, ...worktreeAt(round, stepId) }),
];

/**
 * The round up to its Taster's attempt, which runs: what that attempt's prompt is planned from.
 * A skipped Taster has no attempt, only the skip.
 */
export const tasting = (round: GuestRound): Event[] => {
  const { batchId, head, issue, repo = 'acme/web' } = round;
  return [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue, repo },
      routeBy: later,
      claimedPullRequest: claimOrigin(head),
    }),
    recipeChosenBy.label({ batchId, recipe: 'guest-tasting', reason: 'a claimed pull request' }),
    ...(round.retried === true ? stoppedAndRetried(round) : []),
    ...started(round, 'checks'),
    eventBuilders['step.finished'](ref(round, 'checks')),
    eventBuilders['step.skipped']({ batchId, stepId: 'run', when: 'not a Dependabot bump' }),
    ...(round.skipped === true
      ? [eventBuilders['step.skipped']({ batchId, stepId: 'taste', when: 'dependabot' })]
      : started(round, 'taste')),
  ];
};

/** The round Stuck on its brief, which waits for a person's answer. */
export const stopped = (round: GuestRound): Event[] => {
  const output = {
    status: 'done' as const,
    summary: 'Tasted',
    assumptions: [],
    verdict: 'approve',
    findings: round.findings ?? [],
    ...(round.earlier === undefined ? {} : { earlier: round.earlier }),
  };
  return [
    ...tasting(round),
    ...(round.skipped === true
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref(round, 'taste'),
            // Through JSON, as the event log keeps it.
            outcome: { kind: 'succeeded', output: JSON.parse(JSON.stringify(output)) },
          }),
        ]),
    eventBuilders['batch.stuck']({
      batchId: round.batchId,
      reason: { kind: 'guest_brief', stepId: 'taste' },
      options: ['answer', 'cancel'],
      remindAt: later,
      at,
    }),
  ];
};

/** The round a person answered post: on tap, its brief due. */
export const answeredPost = (round: GuestRound): Event[] => [
  ...stopped(round),
  eventBuilders['batch.resumed']({ batchId: round.batchId, ...by, action: 'answer' }),
  eventBuilders['batch.on_tap']({ batchId: round.batchId, pullRequests: [] }),
];

/** The round a person answered stop, which ended it with nothing posted. */
export const answeredStop = (round: GuestRound): Event[] => [
  ...stopped(round),
  eventBuilders['batch.cancelled']({ at, batchId: round.batchId, ...by }),
];

/** The round whose brief was posted as the comment `comment`, as the effect ledger records it. */
export const posted = (round: GuestRound, comment = 101): Event[] => [
  ...answeredPost(round),
  eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId: round.batchId, effect: 'guest-brief' }),
    result: { comment },
  }),
];
