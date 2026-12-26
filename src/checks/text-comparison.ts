// The tasting comparison of a measuring step on the real machine: the escaped cases and planted
// samples of the batch's worktree are brewed by `scripts/tasting-compare.ts --escaped` of the
// checkout Foedrum's own code runs from, once with the lens files of the batch's start (old) and once
// with those of its worktree (new), and its records are read back. A thin shell over that process:
// the decisions are in text-measure.ts. Nothing here starts a process but through the `exec` and
// `git` it is given.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { errorCode } from '../platform/errors.ts';
import type { ExecProcess } from '../platform/processes.ts';
import { Usage } from '../schemas/events.ts';
import { TastingFinding } from '../schemas/out-doc.ts';
import { z } from '../schemas/zod.ts';
import { type Git, gitFailure } from '../workspace/git.ts';
import type { TreeIn } from './check-runner.ts';
import { type Key, readKey } from './escaped-defects.ts';
import {
  isText,
  type MeasuredText,
  runTextMeasure,
  type TextComparison,
  type TextMeasureEnd,
  type TextRun,
  type TextVersion,
} from './text-measure.ts';

/** The files the shell reads and writes; the file system's by default. */
export interface TextFiles {
  /** The names of the folders in `folder`; none when it is not there. */
  folders: (folder: string) => string[];
  read: (path: string) => string;
  write: (path: string, text: string) => void;
  /** Removes a file or a folder with all it holds; nothing when it is not there. */
  remove: (path: string) => void;
}

