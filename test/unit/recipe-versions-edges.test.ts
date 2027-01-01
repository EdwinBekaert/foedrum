// The edges of a recipe's versions and of the lists per repository: a Brewery read alone, a name
// with no version, a version that does not load, files that were never read or are broken, a resumed
// attempt, and a base that cannot be read. Git, the worktrees and the sessions are fakes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listOf } from '../../src/brewers/attempt-recipe-lists.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { loadBrewery } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { decide } from '../../src/engine/decide.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { limitsOf, reposToRead, startTally } from '../../src/engine/limits.ts';
import { projectReads, projectShelf } from '../../src/engine/project-shelf.ts';
import type { BreweryFiles } from '../../src/engine/recipe-files.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { MAX_ROUTE_INPUT_BYTES } from '../../src/formats/input-text.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { ownFiles } from '../helpers/project-files.ts';
import {
  APP,
  attemptStarted,
  fakeFiles,
  HEAD,
  planned,
  plansOver,
  SESSION,
  SITE,
  WORKTREE,
} from '../helpers/project-plans.ts';
import { brewery, defaultSanitizer, LIGHT } from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { loadedFrom } from '../helpers/shelf.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';
import { targetIssue } from '../helpers/target-issue.ts';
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

  it('keeps the versions of two names apart, each taken from its own load', () => {
    const inDefaults = (name: string) => {
      const file = builds(name, 'idler');
      return { ...file, path: `defaults/${file.path}` };
    };
    const { brewers } = shelfOver({
      ...brewery({ recipes: [builds('mild', 'cellarman')] }),
      defaults: {
        brewers: [
          defaultSanitizer,
          { ...brewerFile('idler', {}), path: 'defaults/brewers/idler.md' },
        ],
        recipes: [inDefaults('stout'), inDefaults('mild')],
      },
    });

    assert.equal(brewers.find('default/stout', 'brew')?.brewer.name, 'idler');
    assert.equal(brewers.find('default/mild', 'brew')?.brewer.name, 'idler');
  });

  it('keeps the versions of two names of one repository and commit apart', () => {
    const limited = (name: string, concurrency: number) =>
      recipeFile(
        name,
        [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }],
        { testFirst: false, concurrency },
      );
    const files = brewery({ recipes: [limited('mild', 2), limited('porter', 2)] });
    const reads = projectReads();
    reads.set(SITE, SITE_AT, ownFiles({ recipes: [limited('mild', 1), limited('porter', 1)] }));
    const { recipes } = projectShelf(loadedFrom(files), {
      brewery: files,
      unsandboxed: false,
      counts: () => true,
      reads,
    });
    const asked = { repo: SITE, commit: SITE_AT };

    assert.equal(recipes.find('brewery/porter', asked)?.concurrency, 2);
    assert.equal(recipes.find('brewery/mild', asked)?.concurrency, 2);
  });

  it('is kept by a running batch when the Brewery turned off a brewer it uses since', () => {
    const files = brewery({
      brewers: [brewerFile('brewmaster', {}), brewerFile('spare', {})],
    });
    const reads = projectReads();
    reads.set(SITE, SITE_AT, ownFiles({ recipes: [builds('porter', 'spare')] }));
    const turnedOff = { brewers: ['spare'] };
    const { recipes } = projectShelf(loadedFrom(files, turnedOff), {
      brewery: files,
      turnedOff,
      unsandboxed: false,
      counts: () => true,
      reads,
    });

    assert.ok(recipes.find('project/porter', { repo: SITE, commit: SITE_AT, counted: true }));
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

  it('is broken when a recipe of its files needs a brewer the Brewery turned off', () => {
    const files = brewery({ brewers: [brewerFile('spare', {})] });
    const reads = projectReads();
    reads.set(SITE, SITE_AT, ownFiles({ recipes: [builds('porter', 'spare')] }));
    const turnedOff = { brewers: ['spare'] };
    const { brewers } = projectShelf(loadedFrom(files, turnedOff), {
      brewery: files,
      turnedOff,
      unsandboxed: false,
      counts: () => true,
      reads,
    });

    const list = brewers.building?.({ ...asked, counted: true });

    assert.ok(list && 'broken' in list, JSON.stringify(list));
    assert.match(list.broken, /spare/);
  });

  it('is empty from step brewers that list none', () => {
    const { building: _, ...brewers } = loadedFrom(house()).brewers;

    assert.deepStrictEqual(listOf(brewers, asked), { repo: SITE, list: { choices: [] } });
  });

  it('is empty from a shelf over step brewers that list none', () => {
    const loaded = loadedFrom(house());
    const { building: _, ...brewers } = loaded.brewers;
    const shelf = projectShelf(
      { ...loaded, brewers },
      { brewery: house(), unsandboxed: false, counts: () => false, reads: projectReads() },
    );

    assert.deepStrictEqual(shelf.brewers.building?.(asked), { choices: [] });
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
  it("reads each repository's files to make a finished planner's lists again", async () => {
    const reads = projectReads();
    const files = house();
    const shelf = projectShelf(loadedFrom(files), {
      brewery: files,
      unsandboxed: false,
      counts: () => true,
      reads,
    });
    const events: Event[] = [
      ...planning(),
      eventBuilders['step.finished']({
        batchId: 'b1',
        stepId: 'plan',
        outcome: { kind: 'succeeded', output: null },
      }),
    ];
    const plans = plansOver(events, shelf.brewers, {
      files: fakeFiles,
      readFiles: async ({ repo, commit }) => {
        assert.ok(repo && commit);
        reads.set(repo, commit, ownFiles(repo === SITE ? { recipes: [porter] } : {}));
      },
    });

    const inputs = await plans.rebuildInputs({ batchId: 'b1', stepId: 'plan', attempt: 1 });

    const list = inputs.find(({ name }) => name === 'recipes')?.text ?? '';
    assert.match(list.slice(list.indexOf(`Repository ${SITE}:`)), /- porter \(brew\): /);
  });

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

  it('takes no commit from a retry not started yet, for an attempt that recorded none', () => {
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 1 };
    const events: Event[] = [
      eventBuilders['batch.ordered']({ order: { issue: 22, repo: APP } }),
      recipeChosenBy.label({ recipe: 'breakdown', base: HEAD, projectFiles: true }),
      ...attemptStarted('plan'),
      eventBuilders['step.finished']({
        batchId: 'b1',
        stepId: 'plan',
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
      }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 2, retry: true }),
    ];
    const plans = plansOver(events, shelfOver(house(), [[SITE, SITE_AT, porter]]).brewers);

    const read = plans.limits(ref).outDoc.schema.safeParse({
      status: 'done',
      summary: 'Planned',
      assumptions: [],
      subOrders: [plannedOrder('one', { repo: SITE, recipe: 'porter' })],
    });

    // With no commit, SITE is listed with the Brewery's recipes alone.
    assert.equal(read.success, false);
    assert.match(String(read.error?.message), /type brew, stout, breakdown: not porter/);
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
    const listed = [targetIssue(10, ['recipe:porter'])];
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

  it('are those of its Ordered batches with a recipe label', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: 'site-7', order: { issue: 7, repo: SITE } }),
      eventBuilders['effect.applied']({ key: '["site-7","order.issue"]', result: 20 }),
    ]);
    const { recipes } = shelfOver(house());
    const limits = limitsOf(10, recipes, [{ repo: APP }, { repo: SITE }]);

    assert.deepStrictEqual(reposToRead(state, [targetIssue(20, ['recipe:porter'])], [], limits), [
      SITE,
    ]);
  });
});

