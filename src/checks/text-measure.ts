// The check step of the split-batch recipe: it measures a batch's change to text a model reads and
// ends the step as the recipe's routes read it. The decisions are measureText's
// (scripts/tasting-compare/text.ts); this wraps them for a step, with the files the batch changed,
// the escaped cases' keys and the tasting comparison injected, so nothing here starts a process.

import type { Key } from '../../scripts/tasting-compare/core.ts';
import type {
  MeasuredText,
  TextComparison,
  TextMeasuring,
} from '../../scripts/tasting-compare/text.ts';
import type { Ending } from '../engine/decide.ts';

export interface TextMeasureDeps {
  /** The files the batch changed, as git writes them. */
  changed: () => Promise<readonly string[]>;
  /** The key of every escaped case, by the case's name. */
  keys: () => Promise<Readonly<Record<string, Key>>>;
  compare: TextComparison;
  /** How many runs of each case a version gets. */
  runs: number;
}

/** What one attempt of the measuring step ends with. */
export interface TextMeasureEnd {
  ending: Ending;
  /** What was measured, skipped or stopped; absent when the files or the comparison failed. */
  measuring?: TextMeasuring;
  /** The report the pull request shows (`StepReport.measurement`); absent when nothing was reported. */
  measurement?: string;
}

/**
 * One attempt of the measuring step. `before` is the measuring of the attempt before it, when the
 * brewer tightened the text after it.
 */
export const runTextMeasure = async (
  _deps: TextMeasureDeps,
  _input: { before?: MeasuredText } = {},
): Promise<TextMeasureEnd> => {
  throw new Error('not implemented');
};
