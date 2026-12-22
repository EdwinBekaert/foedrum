// The testsUnchanged guard's reads of the merges of the base on an attempt's line:
// what it makes of git failing on one of them, and which copies of a line main took out through the
// merges it counts. The graph cases are in tests-guard-base-merges.test.ts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { EffectiveModule, MapRead } from '../../src/checks/test-map.ts';
import { guardTests } from '../../src/checks/tests-guard.ts';
import { changedTestLines, takenByBase } from '../../src/checks/tests-unchanged.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { gaugeFinishedAt, orderedBatch, startedIn } from '../helpers/guard-attempts.ts';

const sha = (char: string) => char.repeat(40);
const START = sha('a');
const GAUGED = sha('d');
const MERGED = sha('2');
const MAIN = sha('1');
const BRANCHED = sha('b');
/** The base tip the ledger recorded, which main's commit `MAIN` is an ancestor of. */
const TIP = sha('7');
const API = 'test/api.test.mjs';
const ref = { batchId: '12-1', stepId: 'implement', attempt: 1 };

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
const fatal = (stderr: string): GitResult => ({ code: 128, stdout: '', stderr: `${stderr}\n` });

const pathOf = (stepId: string) => join('/work', 'acme.api', 'attempts', '12-1', stepId, '1');
const started: Event[] = [
  ...orderedBatch,
  ...startedIn('gauge', pathOf('gauge'), START, { repo: 'acme/api' }),
  gaugeFinishedAt(GAUGED),
  ...startedIn('implement', pathOf('implement'), MERGED, { repo: 'acme/api' }),
];
/** The merge of the base the attempt's start kept a conflict of, as the ledger records the tip. */
const recordedAt = (base: string): Event =>
  eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey(ref)),
    result: { base, kept: { files: [{ path: 'src/api.mjs', status: 'both modified' }], more: 0 } },
  });
/** The ledger holds the tip `TIP`, which the merge of `MAIN` brought in or is an ancestor of. */
const events: Event[] = [...started, recordedAt(TIP)];

const testMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  },
};

const gaugeDiff = [
  `diff --git a/${API} b/${API}`,
  `--- a/${API}`,
  `+++ b/${API}`,
  '@@ -1,0 +1,1 @@',
  '+  assert.ok(res.body.ok);',
  '',
].join('\n');

/**
 * A clone where `MAIN` is merged into `GAUGED`, and `fails` says what git cannot answer: the merge
 * base, or the read of the files at a commit.
 */
const cloneGit = (
  fails?: { mergeBase: GitResult } | { readOf: string },
  /** What git says of whether the Gauger's oldest commit is in the merged commit: 1, not in it. */
  holdsGaugerTip: GitResult = { code: 1, stdout: '', stderr: '' },
  /** The commits of the Gauger's range, newest first, each with its parent. */
  gauged = `${GAUGED} ${START}\n`,
  /** What git says of whether the merge's second parent, `MAIN`, is in the recorded tip `TIP`. */
  holdsMain: GitResult = { code: 0, stdout: '', stderr: '' },
): Git => {
  return (_cwd, args) => {
    if (args.includes('rev-list')) {
      const gauge = args.includes(`${START}..${GAUGED}`);
      return Promise.resolve(ok(gauge ? gauged : `${MERGED} ${GAUGED} ${MAIN}\n`));
    }
    if (args.includes('--is-ancestor')) {
      const [commit, of] = args.slice(args.indexOf('--is-ancestor') + 1);
      // A commit is in itself, as git answers; main's commit is the one the recorded tip holds.
      if (commit === of) return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      return Promise.resolve(commit === MAIN && of === TIP ? holdsMain : holdsGaugerTip);
    }
    if (args[0] === 'merge-base') {
      return Promise.resolve(
        fails !== undefined && 'mergeBase' in fails ? fails.mergeBase : ok(`${BRANCHED}\n`),
      );
    }
    if (args.includes('diff')) return Promise.resolve(ok(gaugeDiff));
    if (args.includes('ls-tree')) {
      const commit = args[args.indexOf('--') - 1] ?? '';
      if (fails !== undefined && 'readOf' in fails && commit === fails.readOf) {
        return Promise.resolve(fatal('not a tree'));
      }
      // The Gauger's start holds a blob of its own, the others share one; the tip is a branch name.
      const blob = commit === START ? START : 'f'.repeat(40);
      return Promise.resolve(ok(`100644 blob ${blob}\t${API}\0`));
    }
    // The file where the Gauger started has not its line yet; everywhere else it holds it.
    const blob = args[args.indexOf('blob') + 1];
    return Promise.resolve(ok(blob === START ? '' : '  assert.ok(res.body.ok);\n'));
  };
};

