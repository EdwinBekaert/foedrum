// What the red proof of a Gauger round a mutant step sent back does around the scratch
// trees it runs the survivors in: it needs the runner's `tree`, and runs the tests the step changed
// when the repository names a `testFiles` line. Through the check runner, on an injected process
// runner, git and scratch tree.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { gitOnHistory, lineOf } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';

const baseCommit = 'a'.repeat(40);
const roundStart = tipOf(1);
const roundTip = tipOf(2);
const deadlineAt = '2026-10-18T12:30:00.000Z';
const redTree = '/work/acme.api/attempts/12-1/red/1';
const code = 'export const add = (a, b) => a + b;\n';

const survivor: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  original: 'export const add = (a, b) => a + b;',
  replacement: 'export const add = (a, b) => a - b;',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

const brett = { batchId: '12-1', stepId: 'mutants', attempt: 1 };
const eventsOf = (survivors: MutantRecord[]): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', reason: 'l' }),
  ...attemptStartedAt('gauge', 1, baseCommit, {
    output: { tests: ['adds two numbers'], regressionTests: [] },
  }),
  eventBuilders['step.scheduled']({ ...brett, deadlineAt }),
  eventBuilders['step.started']({
    ...brett,
    worktree: {
      repo: 'acme/api',
      path: '/work/acme.api/attempts/12-1/mutants/1',
      branch: 'foedrum/12-1/mutants/1',
      commit: roundStart,
    },
  }),
  eventBuilders['step.finished']({
    ...brett,
    outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant survived' },
    mutants: survivors,
  }),
  ...attemptStartedAt('gauge', 2, roundStart, { route: { from: 'mutants', why: 'findings' } }),
  ...attemptStartedAt('red', 1, roundTip).slice(0, 2),
];

const roundDiff = [
  'diff --git a/test/old.test.mjs b/test/old.test.mjs',
  '--- a/test/old.test.mjs',
  '+++ b/test/old.test.mjs',
  '@@ -3,0 +4,3 @@',
  "+test('adds negatives', () => {",
  '+  assert.ok(true);',
  '+});',
  '',
].join('\n');

const olderAtStart = "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n";

const moduleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
      },
    ],
  },
};

/** A run of both tests, the new one failing when the tree holds the survivor's edit. */
const tapOf = (mutated: boolean): string =>
  [
    'TAP version 13',
    'ok 1 - adds two numbers',
    ...(mutated
      ? [
          'not ok 2 - adds negatives',
          '  ---',
          "  location: 'test/old.test.mjs:4:1'",
          "  code: 'ERR_ASSERTION'",
          '  ...',
        ]
      : ['ok 2 - adds negatives']),
    '1..2',
    '',
  ].join('\n');

const answer = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** How the runner answers for a test check that did not exit, by its own limit or otherwise. */
type NotExited = { exitCode: null; killed?: 'too-much-output'; signal?: string };

