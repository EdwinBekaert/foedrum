// Dry-hop and the Finer's polish (ADR 1510): a default recipe for an order that keeps what the code
// does, so no test can fail before it. It loads with test-first off, polishes with a brewer free to
// change older test files, and hands the test-design Taster the polish's table of the checks it
// took away. Pure: the defaults as files, plain events, no process (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-plan.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { PolishingOutDoc } from '../../src/schemas/out-doc.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(noFiles);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

describe('the dry-hop recipe (ADR 1510)', () => {
  it('maps, polishes, checks, tastes through three lenses and opens its pull request', () => {
    const { recipes } = loaded();
    assert.deepEqual(recipes.find('dry-hop')?.steps, [
      'map',
      'polish',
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
    // Nip, beside it, still does (regression test of the list itself).
    assert.ok(result.testFirst.includes('nip'), result.testFirst.join(', '));
  });

  it('polishes with finer-polish, which commits, checks before it ends, and has no tests guard', () => {
    const polish = loaded().brewers.find('dry-hop', 'polish')?.brewer;
    assert.equal(polish?.name, 'finer-polish');
    assert.equal(polish.produces, 'commits');
    assert.equal(polish.output.schema, 'polishing');
    assert.equal(polish.checksBeforeEnd, true);
    assert.deepEqual([...polish.guards].sort(), ['requiresCommits', 'requiresOutDoc']);
  });

  it('leaves the polish free to change older test files: no tests guard to bind it, no red proof to keep', () => {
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
      {
        type: 'batch.ordered',
        batchId: '30-1',
        order: { issue: 30 },
        routeBy: '2026-12-06T13:00:00.000Z',
      },
      { type: 'step.scheduled', ...ref, deadlineAt: '2026-12-06T13:00:00.000Z' },
      {
        type: 'step.started',
        at: '2026-12-06T12:00:00.000Z',
        ...ref,
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/30-1/polish/1',
          commit: 'c'.repeat(40),
        },
      },
      {
        type: 'step.finished',
        at: '2026-12-06T12:30:00.000Z',
        ...ref,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Polished', assumptions: [] },
        },
      },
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
  });

  it('refuses a removed check whose holder is two lines', () => {
    const doc = { ...done, changes: [deleted], removed: [{ ...held, heldBy: 'a\nb' }] };
    assert.deepEqual(issuesOf(doc), ['removed.0.heldBy']);
  });
});
