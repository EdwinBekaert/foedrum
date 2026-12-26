// The decisions of node scripts/tasting-compare.ts --escaped: a case of the escaped-defect set or a
// planted sample, the Tasters a run brews, how they are scored against the key, and the history line
// a run adds. Nothing here starts a process but through the git it is given. The set:
// docs/design/evaluation.md.

import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { foundIn, type Key, ofRun, readKey } from '../../src/checks/escaped-defects.ts';
import { errorCode } from '../../src/platform/errors.ts';
import type { Effort } from '../../src/schemas/models.ts';
import { z } from '../../src/schemas/zod.ts';
import { type RunRecord, tokensOf } from './core.ts';
import type { RunGit } from './harness.ts';
import type { TastingMode } from './options.ts';
import {
  escapedTextRecipe,
  hasTaster,
  headBetween,
  REAL_ORDERS,
  realRecipeOf,
  realRecipeText,
} from './real.ts';

export { foundIn };

/** `pint`'s tasting as it ships, which the set tastes with; its setup of the real mode stands for it. */
export const SHIPPED_SETUP = `${REAL_ORDERS[0].order}-nip` as const;

/**
 * The recipe a run of `mode` brews, by its name and text. `keys` are the keys of the cases it runs.
 */
export const escapedTastingOf = (
  mode: Extract<TastingMode, { kind: 'escaped' }>,
  keys: Readonly<Record<string, Key>>,
): { name: string; text: string } =>
  mode.text === undefined
    ? { name: realRecipeOf(SHIPPED_SETUP), text: realRecipeText(SHIPPED_SETUP) }
    : escapedTextRecipe(
        new Set(Object.values(keys).flatMap(({ defects }) => defects.map(({ lens }) => lens))),
      );

/**
 * A case a run brews, read from a tasting room: its order's file, its key, and either the commits of
 * an escaped case or the patches of a planted sample, the base first.
 */
type EscapedSource = { order: string; key: Key } & (EscapedCase | { patches: readonly string[] });

const noCase = (name: string, room: string): Error => new Error(`no case ${name} in ${room}`);

/** The case `name` of the tasting room at `room`. */
export const escapedCaseIn = (room: string, name: string): EscapedSource => {
  const read = (folder: string, file: string) => readFileSync(join(folder, file), 'utf8');
  // Absolute, since git applies a sample's patches from the run's scratch folder.
  const escaped = resolve(room, 'escaped', name);
  const sample = resolve(room, 'lenses', name);
  const files = namesIn(sample);
  if (namesIn(escaped).includes('key.json')) {
    // The records and keys of a run are by name, so two cases of one name would be one.
    if (files.includes('key.json')) {
      throw new Error(
        `${name} in ${room} is both an escaped case and a planted sample: rename the sample under lenses/`,
      );
    }
    return {
      order: join(escaped, 'order.md'),
      key: readKey(read(escaped, 'key.json')),
      ...readCase(read(escaped, 'case.json')),
    };
  }
  if (!files.includes('key.json')) throw noCase(name, room);
  return {
    order: join(sample, 'order.md'),
    key: readKey(read(sample, 'key.json')),
    // git format-patch numbers them with leading zeros, so their names sort as they apply.
    patches: files
      .filter((file) => file.endsWith('.patch'))
      .sort()
      .map((file) => join(sample, file)),
  };
};

/** The repository of a sample's commits in the scratch folder of its run. */
const sampleRootOf = (scratch: string): string => join(scratch, 'sample');

/** The base and head of a repository that took `count` patches, the first of which is the base. */
const sampleRangeIn = async (root: string, count: number, git: RunGit) => {
  const commit = async (name: string) => (await git(root, ['rev-parse', name])).trim();
  return { start: await commit(`HEAD~${count - 1}`), head: await commit('HEAD') };
};

/** Commits a sample's patches in a repository under `scratch`: where, its base and its head. */
export const sampleCommitsOf = async (
  patches: readonly string[],
  scratch: string,
  git: RunGit,
): Promise<{ root: string; start: string; head: string }> => {
  const root = sampleRootOf(scratch);
  await git(scratch, ['init', '-q', '--initial-branch=main', 'sample']);
  await git(root, ['am', '-q', ...patches]);
  return { root, ...(await sampleRangeIn(root, patches.length, git)) };
};

