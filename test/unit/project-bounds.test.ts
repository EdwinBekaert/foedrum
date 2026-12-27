// What a held batch gets: one whose recipe, or a brewer or lens it names, is a project's. No input
// of its steps holds text of another repository. The attempt plans run over the shelf of a real
// load; the order's text, the pull requests, git and the files are fakes.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { touchesChecked } from '../../src/engine/plan-touches.ts';
import { loadProjects, type ProjectFiles } from '../../src/engine/project-files.ts';
import type { BreweryFiles, StepBrewers } from '../../src/engine/recipe-files.ts';
import { shelfOf } from '../../src/engine/shelf.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile, writerFile } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { ownFiles, valid } from '../helpers/project-files.ts';
import {
  APP,
  attemptStarted,
  fakeFiles,
  HEAD,
  planned,
  plansOver,
  SESSION,
  SITE,
  startedOn,
  WORKTREE,
} from '../helpers/project-plans.ts';
import { CROP, cropEvents, PROVE, RULE, ruleQuestion, SOURCE } from '../helpers/proof-store.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { ruleText } from '../helpers/rule-file.ts';
import { type Lookup, lensFile, recordedBrewers, tasterFile } from '../helpers/shelf.ts';
import { mapEntryOf } from '../helpers/system-map.ts';

const TAG = 'v1.4.0';
const RELEASE_PAGE = `https://github.com/${SITE}/releases/tag/${TAG}`;
const RELEASE_NOTES = 'The site hides a new setting';
const SITE_PULL = `https://github.com/${SITE}/pull/5`;
/** The other sub-order's work, and what the plan says of the splits it did not take. */
const SITE_WORK = 'The parser reads the site tables twice as fast';
const APP_WORK = 'The endpoint answers through the new parser';
const CUT = 'One part in each folder';
const WHY_NOT = 'it cuts the endpoint in two';
const WHY_THIS = 'the release has to come first';

const subOrder = (id: string, repo: string, doneWhen: string, after?: string) => ({
  id,
  title: `Build ${id}`,
  repo,
  size: { lines: 100, mechanism: 'one handler' },
  doneWhen: [doneWhen],
  touches: [{ path: `src/${id}.ts`, new: true }],
  dependencies: after === undefined ? [] : [{ on: after, kind: 'release' as const }],
  recipe: 'read-it',
  why: 'a test can pin it',
  ready: true,
});

const planOutput = {
  status: 'done' as const,
  summary: 'Planned',
  assumptions: [],
  subOrders: [subOrder('lib', SITE, SITE_WORK), subOrder('api', APP, APP_WORK, 'lib')],
  alternatives: { considered: [{ cut: CUT, whyNot: WHY_NOT }], whyThis: WHY_THIS },
};

const finishedWith = (batchId: string, stepId: string, handover: string): Event[] => [
  ...attemptStarted(stepId, { batchId }),
  eventBuilders['step.finished']({ batchId, stepId, handover: [handover] }),
];

/**
 * The store both tests of a held order and of a held sub-order read: the plan of a Brewery order
 * (batch 1-1) whose sub-order `api` of APP waited for the release of `lib` of SITE (batch 3-1),
 * an order of APP (b1), another order of each repository, and the map of each.
 */