const proven = async ({
  withTree,
  testFiles,
  ran = [],
  survivors = [survivor],
  hangs = false,
  endsAs = undefined,
  endsOn = '',
  reportsToo = false,
  now = '2026-10-18T12:00:00.000Z',
  ownRunMs = 0,
  makingMs = 0,
  redRunMs = 0,
  timeouts = [],
  blobUnreadable = false,
  failsOnCode = false,
}: {
  /** Whether the round's new test fails on its code by its own assertion, in every tree. */
  failsOnCode?: boolean;
  /** Whether git cannot read the survivor's file at the round's tip. */
  blobUnreadable?: boolean;
  /** Whether the runner is given a scratch tree. */
  withTree: boolean;
  testFiles?: string;
  /** What each run executed: the folder, the line and whether the tree held a survivor's edit. */
  ran?: Ran[];
  survivors?: MutantRecord[];
  /** Whether a run in a tree holding a survivor's edit is killed by its time limit. */
  hangs?: boolean;
  /** How a run in a tree holding a survivor's edit ends when its test check does not exit. */
  endsAs?: NotExited | undefined;
  /** The text a survivor's edited line holds for `endsAs` to apply to its runs; any when empty. */
  endsOn?: string;
  /** Whether such a run leaves a test report behind, as one that was ended late may. */
  reportsToo?: boolean;
  /** What the clock says. */
  now?: string;
  /** How long a run in a scratch tree without an edit takes by the clock. */
  ownRunMs?: number;
  /** How long making a scratch tree without an edit takes by the clock. */
  makingMs?: number;
  /** How long a run in the red worktree takes by the clock. */
  redRunMs?: number;
  /** The time limit each run in a scratch tree was given. */
  timeouts?: number[];
}) => {
  let elapsedMs = 0;
  const reading: Git = (_cwd, args) => {
    if (args[0] === 'cat-file') {
      return Promise.resolve(
        blobUnreadable && args.some((arg) => arg.endsWith(':src/add.mjs'))
          ? { code: 128, stdout: '', stderr: 'fatal: bad object' }
          : answer(code),
      );
    }
    const startRead = args.find((arg) => arg.startsWith(`${roundStart}:`));
    if (startRead !== undefined) return Promise.resolve(answer(olderAtStart));
    if (args.includes('--diff-filter=D')) return Promise.resolve(answer(''));
    if (args[0] === 'ls-tree') return Promise.resolve(answer('README.md\0test/old.test.mjs\0'));
    return Promise.resolve(answer(roundDiff));
  };
  const { git } = gitOnHistory(lineOf(baseCommit, tipOf(1), roundTip), reading);
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? ['test'] : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const mutatedTrees = new Set<string>();
  /** The text of the mutated file in each tree holding a survivor's edit, by the tree's folder. */
  const editedTexts = new Map<string, string>();
  let trees = 0;
  const scratch: CommitTree = async (_commit, use, options = {}) => {
    trees += 1;
    const path = `/scratch/${trees}`;
    if (options.edit !== undefined) {
      mutatedTrees.add(path);
      editedTexts.set(path, options.edit.rewrite(code));
    } else elapsedMs += makingMs;
    return use(path);
  };
  /** Whether the test check in `folder` is one that `endsAs` ends without exiting. */
  const endsWithout = (folder: string): NotExited | undefined => {
    const own = [...editedTexts].find(([path]) => folder.startsWith(path));
    return own?.[1].includes(endsOn) === true ? endsAs : undefined;
  };
  const tapIn = (folder: string): string =>
    tapOf(
      failsOnCode ||
        (!folder.startsWith(redTree) && [...mutatedTrees].some((own) => folder.startsWith(own))),
    );
  const runner = createCheckRunner({
    state: () => fold(eventsOf(survivors)),
    checks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: null,
      format: null,
      test: 'npm test',
      ...(testFiles === undefined ? {} : { testFiles }),
    }),
    testReport: () => ({ format: 'tap' }),
    exec: (line, _args, { cwd, timeoutMs }) => {
      const mutated = [...mutatedTrees].some((own) => cwd.startsWith(own));
      ran.push({ cwd, line, edited: mutated });
      if (mutated) timeouts.push(timeoutMs ?? 0);
      if (cwd.startsWith('/scratch/') && !mutated) elapsedMs += ownRunMs;
      if (cwd.startsWith(redTree)) elapsedMs += redRunMs;
      if (hangs && mutated) {
        return Promise.resolve({
          exitCode: null,
          killed: 'timed-out',
          stdout: '',
          stderr: '',
          output: '',
        });
      }
      const ended = endsWithout(cwd);
      if (ended !== undefined) {
        return Promise.resolve({ ...ended, stdout: '', stderr: '', output: '' });
      }
      return Promise.resolve({
        exitCode: tapIn(cwd).includes('not ok') ? 1 : 0,
        stdout: '',
        stderr: '',
        output: '',
      });
    },
    git,
    clone: () => '/work/acme.api/clone.git',
    reports: {
      clear: () => {},
      read: (file): OutDocRead => {
        const folder = file.slice(0, -'/test.tap'.length);
        // A run that did not exit usually wrote no report.
        if (!file.endsWith('/test.tap') || (endsWithout(folder) !== undefined && !reportsToo)) {
          return { kind: 'missing' };
        }
        return { kind: 'text', text: tapIn(folder) };
      },
    },
    env: { base: {}, forced: {} },
    clock: () => new Date(Date.parse(now) + elapsedMs),
    platform: 'linux',
    testMap: {
      at: async () => moduleMap,
      reports: (pattern, root) => ({ paths: pattern === 'test.tap' ? [`${root}/test.tap`] : [] }),
      realPath: (path) => path,
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
      touched: async () => ({ paths: [] }),
    },
    cellarman: (_recipe, stepId) => stepId === 'implement',
    ...(withTree ? { tree: () => scratch } : {}),
  });
  return runner.start({
    ref: { batchId: '12-1', stepId: 'red', attempt: 1 },
    limits: { outDoc: { file: 'out.md', schema: undefined as never } },
  }).ended;
};

