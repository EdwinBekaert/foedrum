// Events of a batch that brewed, pushed and opened its pull request, and the records of the checks
// on its head and on its merged tree: what a failing pull request sends back
// (docs/design/intake/open-pull-requests.md).

import assert from 'node:assert/strict';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { briefKey, readyOf } from '../../src/engine/merge-brief.ts';
import type { Event, GravityReading, HeadCheck } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const OPEN = 'open-pull-request';
export const fixPullRequest = 'https://github.com/acme/api/pull/12';
export const firstHead = 'c'.repeat(40);
export const secondHead = 'd'.repeat(40);
export const failedCheck: HeadCheck = {
  name: 'ci / test',
  kind: 'check_run',
  conclusion: 'failure',
  url: 'https://github.com/acme/api/actions/runs/1/job/2',
};
export const passedCheck: HeadCheck = {
  name: 'ci / lint',
  kind: 'check_run',
  conclusion: 'success',
};
/** The base's tip a merged-tree check ran at. */
export const baseTip = 'e'.repeat(40);
/** The first reading that did not pass on a merged tree. */
export const mergedFailure: GravityReading = {
  result: 'exited',
  durationMs: 0,
  check: 'test',
  command: 'npm test',
  exitCode: 1,
  tail: 'not ok 1 - adds\n# fail 1',
};

/**
 * The record of a check of the merged tree of `head` with `main` at `tip`, failed by default; with
 * no `head`, a record that names none, which the fold counts for any head of the pull request.
 */
export const baseChecked = (
  batchId: string,
  head: string | undefined,
  tip = baseTip,
  found: Record<string, unknown> = { failed: mergedFailure },
  pullRequest = fixPullRequest,
): Event =>
  eventBuilders['pull_request.base_checked']({
    batchId,
    pullRequest,
    branch: 'main',
    tip,
    ...(head === undefined ? {} : { head }),
    ...(found as Partial<Extract<Event, { type: 'pull_request.base_checked' }>>),
  });

/**
 * The record that the check of the merged tree of `pullRequest` waits for a check slot, or holds
 * one, or that its run ended and released the slot it held.
 */
export const slotRecord = (
  batchId: string,
  phase: 'waits' | 'taken' | 'released',
  deadlineAt: string,
  pullRequest = fixPullRequest,
): Event =>
  eventBuilders['pull_request.base_check_slot']({ batchId, pullRequest, phase, deadlineAt });

/** The push key of `round`: `push` for the first, `push.<n>` after. */
export const pushKeyText = (batchId: string, round = 1): string =>
  JSON.stringify([batchId, round === 1 ? 'push' : `push.${round}`]);

export const branchOf = (batchId: string): string => `foedrum/acme/brewery/${batchId}/acme.api`;

/** The effect that records the push of `round` at `commit`. */
export const pushed = (
  batchId: string,
  commit: string,
  round = 1,
  more: Record<string, unknown> = {},
): Event =>
  eventBuilders['effect.applied']({
    key: pushKeyText(batchId, round),
    result: { branch: branchOf(batchId), commit, from: `refs/heads/${commit}`, ...more },
  });

/** The order of batch `batchId` (issue `issue`) and the choice of `recipe` for it. */
export const orderedWith = (batchId: string, recipe: string, issue = 100): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue } }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
];

/** The schedule of attempt `attempt` of `stepId`, along `route` when it has one. */
export const scheduled = (
  batchId: string,
  stepId: string,
  attempt: number,
  route?: Extract<Event, { type: 'step.scheduled' }>['route'],
): Event =>
  eventBuilders['step.scheduled']({
    batchId,
    stepId,
    attempt,
    deadlineAt: '2026-10-15T14:00:00.000Z',
    ...(route === undefined ? {} : { route }),
  });

/** The start and the success of attempt `attempt` of `stepId`, started in `worktree` when it has one. */
export const step = (
  batchId: string,
  stepId: string,
  attempt: number,
  output: unknown = null,
  worktree?: Extract<Event, { type: 'step.started' }>['worktree'],
): Event[] => [
  eventBuilders['step.started']({
    batchId,
    stepId,
    attempt,
    ...(worktree === undefined ? {} : { worktree }),
  }),
  eventBuilders['step.finished']({
    batchId,
    stepId,
    attempt,
    outcome: { kind: 'succeeded', output: output as null },
  }),
];

/**
 * Batch `batchId` of `recipe` (`plan`, then the openPullRequest step) brewed, pushed `head` and
 * opened its pull request, and is On tap with it.
 */
