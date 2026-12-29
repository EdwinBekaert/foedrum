// `foedrum stuck`: every Stuck batch with what happened and why, what the person decides, each
// option it offers with its command and what it does, and the questions it asks, numbered in the
// order `foedrum answer` takes their answers. The rules are docs/design/humans/states.md's.

import { BROKEN_QUESTION } from '../engine/broken-project.ts';
import { calledAs, orderName } from '../engine/claim-orders.ts';
import type { Batch, State } from '../engine/fold.ts';
import { GUEST_BRIEF_QUESTION } from '../engine/guest-brief.ts';
import {
  issueUrl,
  ORDER_CHANGED_QUESTION,
  PROOF_CHANGED_QUESTION,
} from '../engine/order-changes.ts';
import {
  cleanedWhat,
  cleaningLines,
  ORDER_CLEANED_QUESTION,
  ORDER_SECRET_QUESTION,
  secretLines,
} from '../engine/order-secrets.ts';
import { atGate } from '../engine/plan-applied.ts';
import { knownCommits } from '../engine/pull-request.ts';
import { PUSH_REFUSED_QUESTION } from '../engine/push-refused.ts';
import { scopeLines } from '../engine/scope-review.ts';
import {
  gateNextStep,
  refusedLines,
  reviewNextStep,
  roundsText,
  STEP_BACK,
} from '../engine/status-comment.ts';
import { remediesFor } from '../engine/stop-history.ts';
import {
  answerFormsOf,
  cannotTellText,
  decidesWhat,
  forAPersonHeading,
  leftForPerson,
  oneLine,
  stuckLines,
  verdictAt,
} from '../engine/stuck-text.ts';
import type { StuckOption, StuckReason } from '../schemas/events.ts';
import { columns } from './columns.ts';
import { findingLines } from './finding-lines.ts';
import { printable } from './printable.ts';
import { describeState, failingParts, issueOf, stuckOn, unreadable } from './status.ts';
import { stuckCounts, stuckKinds } from './stuck-counts.ts';

/** A Stuck batch's state and what it waits for; what happened is under it. */
const stuckHead = (state: State, batch: Batch): string => {
  const { state: now, short } = describeState(state, batch);
  return `${now}: ${short}`;
};

/**
 * The open findings a findings route that ran out of rounds left, one line each with secrets left
 * out, numbered when the stop offers answer, and the recommendation to step back; nothing for any
 * other reason.
 */
const openLines = (
  state: State,
  batch: Batch,
  reason: StuckReason,
  options: readonly StuckOption[],
): string[] => {
  if (reason.kind !== 'blocked' || reason.roundsOut === undefined) return [];
  const { stepId, roundsOut } = reason;
  const answers = options.includes('answer');
  const listed = findingLines(state, batch, stepId, roundsOut, answers).map(
    (line) => `    ${line}`,
  );
  if (leftForPerson(roundsOut)) return [`  ${forAPersonHeading()}:`, ...listed];
  const after = roundsText(roundsOut.rounds);
  return [
    ...(listed.length === 0
      ? [`  still open after ${after}: no finding was recorded`]
      : [`  still open after ${after}:`, ...listed]),
    `  ${STEP_BACK}`,
  ];
};

/** The verdict of a stop at a check of a bug report and each line of its evidence; none at another stop. */
const verdictLines = (reason: StuckReason): string[] => {
  const shown = verdictAt(reason);
  return shown === undefined
    ? []
    : [`  verdict: ${shown.verdict}`, ...shown.evidence.map((line) => `    ${oneLine(line)}`)];
};

/** A line for each batch marked failing that is not Stuck: one on tap, say. */
export const markedFailing = (state: State): string[] =>
  [...state.batches.values()].flatMap((batch) =>
    batch.lane.kind === 'stuck'
      ? []
      : failingParts(batch).map(
          (part) => `${batch.id}  ${orderName(state, batch)}  ${batch.lane.kind}: ${part}`,
        ),
  );

/**
 * What `foedrum stuck` prints: each Stuck batch, in the order they were ordered, and at the end how
 * many kinds of past stops there are, or with `history` the stops themselves.
 */