/** What a run executed: the folder, the line and whether the tree held a survivor's edit. */
type Ran = { cwd: string; line: string; edited: boolean };
const scratchRunsOf = (ran: Ran[]) => ran.filter(({ cwd }) => cwd.startsWith('/scratch/'));
const editedRunsOf = (ran: Ran[]) => scratchRunsOf(ran).filter(({ edited }) => edited);

describe('the red proof of a Gauger round a mutant step sent back, around its scratch trees (ADR 1897)', () => {
  it('proves the round when the runner has a scratch tree, and stops naming the survivor when it has none', async () => {
    const withTree = await proven({ withTree: true });
    assert.equal(withTree.ending.kind, 'succeeded', JSON.stringify(withTree.ending));
    const without = await proven({ withTree: false });
    assert.equal(without.ending.kind, 'failed');
    if (without.ending.kind !== 'failed') return;
    assert.match(without.ending.reason, /src\/add\.mjs:1/);
    assert.match(without.ending.reason, /add subtracts/);
  });

  it('runs the survivor, and the unmutated run that times it, over the test files the step changed when the repository names testFiles', async () => {
    const ran: Ran[] = [];
    const end = await proven({ withTree: true, testFiles: 'npm test -- {files}', ran });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    const scratchRuns = scratchRunsOf(ran);
    assert.equal(scratchRuns.length, 2, JSON.stringify(ran));
    assert.deepEqual(scratchRuns.map(({ edited }) => edited).sort(), [false, true]);
    for (const { line } of scratchRuns) {
      assert.match(line, /^npm test -- (\S+ )*test\/old\.test\.mjs( \S+)*$/);
    }
  });

  it('leaves every survivor to the follow-up when a round its failing test proves has no scratch tree', async () => {
    const multiplies: MutantRecord = {
      ...survivor,
      description: 'add multiplies',
      replacement: 'export const add = (a, b) => a * b;',
    };
    const end = await proven({
      withTree: false,
      failsOnCode: true,
      survivors: [survivor, multiplies],
    });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.deepEqual(end.survivorsLeft, [survivor, multiplies]);
  });
});

