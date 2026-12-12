// What the tests guard keeps of the Gauger's tests for a Taster's attempt, read from git:
// the test files of the map the batch's base holds, and the lines the Gauger added, moved through
// what a later step removed. On a fake git and a fake test map.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keptTestsReader } from '../../src/checks/kept-tests-read.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attemptStartedAt, tipOf } from '../helpers/gauge-attempts.ts';
import { orderedEvents } from '../helpers/rewind-events.ts';

const base = 'a'.repeat(40);
const tasterStart = 'e'.repeat(40);
const ref: AttemptRef = { batchId: '12-1', stepId: 'taste', attempt: 1 };
const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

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

/** The Gauger's red change: a new test file of three lines, one of five at line 5, and code. */
const redDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,3 @@',
  '+// adds',
  "+test('adds', () => {",
  '+});',
  'diff --git a/test/b.test.mjs b/test/b.test.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/test/b.test.mjs',
  '@@ -0,0 +5 @@',
  '+// b',
  'diff --git a/src/add.mjs b/src/add.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/add.mjs',
  '@@ -0,0 +1 @@',
  '+export const add = 1;',
  '',
].join('\n');

/** What the steps after the Gauger changed: the first line of the Gauger's test file went. */
const sinceDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- a/test/add.test.mjs',
  '+++ b/test/add.test.mjs',
  '@@ -1 +0,0 @@',
  '-// adds',
  '',
].join('\n');

const events: Event[] = [
  ...orderedEvents,
  ...attemptStartedAt('gauge', 1, base),
  ...attemptStartedAt('taste', 1, tasterStart),
];

/**
 * A reader over `events`, on a git that answers the reads of the base's files (the older test
 * file, a code file and a readme) and the two diffs, and fails `failing` when it is named.
 */
const setup = ({
  provenOf = (_ref: AttemptRef): string | undefined => 'gauge',
  of = events,
  failing = undefined as 'files' | 'red' | 'since' | undefined,
  maps = (_commit: string): MapRead => moduleMap,
} = {}) => {
  const calls: string[][] = [];
  const asked: string[] = [];
  const git: Git = async (_cwd, args) => {
    calls.push([...args]);
    const [from, to] = args.slice(-3, -1);
    const kind = args.includes('-r') ? 'files' : from === base ? 'red' : 'since';
    if (kind === failing) return { code: 128, stdout: '', stderr: `fatal: bad ${kind}\n` };
    if (kind === 'files') return ok('README.md\0src/a.mjs\0test/old.test.mjs\0');
    return ok(kind === 'red' ? redDiff : to === tasterStart ? sinceDiff : '');
  };
  const state = fold(of);
  const read = keptTestsReader({
    state: () => state,
    provenOf,
    git,
    clone: (repo) => `/work/${repo}/clone`,
    testMap: async (_repo, commit) => {
      asked.push(commit);
      return maps(commit);
    },
    platform: 'linux',
  });
  return { read, calls, asked, state };
};

