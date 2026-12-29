// The edges of a recipe's versions and of the lists per repository: a Brewery read alone, a name
// with no version, a version that does not load, files that were never read or are broken, a resumed
// attempt, and a base that cannot be read. Git, the worktrees and the sessions are fakes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listOf } from '../../src/brewers/attempt-recipe-lists.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { loadBrewery } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { limitsOf, reposToRead } from '../../src/engine/limits.ts';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { ownFiles } from '../helpers/project-files.ts';
import {
  APP,
  attemptStarted,
  HEAD,
  plansOver,
  SESSION,
  SITE,
  WORKTREE,
} from '../helpers/project-plans.ts';
import { brewery, defaultSanitizer, LIGHT } from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { loadedFrom } from '../helpers/shelf.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

/** The commit SITE's files are read at, unlike HEAD, which APP's are. */
const SITE_AT = '7'.repeat(40);

/** A recipe `name` of one brew step of `brewer`. */
const builds = (name: string, brewer: string) =>
  recipeFile(name, [brewerStep('brew', brewer, LIGHT), { action: 'openPullRequest' }], {
    testFirst: false,
  });

/** A Brewery with `stout` and a planning `breakdown`. */
const house = (): BreweryFiles =>
  brewery({
    recipes: [
      recipeFile('breakdown', [brewerStep('plan', 'brewmaster', LIGHT)], { testFirst: false }),
    ],
    brewers: [
      brewerFile('brewmaster', {
        output: { doc: 'plan.md', schema: 'plan' },
        inputs: [{ name: 'recipes', from: 'recipes' }],
      }),
    ],
  });

/** The shelf over `files`, with the files of each repository of `read` read at its commit. */
const shelfOver = (
  files: BreweryFiles,
  read: readonly (readonly [
    repo: string,
    commit: string,
    own: { path: string; text: string },
  ])[] = [],
  counts = true,
) => {
  const reads = projectReads();
  for (const [repo, commit, own] of read) reads.set(repo, commit, ownFiles({ recipes: [own] }));
  return projectShelf(loadedFrom(files), {
    brewery: files,
    unsandboxed: false,
    counts: () => counts,
    reads,
  });
};

const broken = { path: 'recipes/porter.jsonc', text: '{' };

describe('a recipe named with its version', () => {
  it('is taken from a Brewery read alone, which names the versions there are of a missing one', () => {
    const dir = makeTempDir('brewery-alone');
    try {
      const { recipes } = loadBrewery(dir.path);

      assert.ok(recipes.find('default/mash-in'));
      assert.equal(recipes.find('brewery/mash-in'), undefined);
      assert.match(String(recipes.turnedOff?.('brewery/mash-in')), /default\/mash-in/);
    } finally {
      dir.remove();
    }
  });

  it('is left to its reader when the name has no version at all', () => {
    const { recipes } = shelfOver(house());

    assert.equal(recipes.find('default/absent'), undefined);
    assert.equal(recipes.turnedOff?.('default/absent'), undefined);
  });

  it('is not taken when it does not load without the closer ones, and says why', () => {
    const covered = builds('mild', 'nobody');
    const { recipes } = shelfOver({
      ...brewery({ recipes: [builds('mild', 'cellarman')] }),
      defaults: {
        brewers: [defaultSanitizer],
        recipes: [{ ...covered, path: `defaults/${covered.path}` }],
      },
    });

    assert.equal(recipes.find('default/mild'), undefined);
    assert.match(String(recipes.turnedOff?.('default/mild')), /nobody/);
    assert.ok(recipes.find('brewery/mild'));
    assert.equal(recipes.turnedOff?.('brewery/mild'), undefined);
  });

  it('is not taken over the broken files of its repository', () => {
    const { recipes } = shelfOver(house(), [[SITE, SITE_AT, broken]]);
    const asked = { repo: SITE, commit: SITE_AT };

    assert.equal(recipes.find('brewery/stout', asked), undefined);
    assert.match(String(recipes.turnedOff?.('brewery/stout', asked)), /porter/);
  });
});

describe("a repository's list", () => {
  const asked = { repo: SITE, commit: SITE_AT };

  it('is broken when files that count were never read', () => {
    const list = shelfOver(house()).brewers.building?.(asked);

    assert.ok(list && 'broken' in list);
    assert.match(list.broken, /they were not read/);
  });

  it("is the Brewery's when the repository's files do not count", () => {
    const list = shelfOver(house(), [], false).brewers.building?.(asked);

    assert.ok(list && 'choices' in list);
    assert.deepStrictEqual(list.choices.map(({ name }) => name).sort(), ['breakdown', 'stout']);
  });

  it('is empty from step brewers that list none', () => {
    const { building: _, ...brewers } = loadedFrom(house()).brewers;

    assert.deepStrictEqual(listOf(brewers, asked), { repo: SITE, list: { choices: [] } });
  });
});