export const nodeFiles: TextFiles = {
  remove: (path) => rmSync(path, { recursive: true, force: true }),
  folders: (folder) => {
    try {
      return readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
  },
  read: (path) => readFileSync(path, 'utf8'),
  write: (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  },
};

interface TextComparisonOptions {
  /** Starts the comparison's script, on the machine's claude login: no sandbox. */
  exec: ExecProcess;
  /** git in the batch's worktree, through its record under the clone (`inWorktree`). */
  git: Git;
  /** The checkout Foedrum's code runs from: the script, and the commits of the escaped cases. */
  checkout: string;
  /** The batch's worktree: the new text, and the tasting room the cases are read from. */
  worktree: string;
  /** The commit the batch started from: the old text. */
  base: string | undefined;
  /** The batch the measuring is of: its records are named from it. */
  batch: string;
  files: TextFiles;
  signal: AbortSignal;
}

/**
 * The name of the folder that holds the records of one version's text: the same for the same batch,
 * version and commit of the text (the batch's start for the old, the worktree's HEAD for the new),
 * so a retry finds the runs already recorded; one plain name.
 */
export const recordsFolderOf = (batch: string, version: TextVersion, commit: string): string =>
  `${version}-${createHash('sha256')
    .update(JSON.stringify([batch, version, commit]))
    .digest('hex')
    .slice(0, 32)}`;

const COMMIT = /^[0-9a-f]{40}$/;
/** The lens files of a repository, which a scratch Brewery can hold: a plain name in one folder. */
const LENS_FILE = /^defaults\/lenses\/((?:diff|plan)\/[A-Za-z0-9._-]+\.md)$/;
/** The most of the script's output that a failure names. */
const MOST_OUTPUT = 500;

/** The batch's start, or why the batch has none the old text can be read at. */
const startOf = (base: string | undefined): string => {
  if (base === undefined || !COMMIT.test(base)) {
    throw new Error('the batch has no start commit to read the old text at');
  }
  return base;
};

/** The commit the worktree's text is at. */
const headOf = async (git: Git, worktree: string, signal: AbortSignal): Promise<string> => {
  const head = await git(worktree, ['rev-parse', 'HEAD'], { signal });
  if (head.code !== 0) throw new Error(`git rev-parse failed: ${gitFailure(head)}`);
  return head.stdout.trim();
};

const RunLine = z.looseObject({
  setup: z.string(),
  run: z.int().positive(),
  attempts: z.array(
    z.looseObject({
      lenses: z.array(z.string()),
      unreviewed: z.literal(true).optional(),
      findings: z.array(
        z.looseObject({
          file: z.string().optional(),
          line: z.int().optional(),
          severity: TastingFinding.shape.severity,
        }),
      ),
      usage: Usage.optional(),
    }),
  ),
});

/** The runs of a results.jsonl's text, one per line, in the order the comparison recorded them. */
const runsIn = (text: string): TextRun[] =>
  text
    .split(/\r?\n/)
    .filter((line) => line !== '')
    .map((line) => {
      const { setup, run, attempts } = RunLine.parse(JSON.parse(line));
      return {
        setup,
        run,
        // A Taster that ended with no review read no lens's text: its tokens still count.
        attempts: attempts.map(({ lenses, unreviewed, findings, usage }) => ({
          lenses: unreviewed ? [] : lenses,
          findings,
          usage,
        })),
      };
    });

/** The files of the lenses of `base`, written into `folder` as the script reads them. */
const writeOldTexts = async (
  { git, worktree, files, signal }: TextComparisonOptions,
  base: string,
  folder: string,
): Promise<void> => {
  const listed = await git(
    worktree,
    ['ls-tree', '-r', '--name-only', '-z', base, '--', 'defaults/lenses'],
    { signal },
  );
  if (listed.code !== 0) throw new Error(`git ls-tree failed: ${gitFailure(listed)}`);
  for (const path of listed.stdout.split('\0')) {
    const lens = LENS_FILE.exec(path)?.[1];
    if (lens === undefined) continue;
    const shown = await git(worktree, ['show', `${base}:${path}`], { signal });
    if (shown.code !== 0) throw new Error(`git show of ${path} failed: ${gitFailure(shown)}`);
    files.write(join(folder, lens), shown.stdout);
  }
};

/**
 * The comparison of the escaped cases: the script runs `runs` runs of each case with the lenses of
 * one version, and its records are the answer. A script that ends with a failure, or leaves no
 * records, throws; the findings reach the scoring without the version they come from.
 */
export const textComparisonOf =
  (options: TextComparisonOptions): TextComparison =>
  async ({ version, cases, runs }) => {
    const { exec, git, checkout, worktree, files, signal } = options;
    const commit = version === 'old' ? startOf(options.base) : await headOf(git, worktree, signal);
    const name = recordsFolderOf(options.batch, version, commit);
    const oldTexts = join(checkout, '.foedrum', 'tmp', 'text-measure', name);
    const records = join(checkout, '.foedrum', 'tmp', 'tasting-compare', 'escaped-text', name);
    try {
      if (version === 'old') await writeOldTexts(options, commit, oldTexts);
      const args = [
        join(checkout, 'scripts', 'tasting-compare.ts'),
        '--escaped',
        '--cases',
        cases.join(','),
        '--runs',
        String(runs),
        '--texts',
        version === 'old' ? oldTexts : join(worktree, 'defaults', 'lenses'),
        '--folder',
        name,
        '--room',
        join(worktree, 'tasting-room'),
      ];
      const ended = await exec(process.execPath, args, { cwd: checkout, signal, jobObject: true });
      if (ended.exitCode !== 0) {
        throw new Error(
          `the tasting comparison of the ${version} text ended with ${ended.exitCode ?? 'no exit code'}: ${ended.output.trim().slice(-MOST_OUTPUT)}`,
        );
      }
      // The folder may hold the runs of cases an earlier call asked for.
      return runsIn(files.read(join(records, 'results.jsonl'))).filter(({ setup }) =>
        cases.includes(setup),
      );
    } finally {
      // The scratch Breweries and the old text are the script's own, read once: results.jsonl stays
      // for a retry (CLAUDE.md, Temporary files).
      for (const scratch of files.folders(records)) files.remove(join(records, scratch));
      if (version === 'old') files.remove(oldTexts);
    }
  };

/** The files the batch changed since `base`, as git writes them; renames count both paths. */
const changedSince = async (
  { git, worktree, signal }: Pick<TextComparisonOptions, 'git' | 'worktree' | 'signal'>,
  base: string,
): Promise<string[]> => {
  const diff = await git(worktree, ['diff', '--name-only', '-z', '--no-renames', base, 'HEAD'], {
    signal,
  });
  if (diff.code !== 0) throw new Error(`git diff failed: ${gitFailure(diff)}`);
  return diff.stdout.split('\0').filter((path) => path !== '');
};

/** The key of every escaped case of the worktree, by the case's name. */
const keysOf = ({ folders, read }: TextFiles, worktree: string): Record<string, Key> => {
  const set = join(worktree, 'tasting-room', 'escaped');
  return Object.fromEntries(
    folders(set)
      .sort()
      .map((name) => [name, readKey(read(join(set, name, 'key.json')))]),
  );
};

/** The text of `path`; undefined when it is not there, and any other failure is thrown. */
const textIfThere = (read: TextFiles['read'], path: string): string | undefined => {
  try {
    return read(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
};

/** The folder of the planted sample a changed file is in. */
const IN_SAMPLE = /^tasting-room\/lenses\/([^/]+)\//;
/** A planted sample a text names by its path; a full stop that ends the sentence is no part of it. */
const NAMES_SAMPLE = /tasting-room\/lenses\/([\w-]+(?:\.[\w-]+)*)/g;

/**
 * The key of each planted sample of the worktree that the change edits, or that a changed text names,
 * by the sample's name; a sample with no key is run by hand only.
 */
const samplesOf = (
  { folders, read }: TextFiles,
  worktree: string,
  changed: readonly string[],
): Record<string, Key> => {
  const set = join(worktree, 'tasting-room', 'lenses');
  const wanted = new Set(
    changed.flatMap((file) => {
      const edited = IN_SAMPLE.exec(file)?.[1];
      if (edited !== undefined) return [edited];
      if (!isText(file)) return [];
      const text = textIfThere(read, join(worktree, file)) ?? '';
      return [...text.matchAll(NAMES_SAMPLE)].map(([, name]) => name);
    }),
  );
  return Object.fromEntries(
    folders(set)
      .filter((name) => wanted.has(name))
      .sort()
      .flatMap((name) => {
        const key = textIfThere(read, join(set, name, 'key.json'));
        return key === undefined ? [] : [[name, readKey(key)]];
      }),
  );
};

/** How many runs of each case a version gets. */
const TEXT_RUNS = 3;

type TextMeasureWiring = Pick<TextComparisonOptions, 'exec' | 'checkout' | 'files'> & {
  /** git in the attempt worktrees of a repository, through their records under its clone. */
  gitOf: (repo: string) => Git;
};

/**
 * One attempt of a measuring step in `worktree`, for the check runner: the changed files from git,
 * the cases and samples of the worktree, and the comparison over the script.
 */
export const textMeasureOf =
  ({ exec, gitOf, checkout, files }: TextMeasureWiring) =>
  (
    worktree: TreeIn,
    before: MeasuredText | undefined,
    signal: AbortSignal,
    base: string | undefined,
    batch: string,
    recipe?: string,
  ): Promise<TextMeasureEnd> => {
    const git = gitOf(worktree.repo);
    const own = { exec, git, checkout, batch, files, worktree: worktree.path, base, signal };
    return runTextMeasure(
      {
        changed: () => changedSince(own, startOf(base)),
        keys: async () => keysOf(files, worktree.path),
        samples: async (changed) => samplesOf(files, worktree.path, changed),
        compare: textComparisonOf(own),
        runs: TEXT_RUNS,
      },
      { recipe, ...(before === undefined ? {} : { before }) },
    );
  };