const guarding = (git: Git, recorded: readonly Event[] = events) =>
  guardTests({
    runner: fakeBrewerRunner(() => behave.succeed()),
    state: () => fold([...recorded]),
    protects: () => 'gauge',
    git,
    clone: () => join('/work', 'acme.api', 'clone.git'),
    testMap: () => Promise.resolve(testMap),
    platform: 'linux',
  });

/** What the guard ends with on that clone. */
const guardedWhen = async (fails: { mergeBase: GitResult } | { readOf: string }) => {
  const runner = guarding(cloneGit(fails));
  return (await runner.start({ ref, limits: defaultLimits }).ended).ending;
};

const blocked = (summary: string) => ({
  kind: 'blocked',
  blockerKind: 'environment',
  summary: `the guard testsUnchanged cannot read the commits of step implement: ${summary}`,
});

describe('guardTests when git cannot read a merge of the base (#1306, ADR 0501)', () => {
  it('is blocked on the environment when git finds no merge base of a merge', async () => {
    const ending = await guardedWhen({ mergeBase: fatal('no merge base') });
    assert.deepEqual(ending, blocked('no merge base'));
  });

  it('is blocked on the environment when git cannot read a test file where main branched', async () => {
    const ending = await guardedWhen({ readOf: BRANCHED });
    assert.deepEqual(ending, blocked('not a tree'));
  });

  it("is blocked on the environment when git cannot read a test file at main's tip", async () => {
    const ending = await guardedWhen({ readOf: MAIN });
    assert.deepEqual(ending, blocked('not a tree'));
  });

  it("is blocked on the environment when git cannot list the attempt's own commits, after listing the merges", async () => {
    let lists = 0;
    const clone = cloneGit();
    const git: Git = (cwd, args, options) => {
      if (args.includes('rev-list') && ++lists > 2) return Promise.resolve(fatal('bad revision'));
      return clone(cwd, args, options);
    };
    const ending = await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(ending.ending, blocked('bad revision'));
    assert.equal(lists, 3);
  });

  it("is blocked on the environment when git cannot list the Gauger's own commits", async () => {
    const clone = cloneGit();
    const git: Git = (cwd, args, options) =>
      args.includes('rev-list') && args.includes(`${START}..${GAUGED}`)
        ? Promise.resolve(fatal('bad range'))
        : clone(cwd, args, options);
    const ending = await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(ending.ending, blocked('bad range'));
  });

  it("is blocked on the environment when git cannot tell whether a merge's second parent holds a commit of the Gauger", async () => {
    const ending = await guarding(cloneGit(undefined, fatal('bad object'))).start({
      ref,
      limits: defaultLimits,
    }).ended;
    assert.deepEqual(ending.ending, blocked('git merge-base failed: bad object'));
  });

  it("takes the base to hold none of the Gauger's commits when the Gauger committed none", async () => {
    // Were the empty range taken for a commit, the ancestry answer (it holds it) would skip the merge.
    const clone = cloneGit(undefined, { code: 0, stdout: '', stderr: '' }, '');
    const reads: string[] = [];
    const git: Git = (cwd, args, options) => {
      // The merge bases, not the ancestry questions.
      if (args[0] === 'merge-base' && !args.includes('--is-ancestor')) reads.push(args.join(' '));
      return clone(cwd, args, options);
    };
    await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(reads, [`merge-base ${GAUGED} ${MAIN}`]);
  });

  it("reads no side of a merge whose second parent holds the Gauger's oldest commit", async () => {
    const reads: string[] = [];
    const clone = cloneGit(undefined, { code: 0, stdout: '', stderr: '' });
    const git: Git = (cwd, args, options) => {
      if (args.includes('ls-tree') || args[0] === 'merge-base') reads.push(args.join(' '));
      return clone(cwd, args, options);
    };
    await guarding(git).start({ ref, limits: defaultLimits }).ended;
    // Of the merge's two parents, only the one ancestry question about the Gauger's commit (not the
    // one about the recorded tip): no merge base, no read of a side.
    assert.deepEqual(
      reads.filter(
        (read) => (read.includes(MAIN) || read.includes(BRANCHED)) && !read.includes(TIP),
      ),
      [`merge-base --is-ancestor ${GAUGED} ${MAIN}`],
    );
  });

  it("asks whether a merge's second parent is in a base tip the ledger recorded, and is blocked on the environment when git cannot tell", async () => {
    const ending = await guarding(
      cloneGit(undefined, undefined, undefined, fatal('bad object')),
    ).start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(ending.ending, blocked('git merge-base failed: bad object'));
  });

  it("asks whether a merge's second parent is in a recorded base tip under the guard's 10 s deadline", async () => {
    const clone = cloneGit();
    const asked: (number | undefined)[] = [];
    const git: Git = (cwd, args, options) => {
      if (args.join(' ') === `merge-base --is-ancestor ${MAIN} ${TIP}`)
        asked.push(options?.timeoutMs);
      return clone(cwd, args, options);
    };
    await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(asked, [10_000]);
  });

  it('cancels the attempt when it is stopped while git tells whether a merge is in a recorded base tip', async () => {
    let stop = () => {};
    const clone = cloneGit();
    const git: Git = (cwd, args, options) => {
      if (args.join(' ') === `merge-base --is-ancestor ${MAIN} ${TIP}`) stop();
      return clone(cwd, args, options);
    };
    const running = guarding(git).start({ ref, limits: defaultLimits });
    stop = () => running.stop();
    const ended = await running.ended;
    assert.deepEqual(ended.ending, { kind: 'cancelled' });
  });

  /** The reads of a side of the merge of `MAIN`, and the ending, when the ledger records `recorded`. */
  const readsOfMainWhen = async (recorded: readonly Event[], holdsMain?: GitResult) => {
    const reads: string[] = [];
    const clone = cloneGit(undefined, undefined, undefined, holdsMain);
    const git: Git = (cwd, args, options) => {
      if (
        args.includes('ls-tree') ||
        (args[0] === 'merge-base' && !args.includes('--is-ancestor'))
      ) {
        reads.push(args.join(' '));
      }
      return clone(cwd, args, options);
    };
    const { ending } = await guarding(git, recorded).start({ ref, limits: defaultLimits }).ended;
    return {
      ending,
      reads: reads.filter((read) => read.includes(MAIN) || read.includes(BRANCHED)),
    };
  };

  it('reads no side of a merge whose second parent no base tip the ledger recorded holds', async () => {
    const { ending, reads } = await readsOfMainWhen(events, { code: 1, stdout: '', stderr: '' });
    assert.deepEqual(reads, []);
    // Passed over, not a read that failed.
    assert.notEqual(ending.kind, 'blocked');
  });

  it('reads no side of a merge when the ledger recorded no base tip', async () => {
    const { ending, reads } = await readsOfMainWhen(started);
    assert.deepEqual(reads, []);
    // Passed over, not a read that failed.
    assert.notEqual(ending.kind, 'blocked');
  });

  it('reads the sides of a merge whose second parent a recorded base tip holds: regression test', async () => {
    const { reads } = await readsOfMainWhen(events);
    assert.deepEqual(
      reads.filter((read) => read.startsWith('merge-base')),
      [`merge-base ${GAUGED} ${MAIN}`],
    );
  });

  it("is blocked on the environment when git cannot read a test file on the line before a merge's", async () => {
    const ending = await guardedWhen({ readOf: GAUGED });
    assert.deepEqual(ending, blocked('not a tree'));
  });

  it('is blocked on the environment when git cannot read a test file in the merge commit', async () => {
    const ending = await guardedWhen({ readOf: MERGED });
    assert.deepEqual(ending, blocked('not a tree'));
  });

  it("asks whether a merge's second parent holds the Gauger's oldest commit under the guard's 10 s deadline", async () => {
    const clone = cloneGit();
    let timeoutMs: number | undefined;
    const git: Git = (cwd, args, options) => {
      if (args.includes('--is-ancestor')) timeoutMs = options?.timeoutMs;
      return clone(cwd, args, options);
    };
    await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.equal(timeoutMs, 10_000);
  });

  it('cancels the attempt when it is stopped while git reads a merge of the base', async () => {
    let stop = () => {};
    const clone = cloneGit();
    const git: Git = (cwd, args, options) => {
      if (args[0] === 'merge-base') stop();
      return clone(cwd, args, options);
    };
    const running = guarding(git).start({ ref, limits: defaultLimits });
    stop = () => running.stop();
    const ended = await running.ended;
    assert.deepEqual(ended.ending, { kind: 'cancelled' });
  });
});

