// The decisions of node scripts/tasting-compare.ts --escaped: a case of the escaped-defect set,
// how a run's Tasters are scored against its key, and the history line a run adds. Nothing here
// starts a process. The set: docs/design/evaluation.md.

import type { Key, RunRecord, TasterAttempt } from './core.ts';

/** A case's `case.json`: the commit its change started from, and the head brewed before the fix. */
export interface EscapedCase {
  start: string;
  head: string;
}

/** The case of `case.json`'s text; throws when it is not one. */
export const readCase = (_text: string): EscapedCase => {
  throw new Error('not implemented');
};

/** The ids of the defects of `key` that a finding of `attempts` is on, whatever lens it names. */
export const foundIn = (_attempts: readonly TasterAttempt[], _key: Key): string[] => {
  throw new Error('not implemented');
};

/** What a history line is made of: the runs of every case, each scored against its case's key. */
export interface HistoryInput {
  /** The day of the run, as the history writes it. */
  date: string;
  /** The last commit that changed a lens or the Taster's prompt. */
  commit: string;
  /** The Taster setup that tasted. */
  setup: string;
  /** The key of each case, by the case's name, which is its records' setup. */
  keys: Readonly<Record<string, Key>>;
  records: readonly RunRecord<string>[];
}

/** One JSON line per run number of `input.records`, each scored over all its cases. */
export const historyLinesOf = (_input: HistoryInput): string[] => {
  throw new Error('not implemented');
};

/** The file a run's history lines are appended to: the repository's own, or a scratch one for a dry run. */
export const historyPathOf = (_root: string, _dryRun: boolean): string => {
  throw new Error('not implemented');
};
