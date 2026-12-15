// The decisions of measuring a change to text a model reads, for the split-batch recipe: which of
// the changed files are text, which escaped cases the change steers, how the old and the new text
// are measured on them, which cases the new text still misses, and the report the pull request
// shows. The comparison itself is injected: nothing here starts a process. The set and the
// comparison: docs/design/evaluation.md.

import type { Key, RunRecord } from './core.ts';

/** Which text a case is measured with: the file as the base has it, or as the batch changed it. */
export type TextVersion = 'old' | 'new';

/** One call of the tasting comparison: `runs` runs of each of `cases` with one version of the text. */
export interface TextComparisonCall {
  version: TextVersion;
  /** The names of the escaped cases, which are the records' setups. */
  cases: readonly string[];
  runs: number;
  /** Whether the findings reach the scoring without the version they come from. */
  blinded: boolean;
}

/** The tasting comparison: one record per case and run, its `setup` the case's name. */
export type TextComparison = (call: TextComparisonCall) => Promise<readonly RunRecord<string>[]>;

/** The defects found in each run of one version, all measured cases together. */
export interface FoundPerRun {
  /** The defects found in run 1, 2, … of the version. */
  perRun: readonly number[];
  lowest: number;
  highest: number;
}

/** A change to text that was measured on the cases it steers. */
export interface MeasuredText {
  kind: 'measured';
  /** The cases the change steers, in the order of the keys. */
  cases: readonly string[];
  /** The cases with a defect that no run of the new text found. */
  missed: readonly string[];
  /** What each version's runs recorded, per case and run. */
  records: { old: readonly RunRecord<string>[]; new: readonly RunRecord<string>[] };
  /** The defects of the steered cases. */
  defects: number;
  old: FoundPerRun;
  new: FoundPerRun;
  /** Whether the new text found more in all the runs together than the old. */
  better: boolean;
  /** The measurement report the pull request shows. */
  report: string;
}

/** What measuring a change ends with. */
export type TextMeasuring =
  | MeasuredText
  /** The change steers no escaped case, so there is nothing to measure. */
  | { kind: 'skipped'; reason: string }
  /** The change touches a file that is not text a model reads: the batch stops before its pull request. */
  | { kind: 'stopped'; outside: readonly string[]; reason: string };

export interface TextMeasureInput {
  /** The files the batch changed, as git writes them: relative to the root, with `/`. */
  changed: readonly string[];
  /** The key of every escaped case, by the case's name. */
  keys: Readonly<Record<string, Key>>;
  /** How many runs of each case a version gets. */
  runs: number;
  /** The first measuring, when this is the round after the brewer tightened the text. */
  before?: MeasuredText;
}

/**
 * Measures the change: stops on a file that is no text a model reads, skips when no case is
 * steered, and otherwise runs the old and the new text on the steered cases and reports. With
 * `before`, only the cases it missed are measured again, with the new text.
 */
export const measureText = async (
  _input: TextMeasureInput,
  _compare: TextComparison,
): Promise<TextMeasuring> => {
  throw new Error('not implemented');
};
