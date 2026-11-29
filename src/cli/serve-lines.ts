// The lasting lines `foedrum serve` prints for what a person must know (ADR 0434): what a batch did
// between two ticks, the cleanup of a batch and a read of GitHub that failed, in a person's words.

import { calledAs, orderName } from '../engine/claim-orders.ts';
import type { DriverNotice } from '../engine/driver.ts';
import { type Batch, foldedBatch, type State } from '../engine/fold.ts';
import type { IntakeNotice } from '../engine/intake.ts';
import { FINDINGS_ANSWER } from '../engine/status-comment.ts';
import { messageOf } from '../platform/errors.ts';
import { pullRequestOf, type StuckReason } from '../schemas/events.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import { openTaskTreeReason } from '../workspace/attempt-worktrees.ts';
import { number } from './brewer-report.ts';
import { elapsed } from './live-line.ts';
import { stuckOn } from './status.ts';
import { findingLines } from './stuck.ts';

/** The lane of a Stuck batch. */
type StuckLane = Extract<Batch['lane'], { kind: 'stuck' }>;

/** The attempts of `batch`, each named `<step> #<n>`; none for a batch the other tick did not know. */
const attemptNames = (batch: Batch | undefined): Set<string> =>
  new Set(
    [...(batch?.steps.values() ?? [])].flatMap(({ id, attempts }) =>
      [...attempts.keys()].map((attempt) => `${id} #${attempt}`),
    ),
  );

/** The pull requests of `batch` while it is on tap; none in another lane, or for a batch not known. */
const onTap = (batch: Batch | undefined): readonly string[] =>
  batch?.lane.kind === 'on_tap' ? batch.lane.pullRequests : [];

/** Text a model wrote, on one line: whitespace of any kind, a line break too, becomes one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ');

/** How a step's attempt ended, in words: a new outcome kind is a compile error until it has them. */
const OUTCOME_WORDS: Record<StepOutcome['kind'], string> = {
  succeeded: 'succeeded',
  failed: 'failed',
  needs_input: 'needs input',
  cancelled: 'cancelled',
};

/** The lines for the attempts of `batch` that ended since `before`, in the order of its steps. */
const endedLines = (name: string, batch: Batch, before: Batch | undefined): string[] =>
  [...batch.steps.values()].flatMap(({ id, attempts }) =>
    [...attempts.values()].flatMap((attempt) => {
      if (attempt.phase !== 'finished') return [];
      if (before?.steps.get(id)?.attempts.get(attempt.attempt)?.phase === 'finished') return [];
      const { usage, receipt } = attempt;
      const took = [
        ...(receipt?.durationMs === undefined ? [] : [elapsed(receipt.durationMs)]),
        ...(usage === undefined
          ? []
          : [`${number(usage.inputTokens)} input, ${number(usage.outputTokens)} output tokens`]),
      ];
      const said = `${name} ${id} #${attempt.attempt} ${OUTCOME_WORDS[attempt.outcome.kind]}`;
      return [took.length === 0 ? said : `${said} (${took.join(', ')})`];
    }),
  );

/** What an option needs after the batch's number, as `foedrum --help` names it; none for the others. */
const OPTION_ARGUMENTS: Readonly<Record<string, string>> = {
  recipe: '<recipe> "<reason>"',
  rewind: '<step> <owner/name>=<commit>',
  answer: '<answers>...',
};

/**
 * The command a person types for `option` of the batch called `called` that is Stuck for `reason`,
 * with what it needs: the answer to a findings stop takes its findings by number (ADR 0469).
 */
export const typedOption = (option: string, called: string, reason: StuckReason): string => {
  const more =
    option === 'answer' && reason.kind === 'blocked' ? FINDINGS_ANSWER : OPTION_ARGUMENTS[option];
  return `foedrum ${option} ${called}${more === undefined ? '' : ` ${more}`}`;
};

/**
 * The open findings of a findings stop that offers answer, numbered as `foedrum answer` takes them,
 * on the line of the stop; none for another stop (ADR 0469).
 */
const numberedFindings = (state: State, batch: Batch, lane: StuckLane): string[] =>
  lane.options.includes('answer') &&
  lane.reason.kind === 'blocked' &&
  lane.reason.roundsOut !== undefined
    ? [
        `open findings: ${findingLines(state, batch, lane.reason.stepId, lane.reason.roundsOut, true).join('; ')}`,
      ]
    : [];