/** The batch b1 of an order of APP on `breakdown`, whose plan attempt recorded SITE's base. */
const planning = (): Event[] => {
  const [scheduled, started] = attemptStarted('plan');
  assert.ok(scheduled && started?.type === 'step.started');
  return [
    eventBuilders['batch.ordered']({ order: { issue: 22, repo: APP } }),
    recipeChosenBy.label({ recipe: 'breakdown', base: HEAD, projectFiles: true }),
    scheduled,
    { ...started, bases: [{ repo: SITE, commit: SITE_AT }] },
  ];
};

const porter = builds('porter', 'cellarman');

describe("a plan over several repositories' lists", () => {
  it('refuses a sub-order of a repository whose files are broken', () => {
    const plans = plansOver(planning(), shelfOver(house(), [[SITE, SITE_AT, broken]]).brewers);

    const read = plans
      .limits({ batchId: 'b1', stepId: 'plan', attempt: 1 })
      .outDoc.schema.safeParse({
        status: 'done',
        summary: 'Planned',
        assumptions: [],
        subOrders: [plannedOrder('one', { repo: SITE, recipe: 'stout' })],
      });

    assert.equal(read.success, false);
    assert.match(String(read.error?.message), /recipe files of owner\/site are broken/);
  });

  it('holds a resumed attempt to the lists at the commits of the session it continues', () => {
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 2 };
    const events: Event[] = [
      ...planning(),
      eventBuilders['step.finished']({
        batchId: 'b1',
        stepId: 'plan',
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled']({ ...ref, retry: true }),
      eventBuilders['step.started']({
        ...ref,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-708677289511',
          agent: 'claude_sub',
          worktree: WORKTREE,
          resumes: SESSION,
        },
      }),
    ];
    const plans = plansOver(events, shelfOver(house(), [[SITE, SITE_AT, porter]]).brewers);

    const read = plans.limits(ref).outDoc.schema.safeParse({
      status: 'done',
      summary: 'Planned',
      assumptions: [],
      subOrders: [plannedOrder('one', { repo: SITE, recipe: 'porter' })],
    });

    assert.equal(read.success, true, read.error?.message);
  });
});

describe("the walk's repositories to read", () => {
  it('are those of its labelled sub-orders, where their files count', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 } }),
      eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [{ issue: 10, repo: SITE }],
      }),
    ]);
    const created = '2026-12-24T12:00:00.000Z';
    const listed = [
      {
        number: 10,
        state: 'open' as const,
        pullRequest: false,
        labels: ['recipe:porter'],
        milestone: undefined,
        assignees: [],
        author: 'ann',
        created,
        blockedBy: 0,
      },
    ];
    const queue = [
      { order: { issue: 2 }, created, source: 0 },
      {
        order: { issue: 1 },
        created,
        source: 0,
        subOrder: { issue: 10, parentBatchId: '1-1' },
      },
    ];
    const repositories = [{ repo: APP }, { repo: SITE }];
    const read = (counts: boolean) => {
      const { recipes } = shelfOver(house(), [], counts);
      return reposToRead(state, listed, queue, limitsOf(10, recipes, repositories));
    };

    assert.deepStrictEqual(read(true), [SITE]);
    assert.deepStrictEqual(read(false), []);
  });
});

describe('an attempt whose other bases cannot be read', () => {
  it('fails without starting, saying which read failed', async () => {
    const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
    const store = openSqliteEventStore(':memory:');
    const now = new Date('2026-12-24T12:00:00.000Z');
    const intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    const route = { recipe: 'half', reason: 'label', source: 'label' } as const;
    intake.issue({ kind: 'route', batchId: 'b1', ...route }, now);
    const started: string[] = [];
    const driver = await openDriver({
      store,
      recipes,
      runner: {
        start: ({ ref }) => {
          started.push(ref.stepId);
          return { ended: new Promise<AttemptEnd>(() => {}), stop: () => {} };
        },
        progress: () => undefined,
      },
      worktrees: [{ repo: APP, base: 'origin/main', manager: fakeWorktrees({ root: 'app' }) }],
      basesOf: async () => {
        throw new Error('the remote does not answer');
      },
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: () => {},
    });
    try {
      await driver.drive();

      assert.deepStrictEqual(started, []);
      const first = driver.state().batches.get('b1')?.steps.get('plan')?.attempts.get(1);
      assert.ok(first?.phase === 'finished' && first.outcome.kind === 'failed');
      assert.equal(
        first.outcome.reason,
        'the base of another repository could not be read: the remote does not answer',
      );
    } finally {
      driver.close();
      store.close();
    }
  });
});
