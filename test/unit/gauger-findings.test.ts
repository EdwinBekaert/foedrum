// Which fixes of a findings stop are about a test file the batch's Gauger committed, read from its
// commits and the test map: how a finding's file is compared with git's path, and when
// the batch has no Gauger to read. Git answers from a fake that starts nothing.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readTestMap } from '../../src/checks/test-map.ts';
import { type GaugerSources, gaugerFixes } from '../../src/cli/gauger-findings.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { gitOnHistory, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  at,
  onTest,
  stopAfterGauger,
  stopWithOpenFindings,
  testMapText,
} from '../helpers/gauger-answer-stop.ts';

const from = '1'.repeat(40);
const tip = '2'.repeat(40);
const committed = 'spec/poll.spec.ts';
const diff = `diff --git a/${committed} b/${committed}\nnew file mode 100644\n--- /dev/null\n+++ b/${committed}\n@@ -0,0 +1 @@\n+x\n`;
const map = readTestMap(testMapText('spec/**'));

const withGauger = fakeRecipe({
  steps: ['gauge', 'implement', 'taste'],
  proven: 'gauge',
  pullRequests: [],
});
const withoutGauger = fakeRecipe({ steps: ['implement', 'taste'], pullRequests: [] });

/** The finding of the stop about `file`, none when it names none. */
const about = (file?: string): OpenFinding => {
  const { file: _, ...rest } = onTest;
  return file === undefined ? rest : { ...rest, file };
};