export const openedOnTap = (
  batchId = 'b1',
  recipe = 'ale',
  head = firstHead,
  pullRequest = fixPullRequest,
): Event[] => [
  ...orderedWith(batchId, recipe),
  eventBuilders['step.scheduled']({
    batchId,
    stepId: 'plan',
    deadlineAt: '2026-10-15T11:00:00.000Z',
  }),
  ...step(batchId, 'plan', 1),
  eventBuilders['step.scheduled']({
    batchId,
    stepId: OPEN,
    deadlineAt: '2026-10-15T11:00:00.000Z',
  }),
  pushed(batchId, head),
  eventBuilders['effect.applied']({
    key: JSON.stringify([batchId, 'pull_request']),
    result: pullRequest,
  }),
  ...step(batchId, OPEN, 1, { pullRequest }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [pullRequest] }),
];

/** `openedOnTap`, whose repository has no drafts, so the pull request opened ready. */
export const openedDraftlessOnTap = (): Event[] => {
  const key = JSON.stringify(['b1', 'pull_request']);
  return openedOnTap().map((event) =>
    event.type === 'effect.applied' && event.key === key
      ? eventBuilders['effect.applied']({
          key,
          result: { url: fixPullRequest, draftless: true },
        })
      : event,
  );
};

/** The record that every check on `head` finished, with `checks`. */
export const checksFinished = (
  batchId: string,
  head: string,
  checks: readonly HeadCheck[] = [failedCheck, passedCheck],
  pullRequest = fixPullRequest,
): Event =>
  eventBuilders['pull_request.checks_finished']({
    batchId,
    pullRequest,
    head,
    checks: [...checks],
  });

/** The record that a check on `head` still runs. */
export const checksPending = (batchId: string, head: string, pullRequest = fixPullRequest): Event =>
  eventBuilders['pull_request.checks_pending']({
    batchId,
    pullRequest,
    head,
    since: '2026-10-15T10:00:00.000Z',
  });

/** A head no push of the batch made: someone else's commit. */
export const theirHead = 'a'.repeat(40);

/**
 * `events`, then the merge brief of the record that makes the pull request of `b1` ready; with
 * `awaitsVerdict`, one posted while the Barkeeper decides what is ready.
 */
export const briefed = (events: readonly Event[], more: { awaitsVerdict?: true } = {}): Event[] => {
  const state = fold(events);
  const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
  const ready = readyOf(state, batch) ?? assert.fail('the pull request is not ready');
  const { pullRequest, head, digest } = ready;
  const posted = eventBuilders['effect.applied']({
    key: effectKey.encode(briefKey('b1', 1)),
    result: { comment: 5, pullRequest, head, digest, ...more },
  });
  return [...events, posted];
};

/** The first mark of brief 1 of `b1` to `to`: made ready, or a draft, as `result` says. */
export const briefMarked = (to: 'ready' | 'draft', result: Record<string, true>): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode({ batchId: 'b1', effect: `brief.1.${to}.1` }),
    result,
  });

/** `b1` on tap, its checks passed, its merge brief posted and its pull request marked ready. */
export const readyOnTap = (): Event[] => [
  ...briefed([...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])]),
  briefMarked('ready', { ready: true }),
];

/**
 * `readyOnTap`, whose pull request a person then made a draft: Foedrum finds it one while the
 * checks run again, and its brief is current once they pass, but Foedrum marks it ready no more.
 */
export const heldDraft = (): Event[] => [
  ...readyOnTap(),
  checksPending('b1', firstHead),
  briefMarked('draft', { held: true }),
  checksFinished('b1', firstHead, [passedCheck]),
];

/**
 * A fix round of batch `batchId` sent back from `head`: `plan` again along the route, then the
 * action, which pushes `next` as round `round`, and On tap again. With `tip`, the merged tree with
 * the base at `tip` sent it back.
 */
export const fixRound = (
  batchId: string,
  head: string,
  next: string,
  round = 2,
  pullRequest = fixPullRequest,
  tip?: string,
): Event[] => [
  eventBuilders['step.scheduled']({
    batchId,
    stepId: 'plan',
    attempt: round,
    deadlineAt: '2026-10-15T11:00:00.000Z',
    route: {
      from: OPEN,
      why: 'pull_request',
      pullRequest,
      head,
      ...(tip === undefined ? {} : { cause: 'merged_check', tip }),
    },
  }),
  ...step(batchId, 'plan', round),
  eventBuilders['step.scheduled']({
    batchId,
    stepId: OPEN,
    attempt: round,
    deadlineAt: '2026-10-15T11:00:00.000Z',
  }),
  pushed(batchId, next, round),
  ...step(batchId, OPEN, round, { pullRequest }),
  eventBuilders['batch.on_tap']({ batchId, pullRequests: [pullRequest] }),
];
