// The red proof of a round a mutant step sent the Gauger back for, on code: the batch's events up to
// that proof, the first round's change, and createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import { createMappedProof } from '../../src/checks/mapped-proof.ts';
import { readingOn } from '../../src/checks/setup.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { failed, fakeGit, ok } from './attempt-worktrees.ts';
import { gitOnHistory, lineOf } from './commit-history.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';
import { attemptStartedAt, tipOf } from './gauge-attempts.ts';
import { mutantRecord } from './readings.ts';
import { oneModuleMap } from './red-proof-runner.ts';

const deadlineAt = '2026-10-18T12:30:00.000Z';
/** The batch's base, where the first round started. */
const start = 'a'.repeat(40);
/** Where the code step ended and the round for the survivors started. */
const coded = 'c'.repeat(40);
const redStart = 'b'.repeat(40);
/** The round's commit before a merge of the base midway, the merge, and the base it merged. */
const beforeMerge = 'e'.repeat(40);
const mergeCommit = 'f'.repeat(40);
const mergedTip = '9'.repeat(40);

/** A file's text by when it is read; none where the commit does not hold it. */
interface FileTexts {
  /** As the round's start holds it. */
  before?: string;
  /** As the merge of the base midway holds it. */
  merged?: string;
  /** As the merged base holds it, so only for a file the base has. */
  base?: string;
  /** As every later commit holds it. */
  after: string;
}

const heldAt = (file: FileTexts, commit: string): string | undefined => {
  if (commit === coded) return file.before;
  // A file the merge brought is not there before it.
  if (commit === beforeMerge) return file.base === undefined ? file.merged : file.before;
  if (commit === mergeCommit) return file.merged;
  return commit === mergedTip ? file.base : file.after;
};

export const testFile = 'test/add.test.mjs';

/** The worktree the red proof runs in, where a report's absolute paths start. */
export const worktreePath = join('/work', 'acme.api', 'attempts', '12-1', 'red', '1');

export const addSurvivor = mutantRecord({
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
});

/** A diff of `path` from `from`, `a/<path>` or `/dev/null` for a new file, with `hunk`. */
export const patch = (path: string, from: string, ...hunk: string[]): string =>
  [`diff --git a/${path} b/${path}`, `--- ${from}`, `+++ b/${path}`, ...hunk, ''].join('\n');

/** The first round's change: the test file with its one test. */
const firstRound = patch(
  testFile,
  '/dev/null',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
);

/** A round that makes the first round's test stronger. */
export const strengthened = patch(
  testFile,
  `a/${testFile}`,
  '@@ -2 +2 @@',
  '-  assert.equal(add(1, 2), 3);',
  '+  assert.equal(add(-1, -2), -3);',
);

export const passing = (name: string, file = testFile): ReportedTest => ({
  name,
  result: 'passed',
  leaf: true,
  detail: '',
  location: { file, line: 1 },
});

/** A run of the test check that reports `tests`, in `module`'s report when it is named. */
export const ran = (tests: ReportedTest[], module?: string): TestRunEnd => ({
  kind: 'ran',
  reading: {
    result: 'exited',
    check: 'test',
    command: 'npm test',
    durationMs: 0,
    exitCode: tests.some(({ result }) => result === 'failed') ? 1 : 0,
    tail: '',
  },
  reports: [{ tests, other: '', ...(module === undefined ? {} : { module }) }],
});

export interface SurvivorRound {
  /** The step whose findings sent the round back; the Cellarman's `implement` owes no kill. */
  from?: 'mutants' | 'implement';
  /** The change of the round for the survivors. */
  round: string;
  /** The first round's own change. */
  first?: string;
  /** The test file as git reads it where the round started. */
  startText?: string;
  /** The files git lists. */
  listed?: string[];
  /** The files git lists at the batch's base, else every one of `listed`. */
  atBase?: string[];
  /** The repository's `testFiles` line, else the run is the whole test check. */
  testFiles?: string;
  /** The text each survivor's edit rewrites, read for every other file git is asked for. */
  source?: string;
  /** What the run on the round's own code reports. */
  onCode?: ReportedTest[];
  survivors?: MutantRecord[];
  /** How the run of a scratch tree at `path`, holding a survivor's edit as `content`, ends. */
  mutated?: (tree: { path: string; content: string }) => TestRunEnd;
  /** What git cannot read once the survivors ran: the round's change, or its test file. */
  unreadable?: 'change' | 'file';
  /** A listed file git cannot read as the round's start holds it. */
  unreadableAtStart?: string;
  /**
   * The text of files by path: `before` as the round's start holds it (none when the round adds the
   * file), `after` as every later commit does, and with `merge` also `merged` and `base`.
   */
  files?: Record<string, FileTexts>;
  /**
   * A merge of the base the round made midway, which the ledger records: `before` is the round's
   * change up to it, `brought` the merge's own, and `round` its change from the merge on.
   */
  merge?: { before: string; brought: string };
  /** The test map, else one module `api` whose tests are under `test/`. */
  map?: MapRead;
  /** The module whose report holds `onCode`; each other module's holds one passing test. */
  module?: string;
  /** The real path of a folder, else one where a link leads to the scratch trees alone. */
  realPath?: (path: string) => string;
}

