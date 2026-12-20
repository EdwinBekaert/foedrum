// Dry-hop and the Finer's polish: a default recipe for an order that keeps what the code
// does, so no test can fail before it. It loads with test-first off, polishes with a brewer free to
// change older test files, and hands the test-design Taster the polish's table of the checks it
// took away. Pure: the defaults as files, plain events, no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { PolishingOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(noFiles);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

describe('the dry-hop recipe (ADR 1510)', () => {
  it('maps, polishes, blends when sent, checks, tastes through three lenses and opens its pull request', () => {
    const { recipes } = loaded();
    assert.deepEqual(recipes.find('dry-hop')?.steps, [
      'map',
      'polish',
      'blend',
      'green',
      'acceptance',
      'test-design',
      'design-conformance',
      'open-pull-request',
    ]);
    assert.deepEqual(recipes.find('dry-hop')?.children('taste'), [
      'acceptance',
      'test-design',
      'design-conformance',
    ]);
  });

  it('loads with test-first off: no red proof, and not among the recipes that prove tests red', () => {
    const result = loaded();
    assert.ok(result.recipes.find('dry-hop') !== undefined, 'dry-hop is among the recipes');
    assert.equal(result.checks.redProof('dry-hop'), undefined);
    assert.ok(!result.testFirst.includes('dry-hop'), result.testFirst.join(', '));
    // Pint, beside it, still does (regression test of the list itself).
    assert.ok(result.testFirst.includes('pint'), result.testFirst.join(', '));
  });

  it('polishes with finer-polish, which commits, checks before it ends, and has no tests guard', () => {
    const polish = loaded().brewers.find('dry-hop', 'polish')?.brewer;
    assert.equal(polish?.name, 'finer-polish');
    assert.equal(polish.produces, 'commits');
    assert.equal(polish.output.schema, 'polishing');
    assert.equal(polish.checksBeforeEnd, true);
    assert.deepEqual([...polish.guards].sort(), ['requiresCommits', 'requiresOutDoc']);
  });

  it('gives the polish neither of what the tests guard needs to bind an attempt: testsUnchanged, and a red proof', () => {
    // The tests guard binds an attempt only when its brewer names testsUnchanged and its recipe
    // has a red proof whose tests to keep (driver-wiring's `protects`).
    const result = loaded();
    const polish = result.brewers.find('dry-hop', 'polish')?.brewer;
    assert.ok(polish !== undefined && !polish.guards.includes('testsUnchanged'));
    assert.equal(result.checks.redProof('dry-hop')?.of, undefined);
  });

  it('sends a failed check, every Taster finding and a failed pull request back to the polish', () => {
    const dryHop = loaded().recipes.find('dry-hop');
    assert.equal(dryHop?.routesTo('green', 'failed'), 'polish');
    assert.equal(dryHop.maxRounds('green', 'failed'), 2);
    for (const taster of ['acceptance', 'test-design', 'design-conformance']) {
      assert.equal(dryHop.routesTo(taster, 'findings'), 'polish', taster);
      assert.equal(dryHop.maxRounds(taster, 'findings'), 3, taster);
    }
    assert.equal(dryHop.routesTo('open-pull-request', 'pull_request'), 'polish');
    assert.equal(dryHop.maxRounds('open-pull-request', 'pull_request'), 2);
  });

  it('sends a conflict at green and on the open pull request to the Blender, three rounds each (ADR 1565)', () => {
    const result = loaded();
    const dryHop = result.recipes.find('dry-hop');
    assert.equal(dryHop?.routesTo('green', 'conflict'), 'blend');
    assert.equal(dryHop.maxRounds('green', 'conflict'), 3);
    assert.equal(dryHop.routesTo('open-pull-request', 'conflict'), 'blend');
    assert.equal(dryHop.maxRounds('open-pull-request', 'conflict'), 3);
    assert.equal(result.brewers.find('dry-hop', 'blend')?.brewer.name, 'blender');
  });

  it('has the test-design Taster, and only it, read the whole change again after every round back', () => {
    const dryHop = loaded().recipes.find('dry-hop');
    assert.equal(dryHop?.everyRound('test-design'), true);
    assert.equal(dryHop.everyRound('acceptance'), false);
    assert.equal(dryHop.everyRound('design-conformance'), false);
  });
});