describe('the red proof of a Gauger round a mutant step sent back, around its time limits and edits that no longer apply (ADR 1897)', () => {
  // A survivor whose recorded line the event kept squeezed, so it no longer matches the file.
  const squeezed: MutantRecord = { ...survivor, original: 'export const  add = (a, b) => a + b;' };

  it('proves the round when a survivor hangs a new test, its run killed by its own limit', async () => {
    const end = await proven({ withTree: true, hangs: true });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    if (end.ending.kind !== 'succeeded') return;
    // No report says which test hung, so every new test is taken for the one that did.
    assert.deepEqual(end.ending.output, { shownBy: ['adds two numbers', 'adds negatives'] });
  });

  it('leaves no survivor to the follow-up that hung the run of a round its failing test proves', async () => {
    const ran: Ran[] = [];
    const end = await proven({ withTree: true, hangs: true, failsOnCode: true, ran });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(editedRunsOf(ran).length, 1, JSON.stringify(ran));
    assert.equal(end.survivorsLeft, undefined);
  });

  it('limits each survivor run to at least a minute, and to three times an unmutated scratch run when that is longer', async () => {
    // The line is killed ten seconds before its limit ends.
    const short: number[] = [];
    await proven({ withTree: true, timeouts: short });
    assert.deepEqual(short, [60_000 - 10_000]);
    const long: number[] = [];
    await proven({ withTree: true, ownRunMs: 100_000, timeouts: long });
    assert.deepEqual(long, [3 * 100_000 - 10_000]);
  });

  it("counts the making of the unmutated run's scratch tree in the limit, not only its test run", async () => {
    const timeouts: number[] = [];
    await proven({ withTree: true, ownRunMs: 30_000, makingMs: 70_000, timeouts });
    assert.deepEqual(timeouts, [3 * (30_000 + 70_000) - 10_000]);
  });

  it('does not take the limit from a run in the red worktree', async () => {
    const timeouts: number[] = [];
    await proven({ withTree: true, redRunMs: 100_000, timeouts });
    assert.deepEqual(timeouts, [60_000 - 10_000]);
  });

  it('makes one unmutated run for all survivors, and gives each the same limit', async () => {
    const ran: Ran[] = [];
    const timeouts: number[] = [];
    const multiplies: MutantRecord = {
      ...survivor,
      description: 'add multiplies',
      replacement: 'export const add = (a, b) => a * b;',
    };
    await proven({
      withTree: true,
      ran,
      timeouts,
      ownRunMs: 100_000,
      survivors: [survivor, multiplies],
    });
    assert.equal(scratchRunsOf(ran).length - editedRunsOf(ran).length, 1, JSON.stringify(ran));
    assert.equal(editedRunsOf(ran).length, 2, JSON.stringify(ran));
    assert.deepEqual(timeouts, [3 * 100_000 - 10_000, 3 * 100_000 - 10_000]);
  });

  it('starts no survivor run once the step is within its margin of its deadline, and does not refuse the round', async () => {
    const ran: Ran[] = [];
    const end = await proven({ withTree: true, ran, now: '2026-10-18T12:29:30.000Z' });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /the step's deadline came before it could run/);
    assert.equal(scratchRunsOf(ran).length, 0, JSON.stringify(ran));
  });

  it("starts no survivor run when the clock stands exactly at the step's last start, a minute before its deadline", async () => {
    const ran: Ran[] = [];
    const end = await proven({ withTree: true, ran, now: '2026-10-18T12:29:00.000Z' });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /the step's deadline came before it could run/);
    assert.equal(scratchRunsOf(ran).length, 0, JSON.stringify(ran));
  });

  it("still runs a survivor one millisecond before the step's last start", async () => {
    const ran: Ran[] = [];
    const end = await proven({ withTree: true, ran, now: '2026-10-18T12:28:59.999Z' });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(editedRunsOf(ran).length, 1, JSON.stringify(ran));
  });

  it('does not take a run cut by the step deadline for a kill', async () => {
    const end = await proven({ withTree: true, hangs: true, now: '2026-10-18T12:28:30.000Z' });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /the step's deadline came before its run ended/);
  });

  it('leaves a survivor unjudged, with how its run ended, when its test check was ended by a signal such as the out-of-memory killer, and does not refuse the round', async () => {
    const end = await proven({ withTree: true, endsAs: { exitCode: null, signal: 'SIGKILL' } });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /signaled|SIGKILL/);
  });

  it('leaves a survivor unjudged, with how its run ended, when its test check wrote more output than the runner allows, and does not refuse the round', async () => {
    const end = await proven({
      withTree: true,
      endsAs: { exitCode: null, killed: 'too-much-output' },
    });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /too-much-output|more output/);
  });

  it('leaves a survivor unjudged, with how its run ended, when its test check never started, and does not refuse the round', async () => {
    const end = await proven({ withTree: true, endsAs: { exitCode: null } });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /unstarted|could not start|did not start/);
  });

  it('takes no kill from a report a signaled survivor run left behind, and leaves the survivor unjudged', async () => {
    const end = await proven({
      withTree: true,
      endsAs: { exitCode: null, signal: 'SIGKILL' },
      reportsToo: true,
    });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
  });

  it('proves the round by the survivor a new test kills when the run of another ended signaled: regression test', async () => {
    const multiplies: MutantRecord = {
      ...survivor,
      description: 'add multiplies',
      replacement: 'export const add = (a, b) => a * b;',
    };
    const end = await proven({
      withTree: true,
      survivors: [multiplies, survivor],
      endsAs: { exitCode: null, signal: 'SIGKILL' },
      endsOn: 'a * b',
    });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    if (end.ending.kind !== 'succeeded') return;
    assert.deepEqual(end.ending.output, {
      shownBy: ['adds negatives'],
      killsNoMutant: ['adds two numbers'],
    });
  });

  it('reports a survivor that cannot be applied again, runs none for it, and does not refuse the round', async () => {
    const ran: Ran[] = [];
    const end = await proven({ withTree: true, ran, survivors: [squeezed] });
    assert.equal(end.ending.kind, 'blocked', JSON.stringify(end.ending));
    if (end.ending.kind !== 'blocked') return;
    assert.match(end.ending.summary, /add subtracts/);
    assert.match(end.ending.summary, /its edit cannot be applied again/);
    assert.equal(scratchRunsOf(ran).length, 0, JSON.stringify(ran));
  });

  it('still runs a survivor whose file git cannot read, leaving it to the scratch tree', async () => {
    const end = await proven({ withTree: true, blobUnreadable: true });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('proves the round by the survivor it can apply when another cannot be applied again', async () => {
    const end = await proven({ withTree: true, survivors: [squeezed, survivor] });
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    if (end.ending.kind !== 'succeeded') return;
    assert.deepEqual(end.ending.output, {
      shownBy: ['adds negatives'],
      killsNoMutant: ['adds two numbers'],
    });
  });
});