/**
 * The lines for what changed in each batch from `before` to `after`, the folded states of two ticks:
 * a step that ended, a batch that got Stuck, a pull request that opened, merged or closed. No line
 * for a batch that stays as it was. `announced` is the memory of the pull requests said opened,
 * which the caller keeps from tick to tick.
 */
export const lastingLines = (
  before: State,
  after: State,
  announced: Set<string> = new Set(),
): string[] =>
  [...after.batches.values()].flatMap((batch) => {
    const earlier = before.batches.get(batch.id);
    const name = orderName(after, batch);
    const called = calledAs(after, batch);
    const { lane } = batch;
    // A batch that was Stuck, moved on and got Stuck again for the same reason started an attempt
    // between the two ticks; a reminder of the same stop started none.
    const known = attemptNames(earlier);
    const movedOn = [...attemptNames(batch)].some((attempt) => !known.has(attempt));
    const stuck =
      lane.kind !== 'stuck' || (earlier?.lane.kind === 'stuck' && !movedOn)
        ? []
        : [
            `${name} is stuck: ${[oneLine(stuckOn(lane.reason, called, batch)), ...numberedFindings(after, batch, lane)].join('; ')}; to move it on: ${lane.options.map((option) => typedOption(option, called, lane.reason)).join(', ')}`,
          ];
    // A batch sent back to brew a fix, or skipped back from Stuck, goes on tap again with the pull
    // request it had: `announced` holds each one a tick has shown on tap, so it opens once.
    const key = (url: string): string => `${batch.id} ${url}`;
    for (const url of onTap(earlier)) announced.add(key(url));
    const opened = onTap(batch)
      .filter((url) => !announced.has(key(url)))
      .map((url) => {
        announced.add(key(url));
        return `${name} opened pull request ${url}`;
      });
    const ended = Object.entries(batch.pullRequestEnds ?? {})
      .filter(([url]) => earlier?.pullRequestEnds?.[url] === undefined)
      .map(
        ([url, end]) =>
          `${name} pull request ${url} was ${end === 'merged' ? 'merged' : 'closed without merging'}`,
      );
    return [...endedLines(name, batch, earlier), ...stuck, ...opened, ...ended];
  });

/** A pull request's link as `#<n>`. */
const shortLink = (url: string): string => `#${pullRequestOf(url).number}`;

/** A batch's cleanup in a person's words, with the pull request `state` holds for the batch. */
export const cleanedLine = (
  notice: Extract<DriverNotice, { kind: 'cleaned' }>,
  state: State,
): string => {
  const batch = foldedBatch(state, notice.batchId);
  const { done, kept, failed } = notice.report;
  const copies = done.filter((line) => line.startsWith('removed worktree ')).length;
  // The branch the cleanup keeps for a check that fails on an open pull request (ADR 0219).
  const lastBranch = kept.filter((line) => line.endsWith(`: ${openTaskTreeReason(batch.id)}`));
  const rest = [...kept.filter((line) => !lastBranch.includes(line)), ...failed];
  // The pull request is named as the reason there was something to clean: a cleanup that found no
  // working copy does not repeat the line of the pull request's opening.
  const pullRequests = onTap(batch);
  const opened =
    copies > 0 && pullRequests.length > 0
      ? ` opened pull request ${pullRequests.map(shortLink).join(', ')};`
      : '';
  const cleaned =
    copies === 0
      ? 'cleaned nothing'
      : `cleaned its ${copies} working cop${copies === 1 ? 'y' : 'ies'}`;
  const keeping =
    lastBranch.length === 0
      ? ''
      : ', keeping its last branch in case a check on the pull request fails';
  const more = rest.length === 0 ? '' : `; ${rest.join('; ')}`;
  return `${orderName(state, batch)}${opened} ${cleaned}${keeping}${more}`;
};

/**
 * An intake read that failed, in one line that says what failed and that the next pass tries
 * again; the raw error follows it only where no live line is drawn.
 */
export const readFailureLine = (
  notice: Extract<IntakeNotice, { kind: 'failed' }>,
  live: boolean,
): string =>
  live
    ? `the intake failed ${notice.what}; the next pass tries again`
    : `the intake failed ${notice.what}: ${messageOf(notice.error)}; the next pass tries again`;