export const formatStuck = (state: State, history = false): string => {
  const stuck = [...state.batches.values()].flatMap((batch) =>
    batch.lane.kind === 'stuck' ? [{ batch, lane: batch.lane }] : [],
  );
  const marked = markedFailing(state);
  const also = marked.length === 0 ? [] : ['', ...marked];
  const counts = history ? stuckCounts(state) : stuckKinds(state);
  if (stuck.length === 0) return `${['No Stuck batches.', ...also, ...counts].join('\n')}\n`;
  // One whose rendering throws is still listed, with what it offers.
  const read = <T>(reading: () => T, instead: (error: unknown) => T): T => {
    try {
      return reading();
    } catch (error) {
      return instead(error);
    }
  };
  const heads = columns(
    stuck.map(({ batch }) =>
      read(
        () => [
          batch.id,
          orderName(state, batch),
          [stuckHead(state, batch), ...failingParts(batch)].join('; '),
        ],
        (error) => [batch.id, issueOf(batch), `stuck: ${unreadable(batch, error)}`],
      ),
    ),
    '',
  );
  const lines = stuck.flatMap(({ batch, lane }, i) => {
    const called = calledAs(state, batch);
    const { reason } = lane;
    // The options of one whose sentence cannot be rendered are still its own.
    const offered = [
      '  options:',
      ...stuckLines(reason, lane.options, called, batch).map(
        ({ command, does }) => `    ${command} (${does})`,
      ),
    ];
    return [
      // `heads` has one line per batch, so the slice is that batch's own line.
      ...heads.slice(i, i + 1),
      ...read(
        () => [
          `  what happened: ${oneLine(stuckOn(reason, called, batch))}`,
          // The points of a pilot's scope that waits for its review.
          ...scopeLines(batch, knownCommits(state, batch.id)).map((line) => `    ${line}`),
          ...(reason.kind === 'needs_input'
            ? reason.questions.map(
                ({ q, options, recommended }, n) =>
                  `  ${n + 1}. ${oneLine(q)} (${options.map(oneLine).join(', ')}; recommended: ${oneLine(recommended)})`,
              )
            : []),
          // What a check of a bug report found, and the lines that show it.
          ...verdictLines(reason),
          // The issue that changed since its approval, and the one question.
          ...(reason.kind === 'order_changed' && batch.repo !== undefined
            ? [
                `  issue: ${issueUrl(batch.repo, batch.issue)}`,
                `  1. ${ORDER_CHANGED_QUESTION} (continue, stop)`,
              ]
            : []),
          // The issue that holds what looks like a secret, what the scan found there, and the one question.
          ...(reason.kind === 'sanitize' && batch.repo !== undefined
            ? [
                `  issue: ${issueUrl(batch.repo, batch.issue)}`,
                ...(reason.cleaning === undefined
                  ? [
                      ...secretLines(reason).map((line) => `    ${line}`),
                      `  1. ${ORDER_SECRET_QUESTION} (continue, keep, stop)`,
                    ]
                  : [
                      `    ${cleanedWhat(reason.cleaning)}`,
                      ...cleaningLines(reason.cleaning, oneLine).map((line) => `    ${line}`),
                      `  1. ${ORDER_CLEANED_QUESTION} (continue, stop)`,
                    ]),
              ]
            : []),
          // The source issue that changed since its approval, and the one question.
          ...(reason.kind === 'proof_changed'
            ? [
                `  issue: ${issueUrl(reason.repo, reason.issue)}`,
                `  1. ${PROOF_CHANGED_QUESTION} (continue, skip)`,
              ]
            : []),
          // What the scan found, and the one question.
          ...(reason.kind === 'push_refused'
            ? [
                ...refusedLines(reason).map((line) => `    ${line}`),
                `  1. ${PUSH_REFUSED_QUESTION} (allow "<why>", stop)`,
              ]
            : []),
          // The one question of a brief that waits to be posted.
          ...(reason.kind === 'guest_brief' ? [`  1. ${GUEST_BRIEF_QUESTION} (post, stop)`] : []),
          // What is wrong with each broken file, a repository's own text, and the one question.
          ...(reason.kind === 'broken_project'
            ? [
                ...reason.files.map(
                  ({ path, problem }) => `    ${oneLine(printable(`${path}: ${problem}`))}`,
                ),
                ...(reason.rest ?? []).map((line) => `    ${oneLine(printable(line))}`),
                `  1. ${BROKEN_QUESTION} (${answerFormsOf(reason).join(', ')})`,
              ]
            : []),
          ...read(
            () => openLines(state, batch, reason, lane.options),
            () => [],
          ),
          // What to do with a plan or a scope that waits for its review.
          ...(reason.kind === 'plan_review'
            ? [
                `  next: ${(atGate(batch, reason) ? gateNextStep : reviewNextStep(batch, reason))(called, (command) => command)}`,
              ]
            : []),
          `  you decide: ${decidesWhat(reason, batch)}`,
          ...offered,
          `  ${cannotTellText(batch, reason, called, (text) => text, undefined, remediesFor(state, batch))}`,
        ],
        () => offered,
      ),
    ];
  });
  const count = `${stuck.length} Stuck ${stuck.length === 1 ? 'batch' : 'batches'}`;
  return `${[count, '', ...lines, ...also, ...counts].join('\n')}\n`;
};
