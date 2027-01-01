// Infection check and the Microbiologist, Foedrum's default recipe and brewers for a bug report
// nobody has confirmed: a claimed report is validated, a red test proves the bug, the smallest fix
// follows in the same batch, and the pull request closes the report. Its steps are the recipe's
// own; the verdict stop and the Cellarman's second tests input are what this order adds.
// Pure: the default recipes under the fake brewer runner, no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { routeInput, routeOf } from '../../src/brewers/attempt-routes.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import type { PromptInput } from '../../src/brewers/prompt.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { verdictAt } from '../../src/engine/stuck-text.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { createBrewing, defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type Behaviour, behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';

// A Brewery with no recipes/, brewers/ or lenses/ of its own, so only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const valid = (result: LoadedRecipes): Extract<LoadedRecipes, { valid: true }> => {
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};
const recipeOf = (name = 'infection-check') =>
  valid(loadRecipes(noFiles)).recipes.find(name) ?? assert.fail(`no recipe ${name}`);
const stepOf = (id: string, name = 'infection-check') =>
  valid(loadRecipes(noFiles)).brewers.find(name, id) ?? assert.fail(`no step ${name}/${id}`);

/** Every step a confirmed bug passes, in the recipe's order: the Blender runs only when sent. */
const CONFIRMED = [
  'survey',
  'survey-check',
  'map',
  'validate',
  'triage',
  'red',
  'taste-tests',
  'implement',
  'fine',
  'green',
  'docs',
  'correctness',
  'acceptance',
  'security',
  'design-conformance',
  'open-pull-request',
];

describe('the default recipe infection-check: its steps and routes', () => {
  it('is a recipe of type brew whose steps are the order lists, the Gauger left out', () => {
    const recipe = recipeOf();
    assert.equal(recipe.type, 'brew');
    assert.equal(recipe.firstStep, 'survey');
    assert.deepEqual(recipe.steps, [
      'survey',
      'survey-check',
      'map',
      'validate',
      'triage',
      'red',
      'taste-tests',
      'implement',
      'fine',
      'blend',
      'green',
      'docs',
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
      'open-pull-request',
    ]);
    assert.equal(recipe.has('gauge'), false);
  });

  it('chooses a verdict at validate and nowhere else, and chooses no recipe or proposals', () => {
    const recipe = recipeOf();
    assert.deepEqual(
      recipe.steps.filter((id) => recipe.choosesVerdict(id)),
      ['validate'],
    );
    assert.deepEqual(
      recipe.steps.filter((id) => recipe.choosesRecipe(id) || recipe.choosesProposals(id)),
      [],
    );
  });

  it("sends triage's findings back to validate, for one round", () => {
    const recipe = recipeOf();
    assert.equal(recipe.routesTo('triage', 'findings'), 'validate');
    assert.equal(recipe.maxRounds('triage', 'findings'), 1);
  });

  it('proves the red test of triage, and sends a refused proof back to triage once', () => {
    const recipe = recipeOf();
    assert.equal(recipe.check('red'), true);
    assert.equal(recipe.proven('triage'), true);
    assert.equal(recipe.routesTo('red', 'failed'), 'triage');
    assert.equal(recipe.maxRounds('red', 'failed'), 1);
  });

  it("sends the Taster of the tests back to triage, where nip's goes back to the Gauger", () => {
    assert.equal(recipeOf().routesTo('taste-tests', 'findings'), 'triage');
  });

  it("builds with nip's four Tasters side by side, every finding back to implement", () => {
    const recipe = recipeOf();
    const tasters = ['correctness', 'acceptance', 'security', 'design-conformance'];
    assert.deepEqual(recipe.children('taste'), tasters);
    for (const taster of tasters) {
      assert.equal(recipe.routesTo(taster, 'findings'), 'implement', taster);
    }
    assert.deepEqual(
      tasters.filter((taster) => recipe.everyRound(taster)),
      ['correctness'],
    );
  });

  it('sends a failed green check back to implement, and a conflict to the Blender', () => {
    const recipe = recipeOf();
    assert.equal(recipe.action('open-pull-request'), 'openPullRequest');
    assert.equal(recipe.routesTo('green', 'failed'), 'implement');
    assert.equal(recipe.routesTo('green', 'conflict'), 'blend');
  });

  it('sends a test the Cellarman finds wrong back to triage, and bounds each round back', () => {
    const recipe = recipeOf();
    assert.equal(recipe.routesTo('implement', 'findings'), 'triage');
    assert.equal(recipe.maxRounds('implement', 'findings'), 3);
    assert.equal(recipe.maxRounds('taste-tests', 'findings'), 2);
    assert.equal(recipe.maxRounds('correctness', 'findings'), 3);
  });

  it('has no Microbiologist step in pint, which stays as it is: regression test', () => {
    const pint = recipeOf('pint');
    assert.equal(pint.has('validate'), false);
    assert.equal(pint.has('triage'), false);
    assert.equal(pint.has('gauge'), true);
  });
});