describe("the Taster's polish input (ADR 1510)", () => {
  const worktree = join('/work', 'polish-1');
  /** Batch 30-1 with its polish step done, its out doc in its worktree. */
  const polished = () => {
    const ref = { batchId: '30-1', stepId: 'polish', attempt: 1 };
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '30-1',
        order: { issue: 30 },
        routeBy: '2026-12-06T13:00:00.000Z',
      }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-12-06T13:00:00.000Z' }),
      eventBuilders['step.started']({
        at: '2026-12-06T12:00:00.000Z',
        ...ref,
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/30-1/polish/1',
          commit: 'c'.repeat(40),
        },
      }),
      eventBuilders['step.finished']({
        at: '2026-12-06T12:30:00.000Z',
        ...ref,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Polished', assumptions: [] },
        },
      }),
    ];
    return fold(events).batches.get('30-1') ?? assert.fail('no batch 30-1');
  };
  const inputsFor = (recipe: string, step: string) => {
    const { brewers, recipes } = loaded();
    const found = brewers.find(recipe, step) ?? assert.fail(`${recipe} has no ${step}`);
    const taster = found.brewer;
    const steps = recipes.find(recipe)?.steps ?? [];
    return inputsOf(
      taster.inputs,
      polished(),
      (id) => brewers.find(recipe, id),
      'tasting',
      found.lenses,
      undefined,
      [],
      false,
      undefined,
      undefined,
      (id) => steps.includes(id),
    );
  };

  it("gives dry-hop's test-design Taster the polish's out doc", () => {
    const polish = inputsFor('dry-hop', 'test-design').find(({ name }) => name === 'polish');
    assert.deepEqual(polish?.source, { kind: 'out-doc', step: 'polish' });
    assert.deepEqual(polish?.read, {
      kind: 'file',
      path: join(worktree, 'polish.md'),
      root: worktree,
    });
  });
});

describe("the polish's change input (ADR 1510)", () => {
  // A round back to the polish: its first attempt committed, so its out doc covers the whole change
  // only when it reads the change since the batch started, as the fine does.
  it('gives a polish attempt the change since the batch started, as the fine gets it', async () => {
    const start = 'c'.repeat(40);
    const worktree = (name: string, commit: string) => ({
      repo: 'acme/api',
      path: join('/work', name),
      branch: `foedrum/40-1/${name}`,
      commit,
    });
    const step = (stepId: string, attempt: number, commit: string): Event[] => [
      eventBuilders['step.scheduled']({
        batchId: '40-1',
        stepId,
        attempt,
        deadlineAt: '2026-12-06T13:00:00.000Z',
      }),
      eventBuilders['step.started']({
        at: '2026-12-06T12:00:00.000Z',
        batchId: '40-1',
        stepId,
        attempt,
        worktree: worktree(`${stepId}-${attempt}`, commit),
      }),
    ];
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '40-1',
        order: { issue: 40 },
        routeBy: '2026-12-06T13:00:00.000Z',
      }),
      recipeChosenBy.label({
        batchId: '40-1',
        recipe: 'dry-hop',
        reason: 'label',
        source: 'label',
      }),
      ...step('map', 1, start),
      eventBuilders['step.finished']({
        at: '2026-12-06T12:05:00.000Z',
        batchId: '40-1',
        stepId: 'map',
        attempt: 1,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Mapped', assumptions: [] },
        },
      }),
      // The first polish committed and a review sent the batch back: the second starts at its tip.
      ...step('polish', 1, start),
      eventBuilders['step.finished']({
        at: '2026-12-06T12:20:00.000Z',
        batchId: '40-1',
        stepId: 'polish',
        attempt: 1,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Moved', assumptions: [] },
        },
      }),
      ...step('polish', 2, 'd'.repeat(40)).map((event) =>
        event.type === 'step.started'
          ? {
              ...event,
              session: {
                id: '0f8fad5b-d9cb-469f-a165-70867728950e',
                agent: 'claude_sub',
                worktree: join('/work', 'polish-2'),
              },
            }
          : event,
      ),
    ];
    const git: Git = async (_cwd, args) => ({
      code: 0,
      stdout:
        args[0] === 'log'
          ? 'f00dfee Move the doctor checks to unit tests\n'
          : 'diff --git a/test/x.ts\n',
      stderr: '',
    });
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded().brewers,
      models: claudeModels({
        standard: 'claude-sonnet-5-5',
        strong: 'claude-opus-5-5',
        light: 'claude-haiku-5-5',
      }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Move the doctor checks to unit tests.',
      orderComments: async () => [],
      git,
      // The Maltster's map is the one out doc the polish reads.
      files: {
        read: (file) =>
          file.endsWith('map.md') ? { kind: 'text', text: 'Code' } : { kind: 'missing' },
        makeFolder: () => {},
      },
      random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    });
    const ref = { batchId: '40-1', stepId: 'polish', attempt: 2 };
    const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
    assert.ok(
      prompt.includes(`source="the change since commit ${start}" name="change">`),
      'the prompt does not hold the change since the batch started as an input',
    );
    assert.ok(!prompt.includes(`the change since commit ${'d'.repeat(40)}`), 'only this round');
  });
});