/** A repository's own `porter`, which brews one at once. */
const onePorter = recipeFile(
  'porter',
  [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }],
  { testFirst: false, concurrency: 1 },
);

/** APP and SITE, each with a `porter` of its own that brews one at once. */
const ownPorters = () =>
  shelfOver(house(), [
    [APP, HEAD, onePorter],
    [SITE, SITE_AT, onePorter],
  ]);

const both = [{ repo: APP }, { repo: SITE }];

/** A batch of an order of `repo` that brews on the repository's own `porter`. */
const brewingPorter = (batchId: string, repo: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 5, repo } }),
  recipeChosenBy.label({ batchId, recipe: 'porter', origin: 'project' }),
  eventBuilders['step.scheduled']({ batchId }),
  eventBuilders['step.started']({ batchId }),
];

describe('the tally of a walk, per version of a recipe', () => {
  /** A walk over sub-orders of an order, each labelled `recipe:porter`, `events` before it. */
  const walk = (events: Event[] = []) => {
    const subOrders = [
      { issue: 10, repo: SITE },
      { issue: 11, repo: APP },
      { issue: 12, repo: SITE },
    ];
    const state = fold([
      ...events,
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 } }),
      eventBuilders['order.decomposed']({ batchId: '1-1', subOrders }),
    ]);
    const listed = subOrders.map(({ issue }) => targetIssue(issue, ['recipe:porter']));
    const commits = new Map([
      [APP, HEAD],
      [SITE, SITE_AT],
    ]);
    const tally = startTally(state, listed, limitsOf(10, ownPorters().recipes, both), commits);
    const entry = (issue: number) => ({
      order: { issue: 1 },
      created: '2026-12-24T12:00:00.000Z',
      source: 0,
      subOrder: { issue, parentBatchId: '1-1' },
    });
    return { tally, entry };
  };
  const held = { kind: 'recipe', recipe: 'porter', limit: 1 };

  it("counts a Brewing batch against its own repository's version alone", () => {
    const { tally, entry } = walk(brewingPorter('site-5', SITE));

    assert.deepStrictEqual(tally.hold(entry(10)), held);
    assert.equal(tally.hold(entry(11)), undefined);
  });

  it("counts an Ordered batch it will route against its own repository's version", () => {
    const subOrders = [
      { issue: 10, repo: SITE },
      { issue: 11, repo: APP },
    ];
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: 'site-7', order: { issue: 7, repo: SITE } }),
      eventBuilders['effect.applied']({ key: '["site-7","order.issue"]', result: 20 }),
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 } }),
      eventBuilders['order.decomposed']({ batchId: '1-1', subOrders }),
    ]);
    const listed = [10, 11, 20].map((issue) => targetIssue(issue, ['recipe:porter']));
    const commits = new Map([
      [APP, HEAD],
      [SITE, SITE_AT],
    ]);
    const tally = startTally(state, listed, limitsOf(10, ownPorters().recipes, both), commits);
    const entry = (issue: number) => ({
      order: { issue: 1 },
      created: '2026-12-24T12:00:00.000Z',
      source: 0,
      subOrder: { issue, parentBatchId: '1-1' },
    });

    assert.deepStrictEqual(tally.hold(entry(10)), held);
    assert.equal(tally.hold(entry(11)), undefined);
  });

  it("counts an entry it started against its own repository's version alone", () => {
    const { tally, entry } = walk();
    assert.equal(tally.hold(entry(10)), undefined);

    tally.start(entry(10));

    assert.deepStrictEqual(tally.hold(entry(12)), held);
    assert.equal(tally.hold(entry(11)), undefined);
  });
});

