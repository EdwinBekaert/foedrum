// Brett: a default brewer that proposes a few mutants of a batch's change as one-line edits in its
// out doc, read-only. The engine checks them (src/checks/mutants.ts). Played on fakes: no model.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { MOST_MUTANTS, MutantsOutDoc, mutantsOf } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { mutantEdit } from '../helpers/mutant-edit.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

// A Brewery with no files of its own: Brett and the Cellarman come from Foedrum's defaults.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const room: BreweryFiles = {
  ...noFiles,
  recipes: [
    {
      path: 'recipes/amber.jsonc',
      text: recipeText(
        'amber',
        [
          brewerStep('implement', 'cellarman'),
          brewerStep('mutate', 'brett'),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
};
const valid = (result: LoadedRecipes) => {
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const start = 'c'.repeat(40);

const edit = (line: number) =>
  mutantEdit({
    file: 'src/rate.ts',
    line,
    original: 'if (amount > limit) {',
    replacement: 'if (amount >= limit) {',
    description: 'The top rate starts at the limit',
    tests: ['test/rate.test.ts'],
  });

describe('the default Brett (defaults/brewers/brett.md)', () => {
  it('the default brett brewer loads with the mutants out doc schema', () => {
    const found = valid(loadRecipes(room)).brewers.find('amber', 'mutate');
    assert.ok(found !== undefined, 'the recipe has no mutate step');
    const { brewer } = found;
    assert.equal(brewer.name, 'brett');
    assert.equal(brewer.output.schema, 'mutants');
    assert.equal(brewer.produces, 'report');
    assert.equal(brewer.access, 'read');
    assert.equal(attemptLimits({ brewer }).outDoc.schema, MutantsOutDoc);
    // It is told the shape and the limit.
    assert.match(found.instructions, /at most 5 mutants/);
  });

  it('tells Brett to read each file left out at HEAD, and to say in its out doc which it judged without the removed lines', () => {
    const found = valid(loadRecipes(room)).brewers.find('amber', 'mutate');
    assert.ok(found !== undefined, 'the recipe has no mutate step');
    assert.match(found.instructions, /read each[^.]*\bat HEAD\b/i);
    assert.match(
      found.instructions,
      /(out doc|\bbody\b)[^.]*without the lines the change removed|without the lines the change removed[^.]*(out doc|\bbody\b)/,
    );
    assert.doesNotMatch(found.instructions, /read the rest in the changed files/);
  });

  it('the mutants out doc refuses more than five mutants', () => {
    const doc = (count: number) => ({
      status: 'done',
      summary: 'Mutants of the rate change',
      mutants: Array.from({ length: count }, (_, at) => edit(at + 1)),
    });
    assert.equal(MOST_MUTANTS, 5);
    assert.ok(MutantsOutDoc.safeParse(doc(5)).success);
    assert.equal(MutantsOutDoc.safeParse(doc(6)).success, false);
    // A done with none is valid: there was nothing worth mutating.
    assert.ok(MutantsOutDoc.safeParse(doc(0)).success);
  });

  describe('the test files a mutant names (ADR 0489)', () => {
    const docOf = (mutant: Record<string, unknown>) => ({
      status: 'done',
      summary: 'Mutants of the rate change',
      mutants: [mutant],
    });

    it('a mutant names its test files in a list, which may be empty', () => {
      const named = MutantsOutDoc.safeParse(
        docOf({ ...edit(1), tests: ['test/rate.test.ts', 'test/top.test.ts'] }),
      );
      assert.ok(named.success, JSON.stringify(named.error?.issues));
      assert.deepStrictEqual(
        mutantsOf(named.data)?.map((each) => 'tests' in each && each.tests),
        [['test/rate.test.ts', 'test/top.test.ts']],
      );
      assert.ok(MutantsOutDoc.safeParse(docOf({ ...edit(1), tests: [] })).success);
    });

    /** The paths of the issues the schema finds in `doc`, as dotted text; none when it is valid. */
    const issuePaths = (doc: unknown): string[] => {
      const read = MutantsOutDoc.safeParse(doc);
      return read.success ? [] : read.error.issues.map((issue) => issue.path.join('.'));
    };
    const atTests = (path: string) => /^mutants\.0\.tests(\.|$)/.test(path);

    it('a mutant without its tests list, or with one that is no list of paths, is refused', () => {
      const { tests: _tests, ...without } = edit(1);
      // The same mutant with its list is accepted, so the refusals below are about the list.
      assert.deepStrictEqual(issuePaths(docOf(edit(1))), []);
      const missing = issuePaths(docOf(without));
      assert.ok(missing.length > 0 && missing.every(atTests), `issues at ${missing}`);
      for (const tests of ['test/rate.test.ts', [1], [''], [['test/rate.test.ts']], null]) {
        const refused = issuePaths(docOf({ ...edit(1), tests }));
        assert.ok(
          refused.length > 0 && refused.every(atTests),
          `${JSON.stringify(tests)}: issues at ${refused}`,
        );
      }
    });

    it('a mutant names at most ten test files, each of at most a thousand characters', () => {
      const files = (count: number) =>
        Array.from({ length: count }, (_, at) => `test/${at}.test.ts`);
      assert.ok(MutantsOutDoc.safeParse(docOf({ ...edit(1), tests: files(10) })).success);
      const eleven = issuePaths(docOf({ ...edit(1), tests: files(11) }));
      assert.ok(eleven.length > 0 && eleven.every(atTests), `issues at ${eleven}`);
      const longest = `test/${'a'.repeat(1_000 - 'test/'.length)}`;
      assert.ok(MutantsOutDoc.safeParse(docOf({ ...edit(1), tests: [longest] })).success);
      const tooLong = issuePaths(docOf({ ...edit(1), tests: [`${longest}a`] }));
      assert.ok(tooLong.length > 0 && tooLong.every(atTests), `issues at ${tooLong}`);
    });

    it("Brett's prompt asks for the tests in the mutants' list, not in its body", () => {
      const found = valid(loadRecipes(room)).brewers.find('amber', 'mutate');
      assert.ok(found !== undefined, 'the recipe has no mutate step');
      assert.match(found.instructions, /`tests`/);
      assert.match(found.instructions, /at most 10 test files/);
    });
  });

  it("holds the change the engine read with git in a Brett step's prompt", async () => {
    const ref = { batchId: '12-1', stepId: 'mutate', attempt: 1 };
    const worktree = (name: string, commit: string) => ({
      repo: 'acme/api',
      path: join('/work', name),
      branch: `foedrum/12-1/${name}`,
      commit,
    });
    const implement = { batchId: '12-1', stepId: 'implement', attempt: 1 };
    const deadlineAt = '2026-10-24T13:00:00.000Z';
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: deadlineAt,
      }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...implement, deadlineAt }),
      eventBuilders['step.started']({ ...implement, worktree: worktree('implement-1', start) }),
      eventBuilders['step.finished']({
        ...implement,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
      }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      eventBuilders['step.started']({
        ...ref,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-70867728950e',
          agent: 'claude_sub',
          worktree: join('/work', 'mutate-1'),
        },
        worktree: worktree('mutate-1', 'b'.repeat(40)),
      }),
    ];
    const git: Git = async (_cwd, args) => ({
      code: 0,
      stdout: args[0] === 'log' ? 'f00dfee Add the top rate\n' : 'diff --git a/src/rate.ts\n',
      stderr: '',
    });
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: valid(loadRecipes(room)).brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Add a top rate.',
      orderComments: async () => [],
      git,
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    });
    const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
    assert.ok(
      prompt.includes(`source="the change since commit ${start}" name="change">\nThe commits`),
      'the prompt does not hold the change as an input',
    );
    assert.match(prompt, /f00dfee Add the top rate/);
  });
});
