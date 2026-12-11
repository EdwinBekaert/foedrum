// The open findings of a findings stop as a line of the terminal says them: `foedrum stuck`, the
// lines of `foedrum serve` and the row of `foedrum status`.

import { calledAs } from '../engine/claim-orders.ts';
import type { Batch, State } from '../engine/fold.ts';
import { withoutSecrets } from '../engine/out-doc-text.ts';
import { findingText, knownCommits } from '../engine/pull-request.ts';
import { longest } from '../engine/status-comment.ts';
import { findingsAnswer } from '../engine/stuck-text.ts';
import type { RoundsOut } from '../schemas/events.ts';

/**
 * The open findings of a findings stop, one line each with secrets left out, then how many more
 * there were; numbered from 1 when `numbered`, as `foedrum answer` takes them.
 */
export const findingLines = (
  state: State,
  batch: Batch,
  stepId: string,
  roundsOut: RoundsOut,
  numbered: boolean,
): string[] => {
  const isCommit = knownCommits(state, batch.id);
  const shown = (text: string): string => {
    // A finding's text is a model's: a control character in it (an escape that moves the cursor)
    // is a space on the terminal's line, as whitespace is.
    const line = withoutSecrets(text, stepId, isCommit)
      .replace(/[\p{Cc}\s]+/gu, ' ')
      .trim();
    return line.length <= longest ? line : `${line.slice(0, longest - 1)}…`;
  };
  const listed = roundsOut.open.map(
    (finding, at) =>
      `${numbered ? `${at + 1}. ` : ''}${shown(findingText(finding))}: ${shown(finding.why)}`,
  );
  if (roundsOut.more > 0) listed.push(`and ${roundsOut.more} more`);
  return listed;
};

/**
 * The open findings of a findings stop that offers answer, numbered as `foedrum answer` takes them,
 * on one line, and the line to type; none for a batch that is not at such a stop.
 */
export const numberedFindings = (state: State, batch: Batch): string[] => {
  const { lane } = batch;
  return lane.kind === 'stuck' &&
    lane.options.includes('answer') &&
    lane.reason.kind === 'blocked' &&
    lane.reason.roundsOut !== undefined
    ? [
        `open findings: ${findingLines(state, batch, lane.reason.stepId, lane.reason.roundsOut, true).join('; ')}`,
        `answer: foedrum answer ${calledAs(state, batch)} ${findingsAnswer(lane.reason.roundsOut)}`,
      ]
    : [];
};