describe("the Microbiologist's two brewers", () => {
  it('validates read-only, on strong at moderate effort, with the infection verdict as its out doc', () => {
    const { brewer } = stepOf('validate');
    assert.equal(brewer.name, 'microbiologist-validate');
    assert.equal(brewer.model, 'strong');
    assert.equal(brewer.effort, 'moderate');
    assert.equal(brewer.access, 'read');
    assert.equal(brewer.produces, 'report');
    assert.equal(brewer.output.schema, 'infectionVerdict');
    assert.deepEqual(brewer.tools?.allow, ['read', 'search', 'find', `edit(${brewer.output.doc})`]);
  });

  it("reads the order and the Maltster's map", () => {
    const { brewer } = stepOf('validate');
    assert.deepEqual(
      brewer.inputs
        .filter(({ from }) => from === 'order' || from === 'step:map')
        .map(({ from }) => from),
      ['order', 'step:map'],
    );
  });

  it('names the four verdicts it ends with, a duplicate of an older order, and the round back from triage', () => {
    const { instructions } = stepOf('validate');
    for (const verdict of ['not_a_bug', 'fixed_on_main', 'duplicate', 'not_reproducible']) {
      assert.ok(instructions.includes(verdict), verdict);
    }
    assert.match(instructions, /older/);
    assert.match(instructions, /newer/);
    assert.match(instructions, /`triage`/);
  });

  it("reads the Brewery's other orders and the open pull requests of the order's repository (#1733)", () => {
    const { brewer } = stepOf('validate');
    const asked = (from: string) =>
      brewer.inputs.filter((input) => input.from === from).map(({ name }) => name);
    assert.deepEqual(asked('orders'), ['orders']);
    assert.deepEqual(asked('open-pull-requests'), ['openPullRequests']);
  });

  it('answers duplicate only for an older order of {orders}, naming it in its evidence, or says it could not check', () => {
    const { instructions } = stepOf('validate');
    const line =
      instructions.split('\n').find((text) => text.startsWith('- `duplicate`')) ??
      assert.fail('no duplicate verdict line');
    assert.match(line, /\{orders\}/);
    assert.match(line, /older/i);
    assert.match(line, /evidence/i);
    assert.match(line, /could not check/i);
  });

  it('judges a report fixed in an open pull request from {openPullRequests} and not as fixed on main (#1733)', () => {
    const { instructions } = stepOf('validate');
    assert.match(instructions, /\{openPullRequests\}/);
    const line =
      instructions.split('\n').find((text) => /\{openPullRequests\}/.test(text)) ??
      assert.fail('no line about {openPullRequests}');
    assert.match(line, /open pull request/i);
    assert.match(line, /fixed/i);
  });

  it('reproduces on strong at moderate effort, writing tests as the Gauger does', () => {
    const { brewer } = stepOf('triage');
    assert.equal(brewer.name, 'microbiologist-reproduce');
    assert.equal(brewer.model, 'strong');
    assert.equal(brewer.effort, 'moderate');
    assert.equal(brewer.access, 'write');
    assert.equal(brewer.produces, 'commits');
    assert.equal(brewer.output.schema, 'gauge');
    assert.ok(brewer.guards.includes('requiresCommits'), JSON.stringify(brewer.guards));
    assert.ok(brewer.inputs.some(({ from }) => from === 'order'));
    assert.ok(brewer.inputs.some(({ from }) => from === 'step:map'));
  });

  it('names the root cause, and ends blocked with findings when no test fails', () => {
    const { instructions } = stepOf('triage');
    assert.match(instructions, /root cause/i);
    assert.match(instructions, /"blockerKind": "findings"/);
    assert.match(instructions, /tried/i);
  });
});