describe('which fixes are about a test file the Gauger committed (ADR 0506)', () => {
  let reads: string[];
  const sources = (over: Partial<GaugerSources> = {}): GaugerSources => ({
    git: async (_cwd, args): Promise<GitResult> => {
      reads.push(args.join(' '));
      const ok = args.includes('diff') && args.includes(from) && args.includes(tip);
      return ok
        ? { code: 0, stdout: diff, stderr: '' }
        : { code: 128, stdout: '', stderr: 'no such thing' };
    },
    recipes: fakeRecipes({ stout: withGauger }),
    clone: () => '/clones/api',
    testMap: () => async () => map,
    platform: 'linux',
    ...over,
  });
  const stateOf = (events: readonly Event[]) => fold(events);
  const stop = () => stateOf(stopAfterGauger({ from, tip }));
  const fixed = (
    open: readonly OpenFinding[],
    fix: readonly number[],
    over: Partial<GaugerSources> = {},
    state = stop(),
  ) => gaugerFixes(state, 'b1', open, fix, sources(over));

  const open = [
    about(committed),
    about(`.\\spec\\poll.spec.ts`),
    about('./spec/poll.spec.ts'),
    about('SPEC/POLL.spec.ts'),
    about('spec/older.spec.ts'),
    about(),
  ];
  const all = [1, 2, 3, 4, 5, 6];

  it('marks the findings whose file git names, however its slashes and leading ./ are written', async () => {
    reads = [];
    assert.deepStrictEqual(await fixed(open, all), [1, 2, 3]);
  });

  it('marks a finding written in another case where the file system folds case, and not where it does not', async () => {
    reads = [];
    assert.deepStrictEqual(await fixed(open, all, { platform: 'win32' }), [1, 2, 3, 4]);
    assert.deepStrictEqual(await fixed(open, all, { platform: 'darwin' }), [1, 2, 3, 4]);
    assert.deepStrictEqual(await fixed(open, all, { platform: 'linux' }), [1, 2, 3]);
  });

  it('marks only the numbers it is given', async () => {
    reads = [];
    assert.deepStrictEqual(await fixed(open, [2, 5]), [2]);
  });

  it('reads the Gauger from a recipe the batch left, when its recipe now has none', async () => {
    reads = [];
    const [ordered, chosen, scheduled, started, finished, ...rest] = stopAfterGauger({ from, tip });
    assert.ok(ordered && chosen && scheduled && started && finished);
    const left = recipeChosenBy.label({
      batchId: 'b1',
      recipe: 'ale',
      reason: 'a person chose it',
      source: 'label',
    });
    const state = stateOf([ordered, chosen, scheduled, started, finished, left, ...rest]);
    const recipes = fakeRecipes({ stout: withGauger, ale: withoutGauger });
    assert.deepStrictEqual(await fixed(open, all, { recipes }, state), [1, 2, 3]);
  });

  it('marks none when the recipes of the batch have no Gauger, and reads no git', async () => {
    reads = [];
    const recipes = fakeRecipes({ stout: withoutGauger });
    assert.deepStrictEqual(await fixed(open, all, { recipes }), []);
    assert.deepStrictEqual(reads, []);
  });

  it('marks none when the Brewery has no recipe of the batch any more', async () => {
    reads = [];
    assert.deepStrictEqual(await fixed(open, all, { recipes: fakeRecipes({}) }), []);
    assert.deepStrictEqual(reads, []);
  });

  it("marks a finding about a test file of any round of the Gauger, and none about the Cellarman's code between them", async () => {
    reads = [];
    const secondFrom = '4'.repeat(40);
    const secondTip = '5'.repeat(40);
    const secondFile = 'spec/second.spec.ts';
    const added = (file: string) =>
      `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+x\n`;
    const answers: Record<string, string> = {
      [`${from}..${tip}`]: added(committed),
      [`${secondFrom}..${secondTip}`]: added(secondFile),
      [`${from}..${secondTip}`]:
        added(committed) + added(secondFile) + added('spec/cellarman.spec.ts'),
    };
    const [ordered, chosen, scheduled, started, finished, ...rest] = stopAfterGauger({ from, tip });
    assert.ok(ordered && chosen && scheduled && started && finished);
    // Round 2, sent back by the Cellarman's findings route, started where the Cellarman's code ended.
    const round = { batchId: 'b1', stepId: 'gauge', attempt: 2 };
    const state = stateOf([
      ordered,
      chosen,
      scheduled,
      started,
      finished,
      eventBuilders['step.scheduled']({
        ...round,
        deadlineAt: at,
        route: { from: 'implement', why: 'findings' },
      }),
      eventBuilders['step.started']({
        at,
        ...round,
        worktree: {
          repo: 'acme/api',
          path: '/w/gauge2',
          branch: 'foedrum/b1/gauge/2',
          commit: secondFrom,
        },
      }),
      eventBuilders['step.finished']({
        at,
        ...round,
        outcome: { kind: 'succeeded', output: null },
        tip: secondTip,
      }),
      ...rest,
    ]);
    const git: GaugerSources['git'] = async (_cwd, args) => {
      reads.push(args.join(' '));
      const answer = args.includes('diff') ? answers[`${args.at(-3)}..${args.at(-2)}`] : undefined;
      return answer === undefined
        ? { code: 128, stdout: '', stderr: 'no such thing' }
        : { code: 0, stdout: answer, stderr: '' };
    };
    const files = [
      about(committed),
      about(secondFile),
      about('spec/cellarman.spec.ts'),
      about('spec/older.spec.ts'),
    ];
    assert.deepStrictEqual(await fixed(files, [1, 2, 3, 4], { git }, state), [1, 2]);
    const asked = reads.filter((read) => read.includes(' diff '));
    assert.equal(asked.length, 2);
    assert.ok(asked.every((read) => !read.includes(`${from} ${secondTip}`)));
  });

  describe('after a rewind of the batch to the Taster at the Gauger’s tip', () => {
    const rewound = () =>
      stateOf([
        ...stopAfterGauger({ from, tip }),
        eventBuilders['batch.rewound']({
          batchId: 'b1',
          toStepId: 'taste',
          by: 'maintainer',
          via: 'terminal',
          shas: { 'acme/api': tip },
        }),
      ]);
    /** The sources with git answering ancestry from `history`: a commit it lacks fails git. */
    const placing = (history: Parents): Partial<GaugerSources> => ({
      git: gitOnHistory(history, sources().git).git,
    });

    it('marks the findings about the Gauger’s test files once git places its round before the rewind: regression test', async () => {
      reads = [];
      assert.deepStrictEqual(
        await fixed(open, all, placing(lineOf(from, tip)), rewound()),
        [1, 2, 3],
      );
    });

    it('marks none when git cannot place the Gauger’s round before the rewind', async () => {
      reads = [];
      // The history lacks the start of the round, so `merge-base` fails for it.
      assert.deepStrictEqual(await fixed(open, all, placing(lineOf(tip)), rewound()), []);
    });
  });

  it('marks none when the batch’s Gauger has not succeeded, and reads no git', async () => {
    reads = [];
    assert.deepStrictEqual(await fixed(open, all, {}, stateOf(stopWithOpenFindings())), []);
    assert.deepStrictEqual(reads, []);
  });

  it('marks none when its repository has no clone, and reads no git', async () => {
    reads = [];
    assert.deepStrictEqual(await fixed(open, all, { clone: () => undefined }), []);
    assert.deepStrictEqual(reads, []);
  });
});