const world: Event[] = [
  eventBuilders['system.mapped']({ repo: APP, commit: HEAD, entry: mapEntryOf('app-kit') }),
  eventBuilders['system.mapped']({ repo: SITE, commit: HEAD, entry: mapEntryOf('site-kit') }),
  eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 } }),
  eventBuilders['step.scheduled']({ batchId: '1-1', stepId: 'plan' }),
  eventBuilders['step.started']({
    batchId: '1-1',
    stepId: 'plan',
    worktree: { repo: APP, path: WORKTREE, branch: 'foedrum/1-1/plan/1', commit: HEAD },
  }),
  eventBuilders['step.finished']({
    batchId: '1-1',
    stepId: 'plan',
    outcome: { kind: 'succeeded', output: planOutput },
    handover: ['The breakdown said of the site parser'],
  }),
  eventBuilders['order.decomposed']({
    batchId: '1-1',
    subOrders: [
      { issue: 2, repo: SITE },
      { issue: 3, repo: APP },
    ],
    dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'release' }],
  }),
  eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
  eventBuilders['batch.ordered']({ batchId: '2-1', order: { issue: 2 }, parentBatchId: '1-1' }),
  eventBuilders['batch.on_tap']({ batchId: '2-1', pullRequests: [SITE_PULL] }),
  eventBuilders['pull_request.ended']({ batchId: '2-1', pullRequest: SITE_PULL, state: 'merged' }),
  eventBuilders['release.observed']({
    repo: SITE,
    package: 'lib',
    version: TAG,
    url: RELEASE_PAGE,
    notes: RELEASE_NOTES,
  }),
  eventBuilders['batch.ordered']({
    batchId: '3-1',
    order: { issue: 3 },
    parentBatchId: '1-1',
    plan: { batchId: '1-1', stepId: 'plan', attempt: 1, entry: 'api' },
  }),
  eventBuilders['batch.ordered']({ batchId: 'other-app', order: { issue: 8, repo: APP } }),
  ...finishedWith('other-app', 'read', 'The app tests want a seeded clock'),
  eventBuilders['batch.ordered']({ batchId: 'other-site', order: { issue: 9, repo: SITE } }),
  ...finishedWith('other-site', 'read', 'The site build wants a second pass'),
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 7, repo: APP } }),
];

/** The batch `batchId` of the world on the recipe `read-it`, its step `read` started. */
const reading = (batchId = 'b1'): Event[] => [
  ...world,
  recipeChosenBy.label({ batchId, recipe: 'read-it' }),
  ...attemptStarted('read', { batchId }),
];

const INPUTS = {
  order: 'order',
  repositories: 'repositories',
  orders: 'orders',
  learnings: 'learnings',
  pulls: 'open-pull-requests',
  release: 'release',
  planEntry: 'plan-entry',
};
const reader = brewerFile('reader', {
  inputs: Object.entries(INPUTS).map(([name, from]) => ({ name, from })),
});
const packager = brewerFile('packager', { inputs: [{ name: 'house', from: 'lens:diff/house' }] });
const readIt = recipeFile(
  'read-it',
  [
    brewerStep('read', 'reader'),
    brewerStep('pack', 'packager'),
    brewerStep('brew', 'brewmaster'),
    brewerStep('taste', 'taster', {
      lens: 'diff/malt',
      onFindings: { goto: 'brew', maxRounds: 1 },
    }),
    { action: 'openPullRequest' },
  ],
  { testFirst: false },
);
const brewmaster = writerFile('brewmaster', {
  inputs: [{ name: 'repositories', from: 'repositories' }],
});
const house: BreweryFiles = {
  recipes: [readIt],
  brewers: [reader, packager, brewmaster, tasterFile],
  lenses: [lensFile('diff/malt', 'Mind the malt.\n'), lensFile('diff/house', 'Mind the house.\n')],
};

/** The brewers of APP's batches, with `files` in APP's `.foedrum/`. */
const brewersWith = (files: Partial<ProjectFiles>, brewery = house): StepBrewers => {
  const load = loadProjects(brewery, new Map([[APP, ownFiles(files)]]), { unsandboxed: false });
  return shelfOf(valid(load({ repo: APP }))).brewers;
};
/** A project's lens only a brewer's input names: it holds the batches of `read-it`. */
const HOLDS = { lenses: [lensFile('diff/house', 'Mind our house.\n')] };
/** A project's lens nothing names: it holds no batch. */
const IDLE = { lenses: [lensFile('diff/yeast', 'Mind the yeast.\n')] };

const rules = [
  { path: 'house-yeast/every-unit.md', text: ruleText('every-unit', 'Name every unit.') },
  { path: `house-yeast/${APP}/app-json.md`, text: ruleText('app-json', 'The app speaks JSON.') },
  {
    path: `house-yeast/${SITE}/site-keys.md`,
    text: ruleText('site-keys', 'The site rotates its keys nightly.'),
  },
];