describe("the reproducing Microbiologist reads the validating one's out doc", () => {
  const at = '2026-11-11T12:00:00.000Z';
  const ref = { batchId: '12-1', stepId: 'validate' };
  const worktree = {
    repo: 'acme/api',
    path: '/work/validate',
    branch: 'foedrum/validate',
    commit: 'a'.repeat(40),
  };
  /** What `triage` is given of `validate`, whose one attempt ended with `outcome`. */
  const planned = (outcome: StepOutcome) => {
    const batch =
      fold([
        eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, at, worktree }),
        eventBuilders['step.finished']({ ...ref, at, outcome }),
      ]).batches.get('12-1') ?? assert.fail('no batch');
    const recipe = recipeOf();
    return inputsOf({
      inputs: stepOf('triage').brewer.inputs.filter(({ from }) => from === 'step:validate'),
      batch,
      stepBrewer: (id) => stepOf(id),
      worktree: 'worktree',
      recipeHas: (id) => recipe.has(id),
    });
  };

  it('is given it once validate ended done, and its prompt names the input', () => {
    assert.deepEqual(planned({ kind: 'succeeded', output: null }), [
      {
        name: 'validated',
        source: { kind: 'out-doc', step: 'validate' },
        read: { kind: 'file', path: join(worktree.path, 'validate.md'), root: worktree.path },
      },
    ]);
    assert.match(stepOf('triage').instructions, /\{validated\}/);
  });

  it('is given none when validate ended at a verdict a person answers with brew: regression test', () => {
    const question = {
      q: 'Close the report as a duplicate, or brew it anyway?',
      options: ['close', 'brew'],
      recommended: 'close',
      whyBlocking: 'Closing comments on the report in public',
      verdict: 'duplicate' as const,
      evidence: ['The older order #9 says the same'],
    };
    assert.deepEqual(planned({ kind: 'needs_input', questions: [question] }), []);
  });
});

describe('an order that groups several reports (ADR 2228)', () => {
  const triagedBatch = () => {
    const at = '2026-11-11T12:00:00.000Z';
    const ref = { batchId: '12-1', stepId: 'triage' };
    const worktree = {
      repo: 'acme/api',
      path: '/work/triage',
      branch: 'foedrum/triage',
      commit: 'a'.repeat(40),
    };
    return (
      fold([
        eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, at, worktree }),
        eventBuilders['step.finished']({
          ...ref,
          at,
          outcome: { kind: 'succeeded', output: null },
        }),
      ]).batches.get('12-1') ?? assert.fail('no batch')
    );
  };
  const said = (step: string) => stepOf(step).instructions;

  it('has validate judge each report on its own, and stop at a verdict only when none stands', () => {
    assert.match(said('validate'), /## When the order groups several reports/);
    assert.match(said('validate'), /Judge each report on its own/);
    assert.match(said('validate'), /only when none of them stands/);
  });

  it('has triage prove each report that stands, and end blocked only when no report has a failing test', () => {
    assert.match(said('triage'), /## When the order groups several reports/);
    assert.match(said('triage'), /only when no report has a failing test/);
  });

  // Foedrum closes every grouped report once the work merged, a wrong one too.
  it('has both name a report left out in assumptions, which the status comment shows a person', () => {
    for (const step of ['validate', 'triage']) {
      assert.match(said(step), /in `assumptions`[^.]*`foedrum:grouped`/, step);
    }
  });

  // The person answers for the whole ticket, and `triage` still reads the run that left a report out.
  it('has validate, asked again by triage, say which reports a brew answer leaves out, and triage keep them out', () => {
    const again = said('validate').split('## When `triage` sent the batch back')[1] ?? '';
    assert.match(again, /left out before[^.]*`evidence`[^.]*`whyBlocking`[^.]*`brew`/);
    // Validate does not read its own earlier out doc: triage's findings tell it.
    const none = said('triage').split('## When no test fails')[1] ?? '';
    assert.match(none, /name each report \{validated\} left out/);
    assert.match(said('triage'), /stays out when a person answered `brew`/);
  });

  it('has both take the reports from the line Foedrum wrote, never from a heading in a report', () => {
    for (const step of ['validate', 'triage']) assert.match(said(step), /takes over/, step);
  });

  it('has the Cellarman leave such a report unfixed and name it in the pull request', () => {
    assert.match(said('implement'), /left out is not yours to fix: name it in `howItWorks`/);
  });

  // A dismissal whose evidence the Taster cannot read is held wrong, which costs a round.
  it("gives each Taster triage's out doc, which the Cellarman quotes to dismiss a finding", () => {
    const pint = recipeOf('pint');
    for (const step of ['acceptance', 'correctness', 'security', 'design-conformance']) {
      const { brewer, instructions } = stepOf(step);
      const inputs = brewer.inputs.filter(({ from }) => from === 'step:triage');
      const planned = (recipeHas: (id: string) => boolean) =>
        inputsOf({
          inputs,
          batch: triagedBatch(),
          stepBrewer: (id) => stepOf(id),
          worktree: 'worktree',
          recipeHas,
        });
      const recipe = recipeOf();
      assert.deepEqual(
        planned((id) => recipe.has(id)),
        [
          {
            name: 'triage',
            source: { kind: 'out-doc', step: 'triage' },
            read: { kind: 'file', path: join('/work/triage', 'triage.md'), root: '/work/triage' },
          },
        ],
        step,
      );
      assert.deepEqual(
        planned((id) => pint.has(id)),
        [],
        step,
      );
      assert.match(instructions, /\{triage\}[^.]*left out/, step);
      assert.match(instructions, /its missing fix is no finding/, step);
    }
  });

  it('is offered for such an order by its guidance', () => {
    const offered = stepOf('innkeep', 'mash-in').choices ?? [];
    const found = offered.find(({ name }) => name === 'infection-check');
    assert.match(found?.guidance.bestUsed ?? '', /groups a few/);
  });
});