/** The red proof of that round, after the mutant step found `survivors`. */
export const proveSurvivorRound = async ({
  from = 'mutants',
  round,
  first = firstRound,
  startText = "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n",
  listed = ['src/add.mjs', testFile],
  testFiles,
  atBase,
  source = `${addSurvivor.original}\n`,
  onCode = [passing('adds two numbers')],
  survivors = [addSurvivor],
  mutated = () => assert.fail('no survivor is run'),
  unreadable,
  unreadableAtStart,
  files = {},
  merge,
  map = oneModuleMap,
  module: reported,
  // A link leads to the scratch trees, as to macOS's /tmp.
  realPath = (path) => path.replace('/scratch', '/private/scratch'),
}: SurvivorRound) => {
  const [scheduled, started] = attemptStartedAt('mutants', 1, coded);
  assert.ok(scheduled && started);
  const events = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' }),
    ...attemptStartedAt('gauge', 1, start),
    scheduled,
    started,
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'mutants',
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant lived' },
      mutants: survivors,
    }),
    ...attemptStartedAt('gauge', 2, coded, { route: { from, why: 'findings' } }),
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
    ...(merge === undefined
      ? []
      : [
          eventBuilders['effect.applied']({
            key: effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'gauge', attempt: 2 })),
            result: { base: mergedTip, merged: mergeCommit },
          }),
        ]),
  ];
  const state = fold(events);

  let roundReads = 0;
  const { git: reading } = fakeGit((_cwd, args) => {
    if (args[0] === 'cat-file' && args.at(-1) === `${coded}:${unreadableAtStart}`) {
      return failed('fatal: bad object');
    }
    if (args[0] === 'cat-file') {
      const spec = args.at(-1) ?? '';
      const at = spec.indexOf(':');
      const file = files[spec.slice(at + 1)];
      if (file !== undefined) {
        const text = heldAt(file, spec.slice(0, at));
        return text === undefined ? failed('fatal: path does not exist') : ok(text);
      }
    }
    // The test file as the first round left it, where the lines the round removed are looked for.
    if (args[0] === 'cat-file' && args.includes(`${coded}:${testFile}`)) {
      return unreadable === 'file' ? failed('fatal: bad object') : ok(startText);
    }
    // As the run read it, a test file `files` says nothing of still declares what it declared.
    if (args[0] === 'cat-file' && args.includes(`${redStart}:${testFile}`)) return ok(startText);
    if (args[0] === 'cat-file') return ok(source);
    if (args.includes('--diff-filter=D')) return ok('');
    if (args[0] === 'ls-tree') {
      if (atBase !== undefined && args.includes(start)) {
        return ok(atBase.map((path) => `${path}\0`).join(''));
      }
      // A file the round adds is not there as it starts, nor one a merge brings before it.
      const commit = [coded, beforeMerge, mergeCommit, mergedTip].find((each) =>
        args.includes(each),
      );
      const there = listed.filter((path) => {
        const file = files[path];
        return commit === undefined || file === undefined || heldAt(file, commit) !== undefined;
      });
      return ok(there.map((path) => `${path}\0`).join(''));
    }
    // The first-parent line of the gauge rounds: the second merged the base midway.
    if (args[0] === 'rev-list') {
      return ok(
        args.includes(`${coded}..${tipOf(2)}`)
          ? `${tipOf(2)} ${mergeCommit}\n${mergeCommit} ${beforeMerge} ${mergedTip}\n${beforeMerge} ${coded}\n`
          : `${tipOf(1)} ${start}\n`,
      );
    }
    const range = args
      .flatMap((arg) => arg.split(/\.{2,3}/))
      .filter((arg) => /^[0-9a-f]{40}$/.test(arg))
      .join('..');
    if (merge !== undefined) {
      const changes: Readonly<Record<string, string>> = {
        [`${coded}..${beforeMerge}`]: merge.before,
        [`${beforeMerge}..${mergeCommit}`]: merge.brought,
        [`${coded}..${mergeCommit}`]: merge.before + merge.brought,
        [`${mergeCommit}..${tipOf(2)}`]: round,
      };
      const change = changes[range];
      if (change !== undefined) return ok(change);
    }
    if (range !== `${coded}..${tipOf(2)}`) return ok(first);
    // The third read of the round's change is the one that looks for its removed lines.
    roundReads += 1;
    if (unreadable === 'change' && roundReads === 3) return failed('fatal: bad object');
    return ok(round);
  });
  const history = lineOf(start, tipOf(1), coded, beforeMerge, mergeCommit, tipOf(2));
  const { git } = gitOnHistory(history, reading);

  /** The text of each scratch tree that holds a survivor's edit, by its path. */
  const edited = new Map<string, string>();
  let trees = 0;
  const { proveRed } = createMappedProof({
    state: () => state,
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      ...(testFiles === undefined ? {} : { testFiles }),
    }),
    platform: 'linux',
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
    testReportsOf: ({ name }) => ({
      reports: [
        reported === undefined
          ? { tests: onCode, other: '' }
          : {
              tests: name === reported ? onCode : [passing('serves')],
              other: '',
              module: name,
            },
      ],
    }),
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async () => ({
      exitCode: onCode.some(({ result }) => result === 'failed') ? 1 : 0,
      stdout: '',
      stderr: '',
      output: '',
      durationMs: 0,
    }),
    prepare: () => undefined,
    testMap: {
      at: async () => map,
      reports: () => ({ paths: [] }),
      realPath,
      isFolder: () => false,
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    scratch: {
      tree:
        () =>
        async (_commit, use, options = {}) => {
          trees += 1;
          const path = `/scratch/${trees}`;
          if (options.edit !== undefined) edited.set(path, options.edit.rewrite(source));
          return use(path);
        },
      testRun: async ({ path }) => {
        const content = edited.get(path);
        return content === undefined ? ran(onCode) : mutated({ path, content });
      },
    },
  });
  const batch = state.batches.get('12-1');
  assert.ok(batch);
  return proveRed(
    batch,
    { batchId: '12-1', stepId: 'red', attempt: 1 },
    {
      repo: 'acme/api',
      path: worktreePath,
      branch: 'foedrum/12-1/red/1',
      commit: redStart,
    },
    deadlineAt,
    'gauge',
    new AbortController().signal,
    async () => start,
  );
};