const options = (more: Partial<AttemptPlansOptions> = {}): Partial<AttemptPlansOptions> => ({
  files: fakeFiles,
  houseYeast: { files: rules, keptIn: () => 'brewery' },
  users: ['ada'],
  orderParts: async () => [],
  openPullRequests: async (repo) => [
    {
      number: 4,
      url: `https://github.com/${repo}/pull/4`,
      title: `Work under way in ${repo}`,
      branch: 'fix',
      by: 'ada',
      body: '',
      files: [],
    },
  ],
  ...more,
});

/** The prompt of the step `read` of the batch `batchId`, with `files` in APP's `.foedrum/`. */
const promptOf = async (
  files: Partial<ProjectFiles>,
  batchId = 'b1',
  more: Partial<AttemptPlansOptions> = {},
): Promise<string> => {
  const plans = plansOver(reading(batchId), brewersWith(files), options(more));
  return (await planned(plans, 'read', batchId)).prompt;
};

const assertHolds = (prompt: string, ...texts: readonly string[]): void => {
  for (const text of texts) assert.ok(prompt.includes(text), `the prompt lacks: ${text}`);
};
const assertLacks = (prompt: string, ...texts: readonly string[]): void => {
  for (const text of texts) assert.ok(!prompt.includes(text), `the prompt holds: ${text}`);
};

const appLine = `- ${APP}, base origin/main`;
const siteLine = `- ${SITE}, base origin/main`;

describe('createAttemptPlans: which batch is held to its own repository', () => {
  for (const [what, files] of [
    ['its recipe', { recipes: [readIt] }],
    ['a brewer of a later step', { brewers: [packager] }],
    ['a lens a later step names', { lenses: [lensFile('diff/malt', 'Mind our malt.\n')] }],
    ["a lens a brewer's input names", HOLDS],
  ] as const) {
    it(`holds its first step when ${what} is the project's`, async () => {
      const prompt = await promptOf(files);
      assertHolds(prompt, appLine);
      assertLacks(prompt, siteLine);
    });
  }

  it("holds a later step when the brewer of an earlier one is the project's", async () => {
    const events = [
      ...world,
      recipeChosenBy.label({ batchId: 'b1', recipe: 'read-it' }),
      ...attemptStarted('brew', { batchId: 'b1' }),
    ];
    const plans = plansOver(events, brewersWith({ brewers: [reader] }), options());
    const { prompt } = await planned(plans, 'brew');
    assertHolds(prompt, appLine);
    assertLacks(prompt, siteLine);
  });

  it('holds none for a file of the project that nothing names: regression test', async () => {
    assertHolds(await promptOf(IDLE), appLine, siteLine);
  });

  const choosing: BreweryFiles = {
    recipes: [
      readIt,
      recipeFile('choose-it', [brewerStep('choose', 'chooser', { chooses: 'recipe' })]),
    ],
    brewers: [
      ...(house.brewers ?? []),
      brewerFile('chooser', {
        output: { doc: 'choice.md', schema: 'recipeChoice' },
        inputs: [{ name: 'repositories', from: 'repositories' }],
      }),
    ],
    lenses: house.lenses ?? [],
  };
  const chooserPrompt = async (files: Partial<ProjectFiles>): Promise<string> => {
    const plans = plansOver(startedOn('choose-it', 'choose'), brewersWith(files, choosing));
    return (await planned(plans, 'choose')).prompt;
  };

  it('holds the step that chooses the recipe when the repository has any file of its own', async () => {
    const prompt = await chooserPrompt(IDLE);
    assertHolds(prompt, appLine);
    assertLacks(prompt, siteLine);
  });

  it('holds no step that chooses the recipe in a repository with no file of its own: regression test', async () => {
    assertHolds(await chooserPrompt({}), appLine, siteLine);
  });
});