describe('keptTestsReader (ADR 0528)', () => {
  it('keeps the test files the base holds and the lines the red step added, moved by what a later step removed', async () => {
    const { read, calls, asked } = setup();
    const kept = await read(ref);
    assert.deepEqual(kept && [...kept.files], ['test/old.test.mjs']);
    // The first line of the file went: the line at it stays, the lines after it move up by one.
    assert.deepEqual(
      kept && [...kept.lines].map(([path, at]) => [path, [...at].sort((a, b) => a - b)]),
      [
        ['test/add.test.mjs', [1, 2]],
        // A file the later steps did not change keeps its lines where the red step put them.
        ['test/b.test.mjs', [5]],
      ],
    );
    // The map is read where the batch started and where the Gauger's tests end, in the clone.
    assert.deepEqual(asked, [base, tipOf(1)]);
    // The base's files, the red step's change, and what changed from its tip to the Taster's tree.
    assert.deepEqual(
      calls.map((args) => args.slice(-3)),
      [
        ['--name-only', base, '--'],
        [base, tipOf(1), '--'],
        [tipOf(1), tasterStart, '--'],
      ],
    );
  });

  it('is undefined for an attempt whose findings the recipe sends nowhere else', async () => {
    const { read, calls } = setup({ provenOf: () => undefined });
    assert.equal(await read(ref), undefined);
    assert.deepEqual(calls, []);
  });

  it('is undefined for an attempt of a batch the state has none of', async () => {
    const { read } = setup();
    assert.equal(await read({ ...ref, batchId: '13-1' }), undefined);
  });

  it('is undefined for an attempt that never started in a worktree', async () => {
    const { read } = setup({ of: [...orderedEvents, ...attemptStartedAt('gauge', 1, base)] });
    assert.equal(await read(ref), undefined);
  });

  it('is undefined for an attempt number the step has none of, and one scheduled but not started', async () => {
    const { read } = setup();
    assert.equal(await read({ ...ref, attempt: 2 }), undefined);
    const scheduled = eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt: '2026-10-18T12:30:00.000Z',
    });
    const waiting = setup({
      of: [...orderedEvents, ...attemptStartedAt('gauge', 1, base), scheduled],
    });
    assert.equal(await waiting.read(ref), undefined);
  });

  it('is undefined when the batch recorded no start in the attempt’s repository', async () => {
    const { state } = setup();
    const batch = state.batches.get('12-1');
    assert.ok(batch !== undefined);
    const { starts: _starts, ...bare } = batch;
    const stripped = keptTestsReader({
      state: () => ({ ...state, batches: new Map([['12-1', bare]]) }),
      provenOf: () => 'gauge',
      git: async () => ok(''),
      clone: (repo) => repo,
      testMap: async () => moduleMap,
    });
    assert.equal(await stripped(ref), undefined);
  });

  it('is undefined when the step it goes back to has no attempt that succeeded', async () => {
    const { read } = setup({ provenOf: () => 'red' });
    assert.equal(await read(ref), undefined);
  });

  it('is undefined when the test map cannot be read', async () => {
    const { read, calls } = setup({
      maps: (): MapRead => ({ kind: 'unreadable', reason: 'it is no file' }),
    });
    assert.equal(await read(ref), undefined);
    assert.deepEqual(calls, []);
  });

  for (const failing of ['files', 'red', 'since'] as const) {
    it(`is undefined when git fails on its ${failing} read`, async () => {
      const { read } = setup({ failing });
      assert.equal(await read(ref), undefined);
    });
  }

  it('keeps no test file when neither the base nor the Gauger has a map', async () => {
    const { read } = setup({ maps: (): MapRead => ({ kind: 'none' }) });
    const kept = await read(ref);
    assert.deepEqual(kept && [[...kept.files], [...kept.lines]], [[], []]);
  });
});