describe('guardTests when a git read of a merge of the base times out (#1911)', () => {
  /** What the runner answers for a call it killed at its deadline. */
  const timedOut: GitResult = {
    code: null,
    stdout: '',
    stderr: 'git timed out after 10000 ms',
    killed: 'timed-out',
  };
  /** The calls of the clone's git that `reads` names, as `git` is called with them. */
  const reads = (call: string) => (args: readonly string[]) => args.join(' ').includes(call);

  /** The guard's end on a clone whose first `times` calls matching `which` time out; and the calls it made. */
  const guardedWith = async (which: (args: readonly string[]) => boolean, times: number) => {
    const clone = cloneGit();
    const asked: string[] = [];
    let killed = 0;
    const git: Git = (cwd, args, options) => {
      if (which(args)) {
        asked.push(args.join(' '));
        if (killed < times) {
          killed += 1;
          return Promise.resolve(timedOut);
        }
      }
      return clone(cwd, args, options);
    };
    const { ending } = await guarding(git).start({ ref, limits: defaultLimits }).ended;
    return { ending, asked };
  };

  const questions = [
    [
      "the list of the merges on the attempt's line",
      reads(`rev-list --first-parent --parents ${GAUGED}..`),
    ],
    ["the list of the Gauger's own commits", reads(`${START}..${GAUGED}`)],
    [
      "whether a merge's second parent holds the Gauger's oldest commit",
      reads(`--is-ancestor ${GAUGED} ${MAIN}`),
    ],
    [
      "whether a merge's second parent is in a recorded base tip",
      reads(`--is-ancestor ${MAIN} ${TIP}`),
    ],
    ['the merge base of a merge', reads(`merge-base ${GAUGED} ${MAIN}`)],
    ['the test files where main branched', reads(`ls-tree -z --full-tree ${BRANCHED}`)],
    ["the test files at main's tip", reads(`ls-tree -z --full-tree ${MAIN}`)],
    ['the test files on the line before the merge', reads(`ls-tree -z --full-tree ${GAUGED}`)],
    ['the test files in the merge commit', reads(`ls-tree -z --full-tree ${MERGED}`)],
  ] as const;

  for (const [what, which] of questions) {
    it(`asks again when its first read of ${what} timed out, and ends as it would have without the timeout`, async () => {
      const without = await guardedWith(which, 0);
      assert.ok(without.asked.length > 0, 'the guard makes no such read');
      assert.notEqual(without.ending.kind, 'blocked');
      const timed = await guardedWith(which, 1);
      assert.deepEqual(timed.ending, without.ending);
      assert.ok(timed.asked.length > without.asked.length);
    });
  }

  it("is blocked on the environment, with git's reason, when the merge base keeps timing out: regression test", async () => {
    const { ending } = await guardedWith(
      reads(`merge-base ${GAUGED} ${MAIN}`),
      Number.POSITIVE_INFINITY,
    );
    assert.deepEqual(ending, blocked('git timed out after 10000 ms'));
  });

  it("is blocked on the environment, with git's reason, when an ancestry question keeps timing out, and asks it a limited number of times", async () => {
    const { ending, asked } = await guardedWith(
      reads(`--is-ancestor ${MAIN} ${TIP}`),
      Number.POSITIVE_INFINITY,
    );
    assert.deepEqual(ending, blocked('git merge-base failed: git timed out after 10000 ms'));
    assert.ok(asked.length >= 2, `asked ${asked.length} time(s)`);
    assert.ok(asked.length <= 10, `asked ${asked.length} times`);
  });

  it('asks an ancestry question that failed for another reason once: regression test', async () => {
    const asked: string[] = [];
    const clone = cloneGit(undefined, undefined, undefined, fatal('bad object'));
    const git: Git = (cwd, args, options) => {
      if (reads(`--is-ancestor ${MAIN} ${TIP}`)(args)) asked.push(args.join(' '));
      return clone(cwd, args, options);
    };
    const { ending } = await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(ending, blocked('git merge-base failed: bad object'));
    assert.equal(asked.length, 1);
  });

  it('asks again under the same 10 s deadline', async () => {
    const asked: (number | undefined)[] = [];
    const clone = cloneGit();
    let killed = 0;
    const git: Git = (cwd, args, options) => {
      if (reads(`--is-ancestor ${MAIN} ${TIP}`)(args)) {
        asked.push(options?.timeoutMs);
        if (killed < 1) {
          killed += 1;
          return Promise.resolve(timedOut);
        }
      }
      return clone(cwd, args, options);
    };
    await guarding(git).start({ ref, limits: defaultLimits }).ended;
    assert.ok(asked.length >= 2);
    assert.ok(
      asked.every((timeoutMs) => timeoutMs === 10_000),
      asked.join(', '),
    );
  });

  it('cancels the attempt, and asks nothing again, when it is stopped as a read times out: regression test', async () => {
    let stop = () => {};
    const asked: string[] = [];
    const clone = cloneGit();
    const git: Git = (cwd, args, options) => {
      if (reads(`--is-ancestor ${MAIN} ${TIP}`)(args)) {
        asked.push(args.join(' '));
        stop();
        return Promise.resolve(timedOut);
      }
      return clone(cwd, args, options);
    };
    const running = guarding(git).start({ ref, limits: defaultLimits });
    stop = () => running.stop();
    const ended = await running.ended;
    assert.deepEqual(ended.ending, { kind: 'cancelled' });
    assert.equal(asked.length, 1);
  });
});

