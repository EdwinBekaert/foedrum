// The time limit git is given to read one file at a commit: 10 seconds where the mutant's edit is
// read, git's own default where the red proof reads a test file. Fakes only; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import { createMappedProof } from '../../src/checks/mapped-proof.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import { readingOn } from '../../src/checks/setup.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git, GitOptions } from '../../src/workspace/git.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import {
  brettEvents,
  brettMap,
  CLONE,
  CODE,
  DIFF,
  gitOk,
  passingRun,
  T0,
} from '../helpers/brett-mutated.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { mutantRecord } from '../helpers/readings.ts';
import { oneModuleMap } from '../helpers/red-proof-runner.ts';
import {
  claim,
  claimGit,
  claimsOver,
  code,
  gaugerAnswering,
  killsSubtraction,
  TEST,
} from '../helpers/survivor-claims.ts';

const MAX_BYTES = 16 * 1024 * 1024;

/** What git was given for one read of a file at a commit, by the file's path. */
type Read = [file: string, options: Partial<GitOptions>];

const noted = (
  reads: Read[],
  args: readonly string[],
  options: GitOptions | undefined,
): boolean => {
  if (args[0] !== 'cat-file' || args[1] !== 'blob') return false;
  const { signal: _, ...given } = options ?? {};
  reads.push([(args[2] ?? '').replace(/^[^:]*:/, ''), given]);
  return true;
};

const tenSeconds = { maxOutputBytes: MAX_BYTES, timeoutMs: 10_000 };
const gitsDefault = { maxOutputBytes: MAX_BYTES };

describe('the time limit of a read of one file at a commit', () => {
  it("is 10 seconds where a survivor claim reads the mutant's file (regression test)", async () => {
    const reads: Read[] = [];
    const git: Git = (cwd, args, options) =>
      noted(reads, args, options) ? Promise.resolve(gitOk(code)) : claimGit(cwd, args, options);
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git,
      runs: killsSubtraction,
    });
    await end();
    assert.deepStrictEqual(reads, [['src/add.mjs', tenSeconds]]);
  });

  it("is 10 seconds where the mutant step reads a mutant's file (regression test)", async () => {
    const reads: Read[] = [];
    const mutant = {
      file: 'src/add.mjs',
      line: 1,
      description: 'add subtracts',
      original: CODE.trim(),
      replacement: 'export const add = (a, b) => a - b;',
      tests: [],
    };
    const state = fold(brettEvents);
    const wrapped = mutated({
      runner: {
        start: () => ({
          ended: Promise.resolve<AttemptEnd>({
            ending: {
              kind: 'succeeded',
              output: { status: 'done', summary: 'One', mutants: [mutant] },
            },
          }),
          stop: () => {},
        }),
        progress: () => undefined,
      },
      state: () => state,
      mutates: () => true,
      git: async (_cwd, args, options) => {
        if (noted(reads, args, options)) return gitOk(CODE);
        return args.includes('diff') ? gitOk(DIFF) : gitOk('blob\n');
      },
      clone: () => CLONE,
      testMap: async () => brettMap,
      tree: () => async (_commit, use) => use(join('/scratch', '1')),
      testRun: async () => passingRun,
      platform: 'linux',
      clock: () => new Date(T0),
    });
    await wrapped.start({
      ref: { batchId: '12-1', stepId: 'brett', attempt: 1 },
      limits: { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: false },
    }).ended;
    assert.deepStrictEqual(reads, [['src/add.mjs', tenSeconds]]);
  });

  it("is 10 seconds where the red proof reads a survivor's file, and git's default where it reads a test file (regression test)", async () => {
    const reads: Read[] = [];
    const end = await proveSurvivorRound(reads);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    const testFile = 'test/add.test.mjs';
    assert.deepStrictEqual(reads, [
      // The file at the round's start, for the test the report places at no line.
      [testFile, gitsDefault],
      ['src/add.mjs', tenSeconds],
      // The file before and after the round, for the line it removed.
      [testFile, gitsDefault],
      [testFile, gitsDefault],
    ]);
  });

  it("stops the step when git cannot read a failing test's file at the commit (regression test)", async () => {
    const reads: Read[] = [];
    const end = await proveSurvivorRound(reads, { unreadable: 'red test' });
    assert.deepStrictEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `test/add.test.mjs at ${'b'.repeat(40)} cannot be read: fatal: bad object`,
    });
    // The one read says whether the round added a line to the test: no survivor is run after it.
    assert.deepStrictEqual(reads, [['test/add.test.mjs', gitsDefault]]);
  });

  it('stops the step when git cannot read a test file as the round started (regression test)', async () => {
    const reads: Read[] = [];
    const end = await proveSurvivorRound(reads, { unreadable: 'round start' });
    assert.deepStrictEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      // The commit the sent-back round started at.
      summary: `test/add.test.mjs at ${'c'.repeat(40)} cannot be read: fatal: bad object`,
    });
    assert.deepStrictEqual(reads, [['test/add.test.mjs', gitsDefault]]);
  });
});

