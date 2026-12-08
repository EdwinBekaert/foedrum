// The decisions of node scripts/tasting-compare.ts --escaped: a case of the escaped-defect set,
// how a run's Tasters are scored against its key, and the history line a run adds. Nothing here
// starts a process. The set: docs/design/evaluation.md.

import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from '../../src/schemas/zod.ts';
import { type Key, onDefect, type RunRecord, type TasterAttempt, tokensOf } from './core.ts';

const CaseFile = z.strictObject({ start: z.string().min(1), head: z.string().min(1) });

/** A case's `case.json`: the commit its change started from, and the head brewed before the fix. */
export type EscapedCase = z.infer<typeof CaseFile>;

/** The case of `case.json`'s text; throws when it is not one. */
export const readCase = (text: string): EscapedCase => CaseFile.parse(JSON.parse(text));

/** The ids of the defects of `key` that a finding of `attempts` is on, whatever lens it names. */
export const foundIn = (attempts: readonly TasterAttempt[], key: Key): string[] =>
  key.defects
    .filter((defect) =>
      attempts.some(({ findings }) => findings.some((finding) => onDefect(finding, defect))),
    )
    .map(({ id }) => id);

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
export const historyLinesOf = ({ date, commit, setup, keys, records }: HistoryInput): string[] => {
  const defects = Object.values(keys).reduce((sum, key) => sum + key.defects.length, 0);
  const numbers = [...new Set(records.map(({ run }) => run))].sort((a, b) => a - b);
  return numbers.map((run) => {
    // A failed run's retry is its second record: the later one is the run.
    const ofRun = new Map(
      records.filter((record) => record.run === run).map((record) => [record.setup, record]),
    );
    const attempts = [...ofRun.values()].flatMap((record) => record.attempts);
    const found = Object.entries(keys).reduce(
      (sum, [name, key]) => sum + foundIn(ofRun.get(name)?.attempts ?? [], key).length,
      0,
    );
    const model = [...new Set(attempts.flatMap(({ models = [] }) => models))].join(', ');
    const wallMs = [...ofRun.values()].reduce((sum, record) => sum + record.wallMs, 0);
    return JSON.stringify({
      date,
      commit,
      model,
      setup,
      run,
      found,
      defects,
      tokens: tokensOf(attempts).total,
      wallMs,
    });
  });
};

/** The file a run's history lines are appended to: the repository's own, or a scratch one for a dry run. */
export const historyPathOf = (root: string, dryRun: boolean): string =>
  dryRun
    ? join(root, '.foedrum', 'tmp', 'tasting-compare', 'escaped-history.jsonl')
    : join(root, 'tasting-room', 'escaped', 'history.jsonl');

/** Appends `lines` to the run's history file; a dry run's lines never reach the repository's own. */
export const appendHistory = (root: string, dryRun: boolean, lines: readonly string[]): void =>
  appendFileSync(historyPathOf(root, dryRun), lines.map((line) => `${line}\n`).join(''));