describe('createAttemptPlans: the inputs of a held step', () => {
  it('list its own repository alone, with no system map of another', async () => {
    const prompt = await promptOf(HOLDS);
    assertHolds(prompt, appLine, 'app-kit');
    assertLacks(prompt, siteLine, 'site-kit');
  });

  it('give it no handover and no house-yeast rule of another repository', async () => {
    const prompt = await promptOf(HOLDS);
    assertHolds(
      prompt,
      'The app tests want a seeded clock',
      'Name every unit.',
      'The app speaks JSON.',
    );
    assertLacks(
      prompt,
      'The site build wants a second pass',
      'The breakdown said of the site parser',
      'The site rotates its keys nightly.',
    );
  });

  /** SITE keeps its own rules, which git cannot read. */
  const unreadRules: Partial<AttemptPlansOptions> = {
    houseYeast: { files: rules, keptIn: (repo) => (repo === SITE ? 'repo' : 'brewery') },
    git: async (cwd) =>
      cwd === join('/clones', SITE)
        ? { code: 1, stdout: '', stderr: 'fatal: not a git repository' }
        : { code: 0, stdout: `${HEAD}\n`, stderr: '' },
  };
  const unreadLine = `Rules of ${SITE} are left out`;

  it('name no other repository whose own rules could not be read', async () => {
    const prompt = await promptOf(HOLDS, 'b1', unreadRules);
    assertHolds(prompt, 'The app speaks JSON.');
    assertLacks(prompt, unreadLine, SITE);
  });

  it('name it for a batch that is not held: regression test', async () => {
    assertHolds(await promptOf(IDLE, 'b1', unreadRules), unreadLine);
  });

  it('list no order and no pull request of another repository: regression test', async () => {
    const prompt = await promptOf(HOLDS);
    assertHolds(prompt, `${APP}#8`, `Work under way in ${APP}`);
    assertLacks(prompt, `${SITE}#9`, `Work under way in ${SITE}`);
  });

  it('give it of the release it waited for only the repository and the tag', async () => {
    const prompt = await promptOf(HOLDS, '3-1');
    assertHolds(prompt, `The release of ${SITE} that #3 waited for`, `Tag, as written: ${TAG}`);
    assertLacks(prompt, RELEASE_PAGE, RELEASE_NOTES, SITE_PULL);
  });

  it("give it its plan entry with what it waits on, without the plan's alternatives", async () => {
    const prompt = await promptOf(HOLDS, '3-1');
    assertHolds(prompt, APP_WORK);
    assert.match(prompt, /Depends on: .*lib/);
    assertLacks(prompt, CUT, WHY_NOT, WHY_THIS, SITE_WORK);
  });

  it('are whole for a batch that is not held: regression test', async () => {
    const prompt = await promptOf(IDLE, '3-1');
    assertHolds(prompt, RELEASE_PAGE, RELEASE_NOTES, SITE_PULL, CUT, WHY_THIS, SITE_WORK);
    assertHolds(
      prompt,
      siteLine,
      'site-kit',
      'The site build wants a second pass',
      'The breakdown said of the site parser',
      'The site rotates its keys nightly.',
    );
  });

  it('come with the settings it had before for a batch that is not held: regression test', async () => {
    const settingsWith = async (files: Partial<ProjectFiles>) => {
      const plans = plansOver(reading(), brewersWith(files), options());
      return attemptSettings((await planned(plans, 'read')).permissions);
    };
    const before = await settingsWith({});
    assert.equal(before.permissions.blockReadsOutsideWorkingDirectories, undefined);
    assert.deepStrictEqual(await settingsWith(IDLE), before);
  });
});

/** The default Brewery's deep-mash plan step, with `files` in APP's `.foedrum/`. */
const deepMashPlan = async (files: Partial<ProjectFiles>) => {
  const defaults = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  const plans = plansOver(startedOn('deep-mash', 'plan'), brewersWith(files, defaults), {
    files: fakeFiles,
    recordMap: () => {},
  });
  return planned(plans, 'plan');
};
const SECURITY_LENS = { lenses: [lensFile('plan/security', 'Mind our keys.\n')] };

describe('createAttemptPlans: a held deep-mash', () => {
  it("gives its plan step no text of another repository when one plan lens is the project's", async () => {
    const { prompt } = await deepMashPlan(SECURITY_LENS);
    assertHolds(prompt, APP);
    assertLacks(prompt, SITE);
  });

  /** How the plan step's done ends, its plan naming both repositories. */
  const endingOf = async (files: Partial<ProjectFiles>) => {
    const { touches } = await deepMashPlan(files);
    const read = async () => ({ kind: 'read' as const, present: new Set<string>() });
    const done = { kind: 'succeeded' as const, output: planOutput };
    return touchesChecked(read, done, touches);
  };

  it('refuses a plan whose sub-order names another repository, before any lens reads it', async () => {
    const ending = await endingOf(SECURITY_LENS);
    assert.equal(ending.kind, 'failed');
    assert.ok(ending.reason.includes(SITE), ending.reason);
  });

  it('takes that plan in a batch that is not held: regression test', async () => {
    assert.equal((await endingOf({})).kind, 'succeeded');
  });
});