describe("the polish's prompt on a change that was cut (#818)", () => {
  it('tells the polish to read each file left out at HEAD, and to say in its out doc which it judged without the removed lines', () => {
    const found = loaded().brewers.find('dry-hop', 'polish');
    assert.ok(found !== undefined, 'dry-hop has no polish step');
    assert.match(found.instructions, /read each[^.]*\bat HEAD\b/i);
    assert.match(
      found.instructions,
      /(out doc|\bbody\b)[^.]*without the lines the change removed|without the lines the change removed[^.]*(out doc|\bbody\b)/,
    );
  });
});

describe('the polishing out doc (ADR 1510)', () => {
  const done = { status: 'done', summary: 'Polished', assumptions: [] };
  const moved = {
    file: 'test/unit/doctor-facts.test.ts',
    why: 'the tool rows, on recorded answers',
  };
  const deleted = {
    file: 'test/integration/doctor.test.ts',
    why: 'held in unit tests',
    removed: true,
  };
  const held = {
    check: 'test/integration/doctor.test.ts > reports every tool',
    heldBy: "test/unit/doctor-facts.test.ts > reads each tool's version",
  };
  const issuesOf = (doc: object) => {
    const parsed = PolishingOutDoc.safeParse(doc);
    return parsed.success ? [] : parsed.error.issues.map(({ path }) => path.join('.'));
  };

  it('refuses a done that deleted a test and lists no removed check, at removed', () => {
    assert.deepEqual(issuesOf({ ...done, changes: [moved, deleted] }), ['removed']);
    assert.deepEqual(issuesOf({ ...done, changes: [moved, deleted], removed: [held] }), []);
  });

  it('refuses a done with no change: an order with nothing to do is not done', () => {
    assert.deepEqual(issuesOf({ ...done }), ['changes']);
    assert.deepEqual(issuesOf({ ...done, changes: [moved] }), []);
  });

  it('takes a blocked with no change', () => {
    const blocked = {
      status: 'blocked',
      summary: 'Item 2 changes an error message',
      assumptions: [],
      blockerKind: 'findings',
    };
    assert.deepEqual(issuesOf(blocked), []);
    // Nor with a change that took away a check and no removed row: the rows are a done's.
    assert.deepEqual(issuesOf({ ...blocked, changes: [deleted] }), []);
  });

  it("is the schema a polish attempt's out doc is read with", () => {
    const polish = loaded().brewers.find('dry-hop', 'polish')?.brewer;
    assert.ok(polish !== undefined);
    assert.equal(attemptLimits(polish).outDoc.schema, PolishingOutDoc);
  });

  it('refuses a removed check that is two lines, and a change whose file is', () => {
    const doc = { ...done, changes: [deleted], removed: [{ ...held, check: 'a\nb' }] };
    assert.deepEqual(issuesOf(doc), ['removed.0.check']);
    assert.deepEqual(issuesOf({ ...done, changes: [{ ...moved, file: 'a\nb' }] }), [
      'changes.0.file',
    ]);
  });

  it('refuses a removed check whose holder is two lines', () => {
    const doc = { ...done, changes: [deleted], removed: [{ ...held, heldBy: 'a\nb' }] };
    assert.deepEqual(issuesOf(doc), ['removed.0.heldBy']);
  });
});