/** A run of the escaped mode as the script brews it, each case's name the setup of its records. */
interface EscapedRun {
  names: readonly string[];
  /** The key of each case, by its name. */
  keys: Readonly<Record<string, Key>>;
  /** The commits of the escaped cases, which the checkout must hold. */
  commits: readonly string[];
  /** The file of a case's order. */
  order: (name: string) => string;
  /** The recipe every case brews. */
  recipe: string;
  /** The scratch Brewery's files: the recipe and, for a text run, the lens files of its folder. */
  breweryFiles: () => Record<string, string>;
  /** Makes the bare remote `web.git` under `scratch` with the case's base on main, and its clone. */
  target: (name: string, scratch: string, git: RunGit) => Promise<void>;
  /** The case's head as brewed. */
  head: (name: string, scratch: string, git: RunGit) => ReturnType<typeof headBetween>;
  /** The folders of the run's records, at the commit of the lenses and the Taster's prompt. */
  folders: (commit: string) => string[];
  /** Why a run's record shows that the comparison cannot go on, or undefined. */
  stop: (record: Pick<RunRecord<string>, 'setup' | 'attempts'>) => string | undefined;
  /** What the history lines of the run are made of, but for its records. */
  historyInput: (
    date: string,
    commit: string,
  ) => Omit<HistoryInput, 'records'> & { effort: Effort | 'shipped' };
}

/** The escaped cases of the tasting room at `room`, one folder each. */
const caseNamesIn = (room: string): string[] =>
  readdirSync(join(room, 'escaped'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

/** Makes the bare remote `web.git` with `commit` of the repository at `from` alone on main. */
export const targetOf = async (
  from: string,
  commit: string,
  scratch: string,
  git: RunGit,
): Promise<void> => {
  // Only the base: later history stays out of the scratch remote, whatever a brewer may run.
  await git(scratch, ['init', '-q', '--bare', '--initial-branch=main', 'web.git']);
  await git(join(scratch, 'web.git'), [
    'fetch',
    '-q',
    '--no-tags',
    '--depth',
    '1',
    from,
    `${commit}:refs/heads/main`,
  ]);
  await git(scratch, ['clone', '-q', 'web.git', 'web']);
};

/**
 * The run of `mode` from the checkout at `checkout`, which holds the commits of the escaped cases.
 * Its cases are read from the mode's tasting room, or the checkout's own.
 */
export const escapedRunOf = (
  mode: Extract<TastingMode, { kind: 'escaped' }>,
  checkout: string,
): EscapedRun => {
  const room = mode.room ?? join(checkout, 'tasting-room');
  const names = mode.cases ?? caseNamesIn(room);
  const sources = new Map(names.map((name) => [name, escapedCaseIn(room, name)]));
  const sourceOf = (name: string): EscapedSource => {
    const source = sources.get(name);
    if (source === undefined) throw noCase(name, room);
    return source;
  };
  const keys = Object.fromEntries([...sources].map(([name, { key }]) => [name, key]));
  const lensFiles = mode.text === undefined ? {} : lensFilesIn(mode.text.texts);
  // A lens that neither a setup nor the text holds has no file a Taster could read, as at the base
  // of a change that adds a lens: a recipe that named it would not load.
  const tastable = Object.fromEntries(
    Object.entries(keys).map(([name, key]) => {
      const defects = key.defects.filter(
        ({ lens }) => hasTaster(lens) || `lenses/${lens}.md` in lensFiles,
      );
      return [name, { ...key, defects }];
    }),
  );
  const { name: recipe, text } = escapedTastingOf(mode, tastable);
  return {
    names,
    keys,
    commits: [...sources.values()].flatMap((source) =>
      'patches' in source ? [] : [source.start, source.head],
    ),
    order: (name) => sourceOf(name).order,
    recipe,
    breweryFiles: () => ({ [`recipes/${recipe}.jsonc`]: text, ...lensFiles }),
    target: async (name, scratch, git) => {
      const source = sourceOf(name);
      if ('patches' in source) {
        const { root, start } = await sampleCommitsOf(source.patches, scratch, git);
        await targetOf(root, start, scratch, git);
        return;
      }
      // A case may name a prefix of its commit, which a fetch does not take.
      const start = await git(checkout, ['rev-parse', '--verify', `${source.start}^{commit}`]);
      await targetOf(checkout, start.trim(), scratch, git);
    },
    head: async (name, scratch, git) => {
      const source = sourceOf(name);
      if (!('patches' in source)) return escapedHeadOf(checkout, source, git);
      const root = sampleRootOf(scratch);
      return escapedHeadOf(root, await sampleRangeIn(root, source.patches.length, git), git);
    },
    folders: () => {
      throw new Error('not implemented');
    },
    stop: () => {
      throw new Error('not implemented');
    },
    historyInput: () => {
      throw new Error('not implemented');
    },
  };
};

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

/** The table that compares the settings of the history's text: each model at each effort. */
export const historyTableOf = (_history: string): string => {
  throw new Error('not implemented');
};

/** The file a run's history lines are appended to: the repository's own, or a scratch one for a dry run. */
export const historyPathOf = (root: string, dryRun: boolean): string =>
  dryRun
    ? join(root, '.foedrum', 'tmp', 'tasting-compare', 'escaped-history.jsonl')
    : join(root, 'tasting-room', 'escaped', 'history.jsonl');

/** Appends `lines` to the run's history file; a dry run's lines never reach the repository's own. */
export const appendHistory = (root: string, dryRun: boolean, lines: readonly string[]): void =>
  appendFileSync(historyPathOf(root, dryRun), lines.map((line) => `${line}\n`).join(''));