describe('the answer that chooses a recipe, per version of it', () => {
  const question = {
    q: 'Which recipe brews this?',
    options: ['porter', 'stout'],
    recommended: 'porter',
    whyBlocking: 'the order names none',
  };

  /** The files of `ownPorters`, beside the recipe `choose`, whose step `pick` asks the question. */
  const choosing = (): Recipes => {
    const { recipes } = ownPorters();
    const choose = fakeRecipe({ steps: ['pick'], chooses: ['pick'] });
    return {
      ...recipes,
      find: (name, at) => (name === 'choose' ? choose : recipes.find(name, at)),
    };
  };

  /** The answer `porter` for an order of SITE, while `porter` brews for an order of `repo`. */
  const answered = (repo: string) => {
    const stuck = stuckAtEvents('choose', {
      kind: 'needs_input',
      stepId: 'pick',
      questions: [question],
      choosesRecipe: true,
    }).slice(1);
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '100-1', order: { issue: 100, repo: SITE } }),
      ...stuck,
      ...brewingPorter('other-5', repo),
    ]);
    return decide(
      state,
      {
        kind: 'answer',
        batchId: '100-1',
        by: 'octocat',
        via: 'terminal',
        answers: [{ q: question.q, answer: 'porter' }],
        base: SITE_AT,
      },
      {
        now: new Date('2026-10-15T12:00:00.000Z'),
        reminderMs: 48 * hour,
        routingMs: hour,
        recipes: choosing(),
        repositories: both,
      },
    );
  };

  it("is refused while its repository's version brews its limit", () => {
    const decision = answered(SITE);

    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(
      decision.kind === 'refused' ? decision.reason : '',
      /recipe porter brews its 1 at once \(concurrency\)/,
    );
  });

  it("is taken while another repository's version of the name brews its limit", () => {
    const decision = answered(APP);

    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });
});