describe('createAttemptPlans: text written before the limits held', () => {
  const OLD_PLAN = 'The old plan moves the site tables';
  const ASKED = 'What does the standard say of the site tables';
  const planner = brewerFile('planner', { output: { doc: 'plan.md', schema: 'plan' } });
  const builder = brewerFile('builder', {
    inputs: [
      { name: 'order', from: 'order' },
      { name: 'draft', from: 'step:plan' },
      { name: 'questions', from: 'outside-questions' },
    ],
  });
  const planAndAsk = [brewerStep('plan', 'planner'), brewerStep('ask', 'asker')];
  const build = brewerStep('build', 'builder');
  const brewery: BreweryFiles = {
    recipes: [
      recipeFile('early', planAndAsk),
      recipeFile('late', [build, ...planAndAsk]),
      recipeFile('through', [...planAndAsk, build]),
    ],
    brewers: [planner, brewerFile('asker'), builder],
  };
  const question = {
    q: 'Which format?',
    options: ['json', 'text'],
    recommended: 'json',
    whyBlocking: 'The order says neither.',
    outside: [ASKED],
  };
  /** b1 planned and asked on `recipe`. */
  const written = (recipe: string): Event[] => [
    eventBuilders['batch.ordered']({ order: { issue: 7, repo: APP } }),
    recipeChosenBy.label({ recipe }),
    ...attemptStarted('plan'),
    eventBuilders['step.finished']({
      stepId: 'plan',
      outcome: { kind: 'succeeded', output: planOutput },
    }),
    ...attemptStarted('ask'),
    eventBuilders['step.finished']({
      stepId: 'ask',
      outcome: { kind: 'needs_input', questions: [question] },
    }),
  ];
  const promptOfBuild = async (events: readonly Event[], files: Partial<ProjectFiles>) => {
    const plans = plansOver(events, brewersWith(files, brewery), {
      files: { read: () => ({ kind: 'text', text: OLD_PLAN }), makeFolder: () => {} },
    });
    return (await planned(plans, 'build')).prompt;
  };
  /** The step `build` of `late`, chosen once `early` had written. */
  const chosenAgain = [
    ...written('early'),
    recipeChosenBy.label({ recipe: 'late' }),
    ...attemptStarted('build'),
  ];
  const lateRecipe = { recipes: [recipeFile('late', [build, ...planAndAsk])] };

  it('is not given to a held step: no plan, out doc or outside question', async () => {
    const prompt = await promptOfBuild(chosenAgain, lateRecipe);
    assertHolds(prompt, 'Add a --json flag.');
    assertLacks(prompt, OLD_PLAN, ASKED);
  });

  it('is given to a step of a batch that is not held: regression test', async () => {
    assertHolds(await promptOfBuild(chosenAgain, {}), OLD_PLAN, ASKED);
  });

  describe('when the same recipe is chosen again at another base', () => {
    const BEFORE = 'a'.repeat(40);
    const AFTER = 'b'.repeat(40);
    /** `late` written at BEFORE, then chosen again at AFTER, where the project holds it. */
    const again = [
      eventBuilders['batch.ordered']({ order: { issue: 7, repo: APP } }),
      recipeChosenBy.label({ recipe: 'late', base: BEFORE }),
      ...written('late').slice(2),
      recipeChosenBy.label({ recipe: 'late', base: AFTER }),
      ...attemptStarted('build'),
    ];
    /** The shelf that holds `late` at AFTER only: the project's file is not there at BEFORE. */
    const heldAtAfter = (): StepBrewers => {
      const held = brewersWith(lateRecipe, brewery);
      const open = brewersWith({}, brewery);
      const at = (asked: { commit?: string } | undefined) =>
        asked?.commit === AFTER ? held : open;
      return {
        find: (recipe, stepId, asked) => at(asked).find(recipe, stepId, asked),
        has: (recipe, stepId, asked) => at(asked).has(recipe, stepId, asked),
        lens: (name, asked) => at(asked).lens?.(name, asked),
      };
    };

    it('is not given to the held step, though its attempts ran at the other base', async () => {
      const plans = plansOver(again, heldAtAfter(), {
        files: { read: () => ({ kind: 'text', text: OLD_PLAN }), makeFolder: () => {} },
      });
      const { prompt } = await planned(plans, 'build');
      assertHolds(prompt, 'Add a --json flag.');
      assertLacks(prompt, OLD_PLAN, ASKED);
    });

    it('is given to a step held at both bases, as it was held then: regression test', async () => {
      const plans = plansOver(again, brewersWith(lateRecipe, brewery), {
        files: { read: () => ({ kind: 'text', text: OLD_PLAN }), makeFolder: () => {} },
      });
      const { prompt } = await planned(plans, 'build');
      assertHolds(prompt, OLD_PLAN, ASKED);
    });
  });

  it('is not what a held step wrote under the same limits: regression test', async () => {
    const events = [...written('through'), ...attemptStarted('build')];
    const own = { recipes: [recipeFile('through', [...planAndAsk, build])] };
    assertHolds(await promptOfBuild(events, own), OLD_PLAN, ASKED);
  });
});