describe("the Cellarman reads the Microbiologist's out doc", () => {
  const triageInput = () => {
    const found = stepOf('implement').brewer.inputs.find(({ from }) => from === 'step:triage');
    return found ?? assert.fail('the Cellarman has no input from step:triage');
  };
  const batch = () => {
    const batchId = '12-1';
    const ordered = eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 12 },
      routeBy: '2026-11-11T12:00:00.000Z',
    });
    return fold([ordered]).batches.get(batchId) ?? assert.fail('no batch');
  };

  it('reads the tests of step:triage beside those of step:gauge, and calls them the specification', () => {
    const found = stepOf('implement');
    const input = triageInput();
    assert.ok(found.brewer.inputs.some(({ from }) => from === 'step:gauge'));
    assert.ok(found.instructions.includes(`{${input.name}}`), found.instructions);
    assert.match(found.instructions, /Microbiologist/);
    assert.match(found.instructions, /smallest/i);
  });

  it('names the Microbiologist as the writer of a wrong test and of the older tests it keeps', () => {
    const { instructions } = stepOf('implement');
    for (const start of ['- **A wrong test is a finding.**', '- **Keep the older tests.**']) {
      const line =
        instructions.split('\n').find((text) => text.startsWith(start)) ?? assert.fail(start);
      assert.match(line, /Microbiologist/, line);
      assert.match(line, /Gauger/, line);
    }
  });

  it('raises its version, whose prompt changed', () => {
    assert.ok(stepOf('implement').brewer.version > 34, String(stepOf('implement').brewer.version));
  });

  it('leaves the input out of pint, which has no triage step (ADR 0305)', () => {
    const pint = recipeOf('pint');
    const planned = inputsOf({
      inputs: [triageInput()],
      batch: batch(),
      stepBrewer: () => undefined,
      worktree: 'worktree',
      recipeHas: (id) => pint.has(id),
    });
    assert.deepEqual(planned, []);
  });

  it("plans triage's out doc as the input once triage succeeded, read where it ran", () => {
    const ref = { batchId: '12-1', stepId: 'triage' };
    const at = '2026-11-11T12:00:00.000Z';
    const triaged =
      fold([
        eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
        eventBuilders['step.started']({
          ...ref,
          at,
          worktree: {
            repo: 'acme/api',
            path: '/work/triage',
            branch: 'foedrum/triage',
            commit: 'a'.repeat(40),
          },
        }),
        eventBuilders['step.finished']({
          ...ref,
          at,
          outcome: { kind: 'succeeded', output: null },
        }),
      ]).batches.get('12-1') ?? assert.fail('no batch');
    const recipe = recipeOf();
    const planned = inputsOf({
      inputs: [triageInput()],
      batch: triaged,
      stepBrewer: (id) => stepOf(id),
      worktree: 'worktree',
      recipeHas: (id) => recipe.has(id),
    });
    assert.deepEqual(planned, [
      {
        name: 'triageTests',
        source: { kind: 'out-doc', step: 'triage' },
        read: {
          kind: 'file',
          path: join('/work/triage', stepOf('triage').brewer.output.doc),
          root: '/work/triage',
        },
      },
    ]);
  });

  it('leaves the input out in infection-check while its triage has not run yet', () => {
    const recipe = recipeOf();
    const planned = inputsOf({
      inputs: [triageInput()],
      batch: batch(),
      stepBrewer: (id) => stepOf(id),
      worktree: 'worktree',
      recipeHas: (id) => recipe.has(id),
    });
    assert.deepEqual(planned, []);
  });
});