describe("a repository's own text in the recipe list", () => {
  /** The prompt of the planner of `planning`, over the files `read`. */
  const promptOver = async (read: Parameters<typeof shelfOver>[1]): Promise<string> => {
    const plans = plansOver(planning(), shelfOver(house(), read).brewers);
    return (await planned(plans, 'plan')).prompt;
  };

  it("is cut at its limit for that repository alone, the next one's list kept whole", async () => {
    const long = recipeFile(
      'mild',
      [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }],
      { testFirst: false, description: 'x'.repeat(MAX_ROUTE_INPUT_BYTES) },
    );

    const prompt = await promptOver([
      [APP, HEAD, long],
      [SITE, SITE_AT, porter],
    ]);

    assert.match(
      prompt,
      /\[cut: the rest is past the repository's recipes's limit of 65536 bytes\]/,
    );
    const site = prompt.slice(prompt.indexOf(`Repository ${SITE}:`));
    assert.match(site, /^Repository owner\/site:\n/);
    assert.match(site, /- porter \(brew\): [\s\S]*- stout \(brew\): /);
  });

  it('leaves out a reason its files are broken for that looks like a secret', async () => {
    const planted = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');

    const prompt = await promptOver([
      [SITE, SITE_AT, { path: `recipes/${planted}.jsonc`, text: '{' }],
    ]);

    assert.match(
      prompt,
      /Repository owner\/site is broken, so no order can be planned for it: \[left out: a reason that looks like a secret\]/,
    );
    assert.equal(prompt.includes(planted), false);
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

describe('a version of one name in the files of two repositories', () => {
  /** A repository's own `porter`, whose one brewer step is `step`. */
  const porterWith = (step: string) =>
    recipeFile('porter', [brewerStep(step, 'cellarman', LIGHT), { action: 'openPullRequest' }], {
      testFirst: false,
    });

  it('is taken from the files of the repository and the commit that ask for it', () => {
    const { brewers } = shelfOver(house(), [
      [APP, HEAD, porterWith('mash')],
      [SITE, HEAD, porterWith('boil')],
      [SITE, SITE_AT, porterWith('sparge')],
    ]);
    const has = (step: string, repo: string, commit: string) =>
      brewers.has('project/porter', step, { repo, commit });

    assert.equal(has('mash', APP, HEAD), true);
    assert.equal(has('boil', SITE, HEAD), true);
    assert.equal(has('sparge', SITE, SITE_AT), true);
  });
});

describe('a resumed planner after a restart', () => {
  it("reads each repository's files before the attempt is planned, and checks its plan against them", async () => {
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 2 };
    const reads = projectReads();
    const files = house();
    const shelf = projectShelf(loadedFrom(files), {
      brewery: files,
      unsandboxed: false,
      counts: () => true,
      reads,
    });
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
        session: { id: SESSION, agent: 'claude_sub', worktree: WORKTREE, resumes: SESSION },
      }),
    ];
    const plans = plansOver(events, shelf.brewers, {
      files: fakeFiles,
      readFiles: async ({ repo, commit }) => {
        assert.ok(repo && commit);
        reads.set(repo, commit, ownFiles(repo === SITE ? { recipes: [porter] } : {}));
      },
    });

    await planned(plans, 'plan', 'b1', 2);

    const read = plans.limits(ref).outDoc.schema.safeParse({
      status: 'done',
      summary: 'Planned',
      assumptions: [],
      subOrders: [plannedOrder('one', { repo: SITE, recipe: 'porter' })],
    });
    assert.equal(read.success, true, read.error?.message);
  });
});