describe('keptTestsReader: a Gauger of several rounds with the Cellarman between them', () => {
  /** Where the Cellarman's code ends and round 2 starts, and the tips of the two rounds. */
  const codeAt = 'c'.repeat(40);
  const firstTip = tipOf(1);
  const secondTip = tipOf(2);
  const added = (file: string, lines: string[], at = 1): string =>
    [
      `diff --git a/${file} b/${file}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${file}`,
      `@@ -0,0 +${at}${lines.length === 1 ? '' : `,${lines.length}`} @@`,
      ...lines.map((line) => `+${line}`),
      '',
    ].join('\n');
  const answers: Record<string, string> = {
    [`${base}..${firstTip}`]: added('test/add.test.mjs', [
      '// adds',
      "test('adds', () => {",
      '});',
    ]),
    [`${codeAt}..${secondTip}`]: added('test/b.test.mjs', ['// b'], 5),
    // Both rounds and the Cellarman's code between them, which a test file of its own is part of.
    [`${base}..${secondTip}`]:
      added('test/add.test.mjs', ['// adds', "test('adds', () => {", '});']) +
      added('test/cellarman.test.mjs', ['// the Cellarman'], 7) +
      added('test/b.test.mjs', ['// b'], 5),
    [`${secondTip}..${tasterStart}`]: '',
  };
  const events: Event[] = [
    ...orderedEvents,
    ...attemptStartedAt('gauge', 1, base),
    // Round 2 was sent back by the Cellarman, whose code lies from the first round's tip to `codeAt`.
    ...attemptStartedAt('gauge', 2, codeAt, { route: { from: 'implement', why: 'findings' } }),
    ...attemptStartedAt('taste', 1, tasterStart),
  ];
  const setupRounds = (
    answered: Record<string, string> = answers,
    of: Event[] = events,
    /** The history git answers `merge-base --is-ancestor` from: a commit it lacks fails git. */
    history: Parents = {},
  ) => {
    const calls: string[] = [];
    const asked: string[] = [];
    const reading: Git = async (_cwd, args) => {
      if (args.includes('-r')) return ok('README.md\0src/a.mjs\0test/old.test.mjs\0');
      const range = `${args.at(-3)}..${args.at(-2)}`;
      calls.push(range);
      const answer = answered[range];
      return answer === undefined
        ? { code: 128, stdout: '', stderr: 'fatal: bad revision\n' }
        : ok(answer);
    };
    const { git } = gitOnHistory(history, reading);
    const state = fold(of);
    const read = keptTestsReader({
      state: () => state,
      provenOf: () => 'gauge',
      git,
      clone: (repo) => `/work/${repo}/clone`,
      testMap: async (_repo, commit) => {
        asked.push(commit);
        return moduleMap;
      },
      platform: 'linux',
    });
    return { read, calls, asked };
  };

  it('keeps the lines each round added, and none the Cellarman’s code between them added', async () => {
    const { read } = setupRounds();
    const kept = await read(ref);
    assert.deepEqual(kept && [...kept.files], ['test/old.test.mjs']);
    assert.deepEqual(
      kept &&
        [...kept.lines]
          .map(([path, at]) => [path, [...at].sort((a, b) => a - b)] as const)
          .sort(([a], [b]) => a.localeCompare(b)),
      [
        ['test/add.test.mjs', [1, 2, 3]],
        ['test/b.test.mjs', [5]],
      ],
    );
  });

  it('reads each round from where it started to its tip, and what changed after the last one', async () => {
    const { read, calls } = setupRounds();
    await read(ref);
    assert.deepEqual(
      [...calls].sort(),
      [`${base}..${firstTip}`, `${codeAt}..${secondTip}`, `${secondTip}..${tasterStart}`].sort(),
    );
  });

  it("reads the Gauger's map where its last round ended: regression test", async () => {
    const { read, asked } = setupRounds();
    await read(ref);
    assert.deepEqual(asked, [base, secondTip]);
  });

  it('is undefined when git cannot read one of the rounds', async () => {
    const { [`${codeAt}..${secondTip}`]: _round, ...without } = answers;
    const { read } = setupRounds(without);
    assert.equal(await read(ref), undefined);
  });

  describe('after a rewind of the batch to the Taster', () => {
    /** The rounds, the person's rewind to the Taster's step at `commit`, and the Taster's next attempt. */
    const rewoundAt = (commit: string): Event[] => [
      ...orderedEvents,
      ...attemptStartedAt('gauge', 1, base),
      ...attemptStartedAt('gauge', 2, codeAt, { route: { from: 'implement', why: 'findings' } }),
      ...attemptStartedAt('taste', 1, tasterStart),
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'taste',
        by: 'maintainer',
        via: 'terminal',
        shas: { 'acme/api': commit },
      }),
      ...attemptStartedAt('taste', 2, tasterStart),
    ];
    const second: AttemptRef = { ...ref, attempt: 2 };
    const linesOf = (kept: Awaited<ReturnType<ReturnType<typeof setupRounds>['read']>>) =>
      kept &&
      [...kept.lines]
        .map(([path, at]) => [path, [...at].sort((a, b) => a - b)] as const)
        .sort(([a], [b]) => a.localeCompare(b));
    const keptLines = [
      ['test/add.test.mjs', [1, 2, 3]],
      ['test/b.test.mjs', [5]],
    ];

    it('keeps the lines of each round once git places them before a rewind at the last tip: regression test', async () => {
      const history = lineOf(base, firstTip, codeAt, secondTip, tasterStart);
      const { read } = setupRounds(answers, rewoundAt(secondTip), history);
      assert.deepEqual(linesOf(await read(second)), keptLines);
    });

    it('keeps the last round whole after a rewind into the Cellarman’s code after it', async () => {
      // The Cellarman wrote code up to `inside` after round 2; no attempt started or ended there.
      const inside = 'f'.repeat(40);
      const history = lineOf(base, firstTip, codeAt, secondTip, inside, tasterStart);
      const { read, calls } = setupRounds(answers, rewoundAt(inside), history);
      assert.deepEqual(linesOf(await read(second)), keptLines);
      assert.ok(!calls.includes(`${codeAt}..${inside}`));
    });

    it('is undefined when git cannot place the rounds before the rewind', async () => {
      // The history lacks the start of the first round, so `merge-base` fails for it.
      const history = lineOf(firstTip, codeAt, secondTip, tasterStart);
      const { read } = setupRounds(answers, rewoundAt(secondTip), history);
      assert.equal(await read(second), undefined);
    });
  });
});
