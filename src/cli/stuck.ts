// `foedrum stuck`: every Stuck batch with what happened and why, what the person decides, each
// option it offers with its command and what it does, and the questions it asks, numbered in the
// order `foedrum answer` takes their answers (ADR 0467).

import { calledAs, orderName } from '../engine/claim-orders.ts';
import type { Batch, State } from '../engine/fold.ts';
import { issueUrl, ORDER_CHANGED_QUESTION } from '../engine/order-changes.ts';
import { atGate } from '../engine/plan-applied.ts';
import { PUSH_REFUSED_QUESTION } from '../engine/push-refused.ts';
import {
  gateNextStep,
  planNextStep,
  refusedLines,
  roundsText,
  STEP_BACK,
} from '../engine/status-comment.ts';
import {
  cannotTellText,
  decidesWhat,
  FOR_A_PERSON,
  leftForPerson,
  oneLine,
  stuckLines,
} from '../engine/stuck-text.ts';
import type { StuckOption, StuckReason } from '../schemas/events.ts';
import { columns } from './columns.ts';
import { findingLines } from './finding-lines.ts';
import { describeState, failingParts, issueOf, stuckOn, unreadable } from './status.ts';

/** A Stuck batch's state (ADR 0385) and what it waits for; what happened is under it (ADR 0467). */
const stuckHead = (state: State, batch: Batch): string => {
  const { state: now, short } = describeState(state, batch);
  return `${now}: ${short}`;
};

/**
 * The open findings a findings route that ran out of rounds left, one line each with secrets left
 * out, numbered when the stop offers answer (ADR 0469), and the recommendation to step back
 * (ADR 0192); nothing for any other reason.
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
  if (leftForPerson(roundsOut)) return [`  ${FOR_A_PERSON}:`, ...listed];
  const after = roundsText(roundsOut.rounds);
  return [
    ...(listed.length === 0
      ? [`  still open after ${after}: no finding was recorded`]
      : [`  still open after ${after}:`, ...listed]),
    `  ${STEP_BACK}`,
  ];
};

/** What `foedrum stuck` prints: each Stuck batch, in the order they were ordered. */
export const formatStuck = (state: State): string => {
  const stuck = [...state.batches.values()].flatMap((batch) =>
    batch.lane.kind === 'stuck' ? [{ batch, lane: batch.lane }] : [],
  );
  // A batch marked failing that is not Stuck: on tap, say, which no other line here shows (ADR 0335).
  const marked = [...state.batches.values()].flatMap((batch) =>
    batch.lane.kind === 'stuck'
      ? []
      : failingParts(batch).map(
          (part) => `${batch.id}  ${orderName(state, batch)}  ${batch.lane.kind}: ${part}`,
        ),
  );
  const also = marked.length === 0 ? [] : ['', ...marked];
  if (stuck.length === 0) return `${['No Stuck batches.', ...also].join('\n')}\n`;
  // One whose rendering throws is still listed, with what it offers (ADR 0335).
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
    // The options of one whose sentence cannot be rendered are still its own (ADR 0335).
    const offered = [
      '  options:',
      ...stuckLines(reason, lane.options, called).map(
        ({ command, does }) => `    ${command} (${does})`,
      ),
    ];
    return [
      // `heads` has one line per batch, so the slice is that batch's own line.
      ...heads.slice(i, i + 1),
      ...read(
        () => [
          `  what happened: ${oneLine(stuckOn(reason, called, batch))}`,
          ...(reason.kind === 'needs_input'
            ? reason.questions.map(
                ({ q, options, recommended }, n) =>
                  `  ${n + 1}. ${q} (${options.join(', ')}; recommended: ${recommended})`,
              )
            : []),
          // The issue that changed since its approval, and the one question (ADR 0368).
          ...(reason.kind === 'order_changed' && batch.repo !== undefined
            ? [
                `  issue: ${issueUrl(batch.repo, batch.issue)}`,
                `  1. ${ORDER_CHANGED_QUESTION} (continue, stop)`,
              ]
            : []),
          // What the scan found, and the one question (ADR 0418, ADR 0420).
          ...(reason.kind === 'push_refused'
            ? [
                ...refusedLines(reason).map((line) => `    ${line}`),
                `  1. ${PUSH_REFUSED_QUESTION} (allow "<why>", stop)`,
              ]
            : []),
          ...read(
            () => openLines(state, batch, reason, lane.options),
            () => [],
          ),
          // What to do with a plan that waits for its review (ADR 0275, ADR 0281).
          ...(reason.kind === 'plan_review'
            ? [
                `  next: ${(atGate(batch, reason) ? gateNextStep : planNextStep)(called, (command) => command)}`,
              ]
            : []),
          `  you decide: ${decidesWhat(reason)}`,
          ...offered,
          `  ${cannotTellText(batch, reason, called, (text) => text)}`,
        ],
        () => offered,
      ),
    ];
  });
  const count = `${stuck.length} Stuck ${stuck.length === 1 ? 'batch' : 'batches'}`;
  return `${[count, '', ...lines, ...also].join('\n')}\n`;
};