describe('infection-check on the fake runner: a claimed report (ADR 1730)', () => {
  const BATCH = 'api-100';
  const evidence = ['src/engine/decide.ts:1919 refuses the input the report sends'];
  const asked = {
    q: 'Close the report as not a bug, or brew it anyway?',
    options: ['close', 'brew'],
    recommended: 'close',
    whyBlocking: 'Closing comments on the report in public, so a person decides',
  };
  const done = () => behave.succeed();
  /** What validate writes when the report does not stand: its verdict and evidence, and one question. */
  const stops = (verdict: string): Behaviour =>
    behave.writes(
      outDoc({
        status: 'needs_input',
        summary: 'The report does not stand',
        verdict,
        evidence,
        questions: [asked],
      }),
    );
  /** Every step of the recipe done once, `more` written over it. */
  const scripts = (more: Record<string, Behaviour[]> = {}): Record<string, Behaviour[]> => ({
    ...Object.fromEntries(CONFIRMED.map((id) => [id, [done()]])),
    ...more,
  });

  interface Run {
    brewing: ReturnType<typeof createBrewing>;
    /** What each attempt of validate was told about why it runs again, as it started. */
    told: (PromptInput | undefined)[];
    answer: (text: string) => Promise<void>;
    started: () => string[];
    batch: () => Batch;
  }

  /** The claimed report of acme/api#100 routed to infection-check by its label, played to `body`. */
  const brewed = async (
    script: Record<string, Behaviour[]>,
    body: (run: Run) => Promise<void>,
  ): Promise<void> => {
    const store = openSqliteEventStore(':memory:');
    try {
      const { brewers, recipes } = valid(loadRecipes(noFiles));
      const told: (PromptInput | undefined)[] = [];
      const brewing = createBrewing({
        store,
        runner: fakeBrewerRunner((attempt) => {
          const { stepId } = attempt.ref;
          if (stepId === 'validate') {
            const batch = fold(brewing.events()).batches.get(BATCH);
            assert.ok(batch !== undefined);
            const outDocOf = (id: string) => brewers.find('infection-check', id)?.brewer.output.doc;
            const route = routeOf(batch, attempt.ref, outDocOf);
            told.push(route === undefined ? undefined : routeInput(route));
          }
          return script[stepId]?.shift();
        }),
        recipes,
        clock: () => new Date('2026-10-21T12:00:00.000Z'),
        // Validate's out doc is read as the infection verdict, as the real attempt's is.
        limits: (stepId) => {
          const found = brewers.find('infection-check', stepId);
          return stepId === 'validate' && found !== undefined
            ? attemptLimits({ brewer: found.brewer })
            : defaultLimits;
        },
      });
      assert.ok(
        brewing.command({ kind: 'order', batchId: BATCH, order: { issue: 100, repo: 'acme/api' } }),
        brewing.refusals.join('\n'),
      );
      assert.ok(
        brewing.command({
          kind: 'route',
          batchId: BATCH,
          recipe: 'infection-check',
          reason: 'label',
          source: 'label',
        }),
        brewing.refusals.join('\n'),
      );
      await brewing.drive();
      const batch = () => {
        const found = fold(brewing.events()).batches.get(BATCH);
        assert.ok(found !== undefined, 'no batch');
        return found;
      };
      await body({
        brewing,
        told,
        batch,
        started: () =>
          brewing
            .events()
            .flatMap((event) => (event.type === 'step.started' ? [event.stepId] : [])),
        answer: async (text) => {
          assert.ok(
            brewing.command({
              kind: 'answer',
              batchId: BATCH,
              by: 'ann',
              via: 'comment',
              answers: [{ q: asked.q, answer: text }],
            }),
            brewing.refusals.join('\n'),
          );
          await brewing.drive();
        },
      });
    } finally {
      store.close();
    }
  };

  it('brews a confirmed bug through every step to its pull request, told nothing at validate', async () => {
    await brewed(scripts(), async ({ started, batch, told }) => {
      assert.deepEqual(started(), CONFIRMED);
      assert.notEqual(batch().lane.kind, 'stuck');
      assert.equal(batch().closed, undefined);
      assert.deepEqual(told, [undefined]);
    });
  });

  it('stops at validate with the verdict and its evidence, which a person answers close', async () => {
    const script = scripts({ validate: [stops('not_a_bug')] });
    await brewed(script, async ({ started, batch, answer }) => {
      const lane = batch().lane;
      assert.equal(lane.kind, 'stuck');
      const reason = lane.kind === 'stuck' ? lane.reason : undefined;
      assert.ok(reason?.kind === 'needs_input', JSON.stringify(reason));
      assert.equal(reason.stepId, 'validate');
      assert.equal(reason.choosesVerdict, true);
      assert.deepEqual(verdictAt(reason), { verdict: 'not_a_bug', evidence });
      assert.deepEqual(started(), ['survey', 'survey-check', 'map', 'validate']);

      await answer('close');
      assert.deepEqual(started(), ['survey', 'survey-check', 'map', 'validate']);
      assert.deepEqual(batch().lane, { kind: 'on_tap', pullRequests: [] });
      assert.deepEqual(batch().closed, {
        verdict: 'not_a_bug',
        evidence,
        by: 'ann',
        via: 'comment',
      });
    });
  });

  it('goes on to triage and the pull request when a person answers brew at the verdict stop', async () => {
    const script = scripts({ validate: [stops('fixed_on_main')] });
    await brewed(script, async ({ started, batch, answer }) => {
      await answer('brew');
      assert.deepEqual(started(), CONFIRMED);
      assert.notEqual(batch().lane.kind, 'stuck');
      assert.equal(batch().closed, undefined);
    });
  });

  it('sends a triage that finds no failing test back to validate, told why, and on to triage again', async () => {
    const script = scripts({
      validate: [done(), done()],
      triage: [behave.blocked('findings', 'No test fails on main as the report describes'), done()],
    });
    await brewed(script, async ({ started, batch, told }) => {
      // validate and triage, then validate again before triage and everything after it.
      assert.deepEqual(started(), [
        ...CONFIRMED.slice(0, 5),
        'validate',
        ...CONFIRMED.slice(CONFIRMED.indexOf('triage')),
      ]);
      assert.notEqual(batch().lane.kind, 'stuck');
      assert.equal(told.length, 2);
      assert.equal(told[0], undefined);
      assert.deepEqual(told[1]?.source, {
        kind: 'route',
        step: 'validate',
        from: 'triage',
        why: 'findings',
      });
    });
  });

  it('is Stuck at triage when it finds no failing test a second time, after one round back only', async () => {
    const blocked = () =>
      behave.blocked('findings', 'No test fails on main as the report describes');
    const script = scripts({ validate: [done(), done()], triage: [blocked(), blocked(), done()] });
    await brewed(script, async ({ started, batch }) => {
      assert.deepEqual(started(), [
        'survey',
        'survey-check',
        'map',
        'validate',
        'triage',
        'validate',
        'triage',
      ]);
      const lane = batch().lane;
      const reason = lane.kind === 'stuck' ? lane.reason : undefined;
      assert.deepEqual(
        reason?.kind === 'blocked'
          ? {
              stepId: reason.stepId,
              blockerKind: reason.blockerKind,
              rounds: reason.roundsOut?.rounds,
            }
          : reason,
        { stepId: 'triage', blockerKind: 'findings', rounds: 1 },
      );
    });
  });

  it('closes a report that validate, asked again after triage found nothing, calls not reproducible', async () => {
    const script = scripts({
      validate: [done(), stops('not_reproducible')],
      triage: [behave.blocked('findings', 'No test fails on main as the report describes')],
    });
    await brewed(script, async ({ started, batch, answer }) => {
      assert.deepEqual(started(), [
        'survey',
        'survey-check',
        'map',
        'validate',
        'triage',
        'validate',
      ]);
      await answer('close');
      assert.deepEqual(batch().lane, { kind: 'on_tap', pullRequests: [] });
      assert.deepEqual(batch().closed, {
        verdict: 'not_reproducible',
        evidence,
        by: 'ann',
        via: 'comment',
      });
    });
  });

  it('sends a red test that does not fail back to triage, once', async () => {
    const script = scripts({
      triage: [done(), done()],
      red: [behave.fail(false), done()],
    });
    await brewed(script, async ({ started, batch }) => {
      const first = CONFIRMED.indexOf('red');
      assert.deepEqual(started(), [
        ...CONFIRMED.slice(0, first + 1),
        'triage',
        ...CONFIRMED.slice(first),
      ]);
      assert.notEqual(batch().lane.kind, 'stuck');
    });
  });
});