describe('createAttemptPlans: a prove attempt of a project brewer', () => {
  const scribe = brewerFile('scribe', {
    inputs: [{ name: 'repositories', from: 'repositories' }],
  });
  const stout = recipeFile('stout', [brewerStep(SOURCE.step, 'scribe')]);
  const pale = recipeFile('pale', [brewerStep(CROP.stepId, 'scribe')]);
  const brewery: BreweryFiles = { recipes: [stout, pale], brewers: [scribe] };
  const source = { batchId: SOURCE.batch, stepId: SOURCE.step };
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: SOURCE.batch, order: { issue: 1, repo: APP } }),
    recipeChosenBy.label({ batchId: SOURCE.batch, recipe: 'stout' }),
    ...attemptStarted(SOURCE.step, { batchId: SOURCE.batch }),
    eventBuilders['step.finished'](source),
    ...cropEvents(),
    eventBuilders['step.finished']({
      ...CROP,
      outcome: { kind: 'needs_input', questions: [ruleQuestion()] },
    }),
    eventBuilders['step.scheduled'](PROVE),
    proofChosenEvent({ ...PROVE, proposal: RULE, source: SOURCE }),
    eventBuilders['step.started']({
      ...PROVE,
      session: { id: SESSION, agent: 'claude_sub', worktree: WORKTREE },
      worktree: { repo: APP, path: WORKTREE, branch: 'foedrum/12-1/prove/1', commit: HEAD },
    }),
  ];
  const proved = async (
    lookups: Lookup[] = [],
    files: Partial<ProjectFiles> = { brewers: [scribe] },
  ) => {
    const shelf = brewersWith(files, brewery);
    const brewers = { ...shelf, ...recordedBrewers(shelf, lookups) };
    return planned(plansOver(events, brewers), PROVE.stepId, PROVE.batchId);
  };

  it("asks for its source's brewer with the source's repository", async () => {
    const lookups: Lookup[] = [];
    await proved(lookups);
    const asked = lookups.filter(
      ({ of, name }) => of === 'brewer' && name === `stout ${SOURCE.step}`,
    );
    assert.ok(asked.length > 0);
    for (const lookup of asked) assert.equal(lookup.asked?.repo, APP);
  });

  it('gets the limits of the source it proves', async () => {
    const { prompt, permissions } = await proved();
    assertHolds(prompt, appLine);
    assertLacks(prompt, siteLine);
    assert.equal(
      attemptSettings(permissions).permissions.blockReadsOutsideWorkingDirectories,
      true,
    );
  });

  it('gets the whole list when its source used no file of the project: regression test', async () => {
    assertHolds((await proved([], IDLE)).prompt, appLine, siteLine);
  });
});
