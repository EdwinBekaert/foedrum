// The decisions of node scripts/tasting-compare.ts --escaped: a case of the escaped-defect set,
// how a run's Tasters are scored against its key, and the history line a run adds. Nothing here
// starts a process. The set: docs/design/evaluation.md.

import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { foundIn, type Key, ofRun } from '../../src/checks/escaped-defects.ts';
import { errorCode } from '../../src/platform/errors.ts';
import { z } from '../../src/schemas/zod.ts';
import { type RunRecord, tokensOf } from './core.ts';
import type { RunGit } from './harness.ts';
import { headBetween } from './real.ts';

export { foundIn };

const CaseFile = z.strictObject({ start: z.string().min(1), head: z.string().min(1) });

/** A case's `case.json`: the commit its change started from, and the head brewed before the fix. */
export type EscapedCase = z.infer<typeof CaseFile>;

/** The case of `case.json`'s text; throws when it is not one. */
export const readCase = (text: string): EscapedCase => CaseFile.parse(JSON.parse(text));

/** The case's head as brewed, read from the checkout at `root`: its change is the one from `start`. */
export const escapedHeadOf = (root: string, { start, head }: EscapedCase, git: RunGit) =>
  headBetween(root, { base: start, head }, git);

/** The names in `folder`; none when it is not there, and any other failure is thrown. */
const namesIn = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
};

/**
 * The lens files of `folder` (`diff/<name>.md` and `plan/<name>.md`) as a scratch Brewery holds them,
 * by path: `lenses/diff/<name>.md`, which replace the lens Foedrum ships under that name.
 */
export const lensFilesIn = (folder: string): Record<string, string> =>
  Object.fromEntries(
    ['diff', 'plan'].flatMap((kind) =>
      namesIn(join(folder, kind))
        .filter((name) => name.endsWith('.md'))
        .map((name) => [`lenses/${kind}/${name}`, readFileSync(join(folder, kind, name), 'utf8')]),
    ),
  );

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
    const inRun = ofRun(records, run);
    const attempts = [...inRun.values()].flatMap((record) => record.attempts);
    const found = Object.entries(keys).reduce(
      (sum, [name, key]) => sum + foundIn(inRun.get(name)?.attempts ?? [], key).length,
      0,
    );
    const model = [...new Set(attempts.flatMap(({ models = [] }) => models))].join(', ');
    const wallMs = [...inRun.values()].reduce((sum, record) => sum + record.wallMs, 0);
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