describe('takenByBase (ADR 0501)', () => {
  const text = (...lines: string[]) => `${lines.join('\n')}\n`;
  const side = (...entries: [string, string][]) => new Map(entries);

  /** A merge that took all of main's change: the line was where main branched, the merge is main. */
  const merge = (
    branched: Map<string, string>,
    main: Map<string, string>,
    { first = branched, merged = main } = {},
  ) => ({ branched, main, first, merged });

  it('counts the copies of a line main took out, and none it left or wrote', () => {
    const taken = takenByBase([
      merge(side([API, text('a', 'a', 'b', 'c')]), side([API, text('a', 'c', 'c', 'd')])),
    ]);
    assert.deepEqual(
      taken.get(API),
      new Map([
        ['a', 1],
        ['b', 1],
      ]),
    );
  });

  it('counts every line of a file main removed', () => {
    const taken = takenByBase([merge(side([API, text('a', 'b')]), side())]);
    assert.equal(taken.get(API)?.get('a'), 1);
    assert.equal(taken.get(API)?.get('b'), 1);
  });

  it('adds up what each merge took out', () => {
    const taken = takenByBase([
      merge(side([API, text('a', 'a')]), side([API, text('a')])),
      merge(side([API, text('a')]), side([API, text('b')])),
    ]);
    assert.equal(taken.get(API)?.get('a'), 2);
  });

  it('counts nothing for a line main took out and wrote again in a later merge', () => {
    const taken = takenByBase([
      merge(side([API, text('a', 'a')]), side([API, text('a')])),
      merge(side([API, text('a')]), side([API, text('a', 'a')])),
    ]);
    assert.equal(taken.size, 0);
  });

  it('does not let a copy main added in one merge hide a copy it took out in another line', () => {
    const taken = takenByBase([merge(side([API, text('a', 'b')]), side([API, text('a', 'a')]))]);
    assert.deepEqual(taken.get(API), new Map([['b', 1]]));
  });

  it('counts nothing for a file main added', () => {
    const taken = takenByBase([merge(side(), side([API, text('a')]))]);
    assert.equal(taken.size, 0);
  });

  it('counts nothing of a copy main took out that the merge did not take out of the line', () => {
    // The Gauger moved the line and took the older copy out itself: the merge, which holds the one
    // copy the line held, lost none, though main's side holds one fewer than where it branched.
    const taken = takenByBase([
      merge(side([API, text('a', 'b')]), side([API, text('b')]), {
        first: side([API, text('a')]),
        merged: side([API, text('a')]),
      }),
    ]);
    assert.equal(taken.size, 0);
  });

  it('counts no more of a line than the merge took out of the line', () => {
    // Main took out two copies; the line held two and the merge lost one, the other being the Gauger's.
    const taken = takenByBase([
      merge(side([API, text('a', 'a')]), side([API, text('b')]), {
        first: side([API, text('a', 'a')]),
        merged: side([API, text('a')]),
      }),
    ]);
    assert.equal(taken.get(API)?.get('a'), 1);
  });

  it('counts nothing of a line a merge gained though main took a copy out', () => {
    const taken = takenByBase([
      merge(side([API, text('a')]), side([API, text('b')]), {
        first: side([API, text('a')]),
        merged: side([API, text('a', 'a')]),
      }),
    ]);
    assert.equal(taken.size, 0);
  });

  it('takes nothing back from what main took out when a later merge holds more copies of the line than before it', () => {
    // The second merge wrote another copy of `a`, a line main left as it was where it branched.
    const taken = takenByBase([
      merge(side([API, text('a', 'a')]), side([API, text('a')])),
      merge(side([API, text('a')]), side([API, text('a', 'x')]), {
        first: side([API, text('a')]),
        merged: side([API, text('a', 'a', 'x')]),
      }),
    ]);
    assert.deepEqual(taken.get(API), new Map([['a', 1]]));
  });

  it('counts none of a line main never touched, however much the merge lost of it', () => {
    // A kept merge's resolution dropped the line; main left it as it branched.
    const taken = takenByBase([
      merge(side([API, text('a')]), side([API, text('a')]), {
        first: side([API, text('a')]),
        merged: side(),
      }),
    ]);
    assert.equal(taken.size, 0);
  });
});

