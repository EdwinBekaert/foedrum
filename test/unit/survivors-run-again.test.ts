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
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';
import { survivedAdd } from '../helpers/survivor-claims.ts';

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
}

/** The second Brett attempt, which proposes nothing, over a first one marked to be run again. */
const runAgain = async ({
  survivors = [survivedAdd],
  found = [ADD],
  now = found,
  commit = HEAD,
  since = '',
  broken,
}: Setup): Promise<AttemptEnd> => {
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
  const tree: CommitTree = async (_at, use, options = {}) => {
    options.edit?.rewrite(lines(...now));
    return use(join('/scratch', '1'));
  };
  const wrapped = mutated({
    runner: {
      start: () => ({
        ended: Promise.resolve<AttemptEnd>({
          ending: { kind: 'succeeded', output: { status: 'done', summary: 'None', mutants: [] } },
        }),
        stop: () => {},
      }),
      progress: () => undefined,
    },
    state: () => state,
    mutates: () => true,
    git: async (_cwd, args) => {
      if (args.includes('diff')) {
        // The change since the survivors were found ends at this attempt's commit, as the batch's
        // own change does, and starts where they were found.
        if (!args.join(' ').includes(`${HEAD} ${BUILT}`)) {
          return gitOk(added('src/add.mjs', ...now));
        }
        if (broken?.throws) throw new Error('git could not start');
        return broken?.call === 'since' ? failed : gitOk(since);
      }
      if (args.includes('-t')) return gitOk('blob\n');
      if (!args.includes('cat-file')) return failed;
      const then = commit !== HEAD && args.at(-1)?.startsWith(`${HEAD}:`);
      if (then && broken?.call === 'blob') return failed;
      return gitOk(lines(...(then ? found : now)));
    },
    clone: () => CLONE,
    testMap: async () => brettMap,
    tree: () => tree,
    testRun: async (_where, _modules, _deadline, _signal, scope) =>
      passingRun.kind === 'ran' && scope?.files !== undefined
        ? { ...passingRun, files: scope.files }
        : passingRun,
    platform: 'linux',
    clock: () => new Date(T0),
  });
  return wrapped.start({
    ref: NEXT,
    limits: { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking: true },
  }).ended;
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