/**
 * The red proof of a round sent back for one survivor, which strengthens the first round's test.
 * `unreadable`: git cannot read the test file, when it is read for a failing test of the round
 * ('red test') or for a test the report places at no line ('round start').
 */
const proveSurvivorRound = async (
  reads: Read[],
  { unreadable }: { unreadable?: 'red test' | 'round start' } = {},
): Promise<AttemptEnd> => {
  const deadlineAt = '2026-10-18T12:30:00.000Z';
  const start = 'a'.repeat(40);
  const coded = 'c'.repeat(40);
  const redStart = 'b'.repeat(40);
  const testFile = 'test/add.test.mjs';
  const survivor = mutantRecord({
    original: 'export const add = (a, b) => a + b;',
    replacement: 'export const add = (a, b) => a - b;',
  });
  const patch = (from: string, ...hunk: string[]): string =>
    [
      `diff --git a/${testFile} b/${testFile}`,
      `--- ${from}`,
      `+++ b/${testFile}`,
      ...hunk,
      '',
    ].join('\n');
  const first = patch(
    '/dev/null',
    '@@ -0,0 +1,3 @@',
    "+test('adds two numbers', () => {",
    '+  assert.equal(add(1, 2), 3);',
    '+});',
  );
  const round = patch(
    `a/${testFile}`,
    '@@ -2 +2 @@',
    '-  assert.equal(add(1, 2), 3);',
    '+  assert.equal(add(-1, -2), -3);',
  );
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
      mutants: [survivor],
    }),
    ...attemptStartedAt('gauge', 2, coded, { route: { from: 'mutants', why: 'findings' } }),
    ...attemptStartedAt('red', 1, redStart).slice(0, 2),
  ];
  const { git: answering } = fakeGit((_cwd, args) => {
    if (args[0] === 'cat-file') {
      const unread = unreadable === 'red test' ? redStart : coded;
      if (unreadable !== undefined && args.at(-1) === `${unread}:${testFile}`) {
        return { code: 128, stdout: '', stderr: 'fatal: bad object' };
      }
      return ok(
        args.at(-1)?.endsWith(testFile)
          ? "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n"
          : `${survivor.original}\n`,
      );
    }
    if (args.includes('--diff-filter=D')) return ok('');
    if (args[0] === 'ls-tree') return ok(`src/add.mjs\0${testFile}\0`);
    return ok(args.join(' ').includes(coded) && args.join(' ').includes(tipOf(2)) ? round : first);
  });
  const { git: history } = gitOnHistory(lineOf(start, tipOf(1), coded, tipOf(2)), answering);
  const reported = (result: ReportedTest['result']): ReportedTest => ({
    name: 'adds two numbers',
    result,
    leaf: true,
    detail: '',
    // No line: the file at the round's start says whether the round added the test.
    location: { file: testFile },
  });
  const ran = (result: ReportedTest['result']): TestRunEnd => ({
    kind: 'ran',
    reading: {
      result: 'exited',
      check: 'test',
      command: 'npm test',
      durationMs: 0,
      exitCode: result === 'failed' ? 1 : 0,
      tail: '',
    },
    reports: [{ tests: [reported(result)], other: '' }],
  });
  const edited = new Set<string>();
  let trees = 0;
  const { proveRed } = createMappedProof({
    git: (cwd, args, options) => {
      noted(reads, args, options);
      return history(cwd, args, options);
    },
    clone: () => join('/work', 'acme.api', 'clone.git'),
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
    }),
    platform: 'linux',
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    reports: { clear: () => {}, read: () => ({ kind: 'missing' }) },
    testReportsOf: () => {
      const failing = {
        ...reported('failed'),
        assertion: true as const,
        // Declared on a line the round left, so the file is read for where its own lines end.
        location: { file: testFile, line: 1 },
      };
      const tests = [unreadable === 'red test' ? failing : reported('passed')];
      return { reports: [{ tests, other: '' }] };
    },
    readingIn: (check, result) => readingOn(check, result, false),
    runCheck: async () => ({ exitCode: 0, stdout: '', stderr: '', output: '', durationMs: 0 }),
    prepare: () => undefined,
    testMap: {
      at: async () => oneModuleMap,
      reports: () => ({ paths: [] }),
      realPath: (path) => path,
      isFolder: () => false,
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    scratch: {
      tree:
        () =>
        async (_commit, use, options = {}) => {
          trees += 1;
          const path = `/scratch/${trees}`;
          if (options.edit !== undefined) {
            options.edit.rewrite(`${survivor.original}\n`);
            edited.add(path);
          }
          return use(path);
        },
      testRun: async ({ path }) => ran(edited.has(path) ? 'failed' : 'passed'),
    },
  });
  const batch = fold(events).batches.get('12-1');
  assert.ok(batch);
  return proveRed(
    batch,
    { batchId: '12-1', stepId: 'red', attempt: 1 },
    {
      repo: 'acme/api',
      path: join('/work', 'acme.api', 'attempts', '12-1', 'red', '1'),
      branch: 'foedrum/12-1/red/1',
      commit: redStart,
    },
    deadlineAt,
    'gauge',
    new AbortController().signal,
    async () => start,
  );
};
