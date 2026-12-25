// The survivors Brett's next attempt runs again after a round with no red proof, where the change
// since they were found is not the plain case, and where such a round may go. The attempt's session
// is faked: the engine's own runs, on a fake git, fake scratch trees and a fake test run.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { ranPastTestFirst } from '../../src/engine/recipes.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import {
  BRETT,
  brettEvents,
  brettMap,
  CLONE,
  gitOk,
  HEAD,
  passingRun,
  T0,
} from '../helpers/brett-mutated.ts';
import { cappedGit, largeBinaries, narrowedDiff } from '../helpers/capped-git.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';
import { type Mutant, mutantEdit } from '../helpers/mutant-edit.ts';
import { ran, survivedAdd } from '../helpers/survivor-claims.ts';

/** The commit of the attempt that runs the survivors again, when the round moved the branch. */
const BUILT = 'b'.repeat(40);
const ADD = 'export const add = (a, b) => a + b;';
const ONE = 'export const one = 1;';
const NEXT = { ...BRETT, attempt: 2 };

const lines = (...each: string[]): string => each.map((line) => `${line}\n`).join('');
const diffOf = (file: string, ...hunks: string[]): string =>
  lines(`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, ...hunks);
const added = (file: string, ...each: string[]): string =>
  diffOf(file, `@@ -0,0 +1,${each.length} @@`, ...each.map((line) => `+${line}`));

interface Setup {
  /** The survivors the first attempt recorded. */
  survivors?: readonly MutantRecord[];
  /** The file where the survivors were found. */
  found?: string[];
  /** The file at the commit of the attempt that runs them again. */
  now?: string[];
  /** The commit that attempt runs at. */
  commit?: string;
  /** What git says changed since the survivors were found. */
  since?: string;
  /** A git call that fails, or throws. */
  broken?: { call: 'since' | 'blob'; throws?: true };
  /** The same change by file, which git narrows to the files a call names. */
  sinceParts?: Record<string, string>;
  /** The mutants that attempt proposes; none unless given. */
  proposed?: readonly Mutant[];
  /** The batch's change to its code; by default it adds every line of `now`. */
  batch?: string;
  /** Other files the batch's change adds, each with its lines at that commit. */
  others?: Record<string, string[]>;
  /** The test files the batch's change adds. */
  tests?: readonly string[];
  /** How long each mutant's run takes, of the step's twenty minutes. */
  runMs?: number;
  /** A test file git throws on when asked what it is. */
  throwsOn?: string;
  /** The test file whose run fails with the sum subtracting; none catches it unless given. */
  catches?: string;
  /** Called while git reads what changed since, with the attempt's stop and the read's signal. */
  onSince?: (stop: () => void, signal: AbortSignal | undefined) => void;
}

/** The second Brett attempt, over a first one marked to be run again. */
const runAgain = async ({
  survivors = [survivedAdd],
  found = [ADD],
  now = found,
  commit = HEAD,
  since = '',
  broken,
  sinceParts,
  proposed = [],
  batch = added('src/add.mjs', ...now),
  others = {},
  tests = [],
  runMs = 0,
  throwsOn,
  catches,
  onSince,
}: Setup): Promise<AttemptEnd> => {
  let stop = (): void => {};
  const started = brettEvents.at(-1);
  assert.ok(started?.type === 'step.started' && started.worktree !== undefined);
  const events: Event[] = [
    ...brettEvents,
    eventBuilders['step.finished']({
      ...BRETT,
      at: T0,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): a mutant' },
      mutants: [...survivors],
      survivorsSentPast: true,
    }),
    eventBuilders['step.scheduled']({ ...NEXT, deadlineAt: '2026-11-03T12:20:00.000Z' }),
    eventBuilders['step.started']({
      ...NEXT,
      at: T0,
      worktree: { ...started.worktree, commit },
    }),
  ];
  const state = fold(events);
  const failed = { code: 128, stdout: '', stderr: 'fatal: bad object' };
  let spent = 0;
  // The mutated file of the tree last made: a run follows its tree.
  let rewritten: string | undefined;
  const tree: CommitTree = async (_at, use, options = {}) => {
    rewritten = options.edit?.rewrite(lines(...(others[options.edit.file] ?? now)));
    if (options.edit !== undefined) spent += runMs;
    return use(join('/scratch', '1'));
  };
  const wrapped = mutated({
    runner: {
      start: () => ({
        ended: Promise.resolve<AttemptEnd>({
          ending: {
            kind: 'succeeded',
            output: { status: 'done', summary: 'Mutants', mutants: [...proposed] },
          },
        }),
        stop: () => {},
      }),
      progress: () => undefined,
    },
    state: () => state,
    mutates: () => true,
    git: cappedGit(async (_cwd, args, options) => {
      if (args.includes('diff')) {
        // The change since the survivors were found ends at this attempt's commit, as the batch's
        // own change does, and starts where they were found.
        if (!args.join(' ').includes(`${HEAD} ${BUILT}`)) {
          const more = [
            ...Object.entries(others).map(([file, each]) => added(file, ...each)),
            ...tests.map((file) => added(file, 'it();')),
          ];
          return gitOk([batch, ...more].join(''));
        }
        onSince?.(stop, options?.signal);
        if (broken?.throws) throw new Error('git could not start');
        if (broken?.call === 'since') return failed;
        return gitOk(sinceParts === undefined ? since : narrowedDiff(args, sinceParts));
      }
      if (args.includes('-t')) {
        if (throwsOn !== undefined && args.at(-1)?.endsWith(`:${throwsOn}`)) {
          throw new Error('git could not start');
        }
        return gitOk('blob\n');
      }
      if (!args.includes('cat-file')) return failed;
      const then = commit !== HEAD && args.at(-1)?.startsWith(`${HEAD}:`);
      if (then && broken?.call === 'blob') return failed;
      const file = args.at(-1)?.split(':')[1] ?? '';
      return gitOk(lines(...(others[file] ?? (then ? found : now))));
    }),
    clone: () => CLONE,
    testMap: async () => brettMap,
    tree: () => tree,
    testRun: async (_where, _modules, _deadline, _signal, scope) => {
      const caught =
        catches !== undefined &&
        rewritten?.includes('a - b') === true &&
        scope?.files?.includes(catches) === true;
      const outcome = caught ? ran({ 'adds two numbers': 'failed' }) : passingRun;
      return outcome.kind === 'ran' && scope?.files !== undefined
        ? { ...outcome, files: scope.files }
        : outcome;
    },
    platform: 'linux',
    clock: () => new Date(Date.parse(T0) + spent),
  });
  const session = wrapped.start({
    ref: NEXT,
    limits: { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true },
  });
  stop = session.stop;
  return session.ended;
};

const verdictsOf = ({ mutants = [] }: AttemptEnd) =>
  mutants.map(({ line, verdict }) => [line, verdict.kind]);
const whyOf = ({ mutants = [] }: AttemptEnd): string => {
  const [only] = mutants;
  assert.ok(only?.verdict.kind === 'notJudged', JSON.stringify(mutants));
  return only.verdict.why;
};

/** The round put `ONE` above the sum. */
const onePrepended = diffOf('src/add.mjs', '@@ -0,0 +1 @@', `+${ONE}`);

/** The round took the sum out. */
const sumRemoved = diffOf('src/add.mjs', '@@ -1 +0,0 @@', `-${ADD}`);

/** Another edit of the sum's line than the survivor's, with no test file of its own. */
const multiplies = mutantEdit({
  replacement: 'export const add = (a, b) => a * b;',
  description: 'add multiplies',
  tests: [],
});

/** Each record's replacement and verdict, sorted: the order of the records says nothing here. */
const editsOf = ({ mutants = [] }: AttemptEnd) =>
  mutants.map(({ replacement, verdict }) => [replacement, verdict.kind]).sort();

/** A step whose whole time one mutant's run takes: nothing is left for a second. */
const ONE_RUN = 19 * 60_000;
const OWN = 'test/unit/add.test.ts';

describe('the survivors Brett runs again', () => {
  it('records each as not judged when git cannot read what changed since it was found', async () => {
    const end = await runAgain({ commit: BUILT, broken: { call: 'since' } });
    assert.match(whyOf(end), /since the survivors were found cannot be read: fatal: bad object/);
  });

  it('records each as not judged when its file cannot be read where it was found', async () => {
    const end = await runAgain({
      commit: BUILT,
      now: [ONE, ADD],
      since: onePrepended,
      broken: { call: 'blob' },
    });
    assert.match(whyOf(end), /src\/add\.mjs cannot be read where the round before tested/);
  });

  it('records each as not judged when git throws', async () => {
    const end = await runAgain({ commit: BUILT, broken: { call: 'since', throws: true } });
    assert.match(whyOf(end), /the mutants could not be run: git could not start/);
  });

  it('cancels the read of what changed since when the attempt is stopped during it', async () => {
    let cancelled: boolean | undefined;
    await runAgain({
      commit: BUILT,
      onSince: (stop, signal) => {
        stop();
        cancelled = signal?.aborted;
      },
    });
    assert.equal(cancelled, true);
  });

  it('records nothing of one whose line was rewritten since it was found', async () => {
    const rewritten = 'export const add = (a, b) => b + a;';
    const end = await runAgain({
      commit: BUILT,
      now: [rewritten],
      since: diffOf('src/add.mjs', '@@ -1 +1 @@', `-${ADD}`, `+${rewritten}`),
    });
    assert.deepStrictEqual(verdictsOf(end), []);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('finds one whose line moved within its file by its text', async () => {
    const end = await runAgain({
      commit: BUILT,
      found: [ADD, ONE],
      now: [ONE, ADD],
      since: diffOf('src/add.mjs', '@@ -1 +0,0 @@', `-${ADD}`, '@@ -2,0 +2 @@', `+${ADD}`),
    });
    assert.deepStrictEqual(verdictsOf(end), [[2, 'survived']]);
  });

  it('records one whose kept edit no longer applies as not judged', async () => {
    // The record holds the line with its runs of spaces squeezed.
    const end = await runAgain({ found: ['export const add = (a, b)  =>  a + b;'] });
    assert.match(whyOf(end), /the survivor's edit cannot be applied again: no line of/);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('runs no record that holds no edit', async () => {
    const { original: _, replacement: _new, ...bare } = survivedAdd;
    const end = await runAgain({
      survivors: [{ ...bare, description: 'no edit' }, survivedAdd],
    });
    assert.deepStrictEqual(
      end.mutants?.map(({ description }) => description),
      ['add subtracts'],
    );
  });

  it('runs one before a mutant Brett newly proposes, when the time is for one run', async () => {
    const end = await runAgain({ proposed: [multiplies], tests: [OWN], runMs: ONE_RUN });
    assert.deepStrictEqual(editsOf(end), [
      ['export const add = (a, b) => a * b;', 'notJudged'],
      ['export const add = (a, b) => a - b;', 'survived'],
    ]);
  });

  it('runs one Brett proposes again, listed after a new mutant, before that one and once', async () => {
    const again = mutantEdit({ tests: [] });
    const end = await runAgain({ proposed: [multiplies, again], tests: [OWN], runMs: ONE_RUN });
    assert.deepStrictEqual(editsOf(end), [
      ['export const add = (a, b) => a * b;', 'notJudged'],
      ['export const add = (a, b) => a - b;', 'survived'],
    ]);
  });

  it("keeps one's run time on its own record when judging a new mutant then throws", async () => {
    const broken = 'test/unit/broken.test.ts';
    const end = await runAgain({
      proposed: [{ ...multiplies, tests: [broken] }],
      tests: [OWN],
      runMs: 5_000,
      throwsOn: broken,
    });
    assert.deepStrictEqual(
      end.mutants?.map(({ replacement, durationMs }) => [replacement, durationMs]).sort(),
      [
        ['export const add = (a, b) => a * b;', 0],
        ['export const add = (a, b) => a - b;', 5_000],
      ],
    );
  });

  it('runs one Brett proposes again with the test file Brett names for it', async () => {
    const further = 'test/unit/further.test.ts';
    const end = await runAgain({
      proposed: [mutantEdit({ tests: [further] })],
      tests: [OWN],
      catches: further,
    });
    // A killed record keeps no edit, so it is told by its description.
    assert.deepStrictEqual(
      end.mutants?.map(({ description, verdict }) => [description, verdict.kind]),
      [['add subtracts', 'killed']],
    );
  });

  /** The replacement and time of each record whose run took time, sorted. */
  const timedOf = ({ mutants = [] }: AttemptEnd) =>
    mutants
      .flatMap(({ replacement, durationMs }) =>
        durationMs > 0 ? [[replacement, durationMs] as const] : [],
      )
      .sort();

  /** A new mutant whose named test file git throws on, so judging it throws. */
  const BROKEN = 'test/unit/broken.test.ts';
  const divides = mutantEdit({
    replacement: 'export const add = (a, b) => a / b;',
    description: 'add divides',
    tests: [BROKEN],
  });

  it("keeps a survivor's run time on its own record when one before it was dropped", async () => {
    const two = 'export const two = 2;';
    const taken = {
      ...survivedAdd,
      original: two,
      replacement: 'export const two = 3;',
      description: 'two is three',
    };
    const end = await runAgain({
      survivors: [taken, { ...survivedAdd, line: 2 }],
      commit: BUILT,
      found: [two, ADD],
      now: [ADD],
      since: diffOf('src/add.mjs', '@@ -1 +0,0 @@', `-${two}`),
      proposed: [divides],
      tests: [OWN],
      runMs: 5_000,
      throwsOn: BROKEN,
    });
    assert.deepStrictEqual(timedOf(end), [['export const add = (a, b) => a - b;', 5_000]]);
  });

  it("keeps each run's time on its own record when one proposed again was merged", async () => {
    const again = mutantEdit({ tests: [] });
    const end = await runAgain({
      proposed: [again, multiplies, divides],
      tests: [OWN],
      runMs: 5_000,
      throwsOn: BROKEN,
    });
    assert.deepStrictEqual(
      end.mutants?.map(({ replacement, durationMs }) => [replacement, durationMs]).sort(),
      [
        ['export const add = (a, b) => a * b;', 5_000],
        ['export const add = (a, b) => a - b;', 5_000],
        ['export const add = (a, b) => a / b;', 0],
      ],
    );
  });

  it('records one Brett proposes again once when git throws before any mutant ran', async () => {
    const end = await runAgain({
      commit: BUILT,
      broken: { call: 'since', throws: true },
      proposed: [multiplies, mutantEdit({ tests: [] })],
    });
    assert.deepStrictEqual(editsOf(end), [
      ['export const add = (a, b) => a * b;', 'notJudged'],
      ['export const add = (a, b) => a - b;', 'notJudged'],
    ]);
  });

  it('records the same edit of another line or file on its own when git throws: regression test', async () => {
    const end = await runAgain({
      commit: BUILT,
      broken: { call: 'since', throws: true },
      proposed: [
        mutantEdit({ line: 2, tests: [] }),
        mutantEdit({ file: 'src/other.mjs', tests: [] }),
      ],
    });
    assert.deepStrictEqual(
      end.mutants?.map(({ file, line, verdict }) => [file, line, verdict.kind]).sort(),
      [
        ['src/add.mjs', 1, 'notJudged'],
        ['src/add.mjs', 2, 'notJudged'],
        ['src/other.mjs', 1, 'notJudged'],
      ],
    );
  });

  it('judges one after main gained more than 16 MiB of binary files since it was found', async () => {
    const end = await runAgain({
      commit: BUILT,
      found: [ADD],
      now: [ONE, ADD],
      sinceParts: { ...largeBinaries(), 'src/add.mjs': onePrepended },
    });
    assert.deepStrictEqual(verdictsOf(end), [[2, 'survived']]);
  });

  it('records nothing of one whose line was taken out of a file the batch no longer changes', async () => {
    const two = 'export const two = 2;';
    const other = added('src/other.mjs', two);
    const end = await runAgain({
      commit: BUILT,
      found: [ADD],
      now: [],
      batch: '',
      others: { 'src/other.mjs': [two] },
      sinceParts: { 'src/add.mjs': sumRemoved, 'src/other.mjs': other },
    });
    assert.deepStrictEqual(verdictsOf(end), []);
  });

  it('keeps one whose line moved to another file the batch changes', async () => {
    const end = await runAgain({
      commit: BUILT,
      found: [ADD],
      now: [ONE],
      others: { 'src/other.mjs': [ADD] },
      sinceParts: { 'src/add.mjs': sumRemoved, 'src/other.mjs': added('src/other.mjs', ADD) },
    });
    assert.match(whyOf(end), /the survivor's edit cannot be applied again/);
  });

  it('judges one on the line it is on now, when a copy of the line took its old number', async () => {
    const end = await runAgain({
      commit: BUILT,
      found: [ADD],
      now: [ADD, ADD],
      since: diffOf('src/add.mjs', '@@ -0,0 +1 @@', `+${ADD}`),
    });
    assert.deepStrictEqual(verdictsOf(end), [[2, 'survived']]);
  });

  it('does not merge one with the same edit on the same line number of another file', async () => {
    const end = await runAgain({
      others: { 'src/other.mjs': [ADD] },
      proposed: [mutantEdit({ file: 'src/other.mjs', tests: [] })],
    });
    assert.deepStrictEqual(end.mutants?.map(({ file, verdict }) => [file, verdict.kind]).sort(), [
      ['src/add.mjs', 'survived'],
      ['src/other.mjs', 'notCovered'],
    ]);
  });

  it('does not merge one whose edit does not apply with a mutant that applies none either', async () => {
    const unapplied = mutantEdit({
      original: 'export const gone = 1;',
      replacement: 'export const gone = 2;',
      description: 'gone is two',
      tests: [],
    });
    // The record holds the line with its runs of spaces squeezed.
    const end = await runAgain({
      found: ['export const add = (a, b)  =>  a + b;'],
      proposed: [unapplied],
    });
    assert.deepStrictEqual(
      end.mutants?.map(({ description, verdict }) => [description, verdict.kind]).sort(),
      [
        ['add subtracts', 'notJudged'],
        ['gone is two', 'invalid'],
      ],
    );
  });
});

describe('where a findings round goes past a skipped step', () => {
  const recipe = (when: string) =>
    fakeRecipe({
      steps: ['gauge', 'implement', 'mutants'],
      routes: { mutants: { findings: 'gauge' } },
      skips: { gauge: when },
    });
  const batch = {
    skipped: new Set(['gauge']),
    steps: new Map([['implement', {}]]),
  } as unknown as Batch;

  it('is the step that ran when test-first is off', () => {
    assert.equal(ranPastTestFirst(recipe('recipe.testFirst'), batch, 'mutants'), 'implement');
  });

  it('is none when the step was skipped for another reason', () => {
    assert.equal(ranPastTestFirst(recipe('watch.needed'), batch, 'mutants'), undefined);
  });
});