describe('changedTestLines with the copies main took out (ADR 0501)', () => {
  const module: EffectiveModule = {
    module: {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'api/report.tap' },
      coverage: 'none',
    },
    added: false,
  };
  const text = (...lines: string[]) => `${lines.join('\n')}\n`;
  const moved = [{ newPath: API, oldPath: API, added: ['x'], removed: ['x'] }];
  const run = (
    proven: typeof moved,
    files: string,
    before: string,
    takenByBase: Map<string, Map<string, number>>,
  ) =>
    changedTestLines(
      proven,
      { files: new Map([[API, files]]), before: new Map([[API, before]]), takenByBase },
      [module],
      { foldCase: false },
    );

  it("keeps the step's own copy of a line it moved though main took the older copy", () => {
    // The step took the older copy out and wrote it again; main's merge took the older one too, so
    // the one copy the tip lacks is the step's.
    const found = run(moved, text('y'), text('x', 'y'), new Map([[API, new Map([['x', 1]])]]));
    assert.deepEqual(found, [{ path: API, line: 'x' }]);
  });

  it('counts none of a line the step removed though the file did not hold it before', () => {
    // The floor of the older copies is none: a negative count would hide a copy of the step's.
    const found = run(moved, text('y'), text('y'), new Map([[API, new Map([['x', 1]])]]));
    assert.deepEqual(found, []);
  });
});
