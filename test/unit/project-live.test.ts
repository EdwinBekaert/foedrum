// A repository's own recipes, brewers and lenses as a Brewery runs them: `foedrum serve`, `brew`,
// `recipe`, `answer` and the Barkeeper's nip read them at the commit each batch records. The state
// machine, intake, driver and commands are real; git, GitHub, the worktrees and the sessions are
// fakes, so no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { runBrew } from '../../src/cli/brew.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { closeOpened, wireDriver } from '../../src/cli/driver-wiring.ts';
import { projectLoader } from '../../src/cli/project-loader.ts';
import { runCli } from '../../src/cli/run.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { recordedStocktake } from '../../src/engine/stocktake-record.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { append, grantsOf } from '../helpers/barkeeper.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { brewerFile, brewerText, recipeFile, recipeText } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi, headOf } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { type Folder, type ProjectGit, projectGit } from '../helpers/project-git.ts';
import {
  API,
  API_CLONE,
  BREWERY,
  brewery,
  defaultSanitizer,
  FIRST,
  firstVersion,
  folder,
  LATER,
  LIGHT,
  laterVersion,
  projectCellar,
  projectSetup,
  projectStout,
  projectWriter,
  promptOf,
  type Session,
  succeeded,
  type Version,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { brewer, config, porter } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { lensFile } from '../helpers/shelf.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

type Cellar = ReturnType<typeof projectCellar>;

const CHANGED = '5'.repeat(40);
const STOCK = '4'.repeat(40);

/** The fake git of a Brewery of one repository, `acme/web`, with these folders by commit. */
const webAt = (commits: Readonly<Record<string, Folder>>): ProjectGit =>
  projectGit({ [WEB_CLONE]: commits });

/** The fake git of both repositories, each with one folder at `FIRST`. */
const bothAt = (web: Folder, api: Folder): ProjectGit =>
  projectGit({ [WEB_CLONE]: { [FIRST]: web }, [API_CLONE]: { [FIRST]: api } });

const stepsOf = (cellar: Cellar, batchId: string): string[] =>
  cellar.sessionsOf(batchId).map(({ ref }) => ref.stepId);

/** Holds once each of `batchIds` has a session of its Taster. */
const tasted =
  (cellar: Cellar, ...batchIds: string[]) =>
  (): boolean =>
    batchIds.every((batchId) => cellar.sessionsOf(batchId, 'taste').length > 0);

/** A session that runs until serve stops. */
const hang = (): Promise<never> => new Promise<never>(() => {});

/**
 * The `npm run` rules of a session's brewer file. They tell which file an attempt was planned from
 * also when it resumes a session, whose prompt holds no instructions.
 */
const commandsOf = ({ plan }: Session): string[] =>
  plan.permissions.allow.filter((rule) => rule.startsWith('run(npm run '));

/** foedrum.jsonc of `setup`, changed by `change`. */
const changedConfig = (
  setup: ServeSetup,
  change: (parsed: {
    repositories: Record<string, Record<string, unknown>>;
    turnedOff?: unknown;
  }) => void,
): string => {
  const parsed = JSON.parse(setup.files.config ?? '');
  change(parsed);
  return JSON.stringify(parsed);
};

/** The brewer file `text` with `says` as its instructions, its frontmatter as it was. */
const saying = (text: string, says: string): string =>
  `${text.slice(0, text.indexOf('\n---\n', 4) + 5)}${says}\n`;

/** Foedrum's own recipes, brewers and lenses, read from its `defaults/` folder. */
const foedrumDefaults = () => {
  const { defaults } = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
  assert.ok(defaults);
  return defaults;
};

describe("serve over a repository's own files", () => {
  const f = serveFixture();

  /** A fake GitHub where `alice` opened an issue in each repository for Foedrum to claim. */
  const claimable = () =>
    fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [1, 12, 13].map((number) => ({
          number,
          labels: [],
          author: 'ann',
          title: 'Add a --json flag',
          body: 'Add a --json flag.',
        })),
        [API]: [
          { number: 21, labels: [], author: 'alice', title: 'Dark', body: 'Add it to the api.' },
        ],
        [WEB]: [22, 23].map((number) => ({
          number,
          labels: [],
          author: 'alice',
          title: 'Dark',
          body: `Add it to the web, ${number}.`,
        })),
      },
    });

  /** A Cellar of one repository over `project`, with order `12-1` of the issue labelled `stout`. */
  const ordered = (
    project: ProjectGit,
    setup: ServeSetup = projectSetup(f.dir.path, { fields: { concurrency: 2 } }),
  ): Cellar => {
    const cellar = projectCellar(f, { setup, project });
    cellar.order('12-1', { issue: 12 });
    return cellar;
  };

  /** A Cellar of both repositories, whose issues can be claimed, with or without an OS sandbox. */
  const ofBoth = (
    project: ProjectGit,
    files = brewery(),
    sandbox = true,
    settings: Readonly<Record<string, Record<string, unknown>>> = {},
  ): Cellar => {
    f.api = claimable();
    const setup = projectSetup(f.dir.path, { repositories: [WEB, API], files, settings });
    return projectCellar(f, { setup: { ...setup, sandbox }, project });
  };

  const versionOf = (base: string | undefined): Version => {
    assert.ok(base === FIRST || base === LATER, `the recorded commit is ${base}`);
    return base === FIRST ? firstVersion : laterVersion;
  };

  it("counts a repository's files from the start, with nothing set in foedrum.jsonc", async () => {
    const cellar = ordered(webAt({ [FIRST]: projectStout() }));

    await cellar.serve({ until: tasted(cellar, '12-1') });

    assert.match(promptOf(cellar.session('12-1', 'draft')), /Draft the order the first way\./);
  });

  it("uses the Brewery's files when the repository's are turned off", async () => {
    const setup = projectSetup(f.dir.path, { settings: { [WEB]: { projectFiles: false } } });
    const cellar = ordered(webAt({ [FIRST]: projectStout() }), setup);

    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0 });

    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['brew']);
    assert.match(promptOf(cellar.session('12-1', 'brew')), /Brew the order in/);
  });

  it("runs the steps of a project's recipe in its order, not those of the Brewery's recipe of its name", async () => {
    const cellar = ordered(webAt({ [FIRST]: projectStout() }));

    await cellar.serve({ until: tasted(cellar, '12-1') });

    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', 'polish', 'taste']);
  });

  it("gives an attempt of a project's brewer that file's instructions, tools and inputs, and a Taster the project's lens", async () => {
    const cellar = ordered(webAt({ [FIRST]: projectStout() }));

    await cellar.serve({ until: tasted(cellar, '12-1') });

    const draft = cellar.session('12-1', 'draft');
    assert.match(promptOf(draft), /Draft the order the first way\./);
    assert.match(promptOf(draft), /Keep the first house style\./);
    assert.ok(draft.plan.permissions.allow.includes('run(npm run first)'), cellar.story());
    assert.match(promptOf(cellar.session('12-1', 'taste')), /Mind the first malt\./);
  });

  it("gives a Brewery brewer whose input names a lens the project's text of it", async () => {
    const files = brewery({
      brewers: [
        {
          path: 'brewers/cellarman.md',
          text: brewer.replace(
            '"from": "order" }]',
            '"from": "order" }, { "name": "house", "from": "lens:diff/house" }]',
          ),
        },
      ],
      lenses: [lensFile('diff/house', "Keep the Brewery's house style.\n")],
    });
    const project = webAt({
      [FIRST]: folder(lensFile('diff/house', 'Keep the project house style.\n')),
    });
    const cellar = ordered(project, projectSetup(f.dir.path, { files }));

    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0 });

    const prompt = promptOf(cellar.session('12-1', 'brew'));
    assert.match(prompt, /Keep the project house style\./);
    assert.doesNotMatch(prompt, /Keep the Brewery's house style\./);
  });

  it('brews an order of a repository that turned its files off, also when its folder cannot be read', async () => {
    const setup = projectSetup(f.dir.path, { settings: { [WEB]: { projectFiles: false } } });
    const project = webAt({ [FIRST]: projectStout() });
    project.lost.add(FIRST);
    const cellar = ordered(project, setup);

    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0 });

    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['brew'], cellar.story());
  });

  /** `projectStout` with `word` in its texts, for a repository to be told apart by. */
  const stoutOf = (word: string): Folder => projectStout({ word, second: 'polish' });

  it('runs a claimed issue with the files of its own repository', async () => {
    const cellar = ofBoth(bothAt(stoutOf('web'), stoutOf('api')));
    cellar.order('api-21', { issue: 21, repo: API });

    await cellar.serve({ until: tasted(cellar, 'api-21') });

    assert.match(promptOf(cellar.session('api-21', 'draft')), /Draft the order the api way\./);
  });

  it("turns off the files of the repository that says so only, while another repository's still count", async () => {
    const project = bothAt(stoutOf('web'), stoutOf('api'));
    const cellar = ofBoth(project, brewery(), true, { [WEB]: { projectFiles: false } });
    cellar.order('web-22', { issue: 22, repo: WEB });
    cellar.order('api-21', { issue: 21, repo: API });

    await cellar.serve({
      until: () => tasted(cellar, 'api-21')() && cellar.sessionsOf('web-22').length > 0,
    });

    assert.deepStrictEqual(stepsOf(cellar, 'web-22')[0], 'brew', cellar.story());
    assert.match(promptOf(cellar.session('api-21', 'draft')), /Draft the order the api way\./);
  });

  it('runs a sub-order with the files of its own repository', async () => {
    const cellar = ofBoth(bothAt(stoutOf('web'), stoutOf('api')));
    const routeBy = '2026-10-17T13:00:00.000Z';
    f.store.withTransaction((tx) => {
      for (const event of [
        eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
        eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [{ issue: 13, repo: API }],
          dependencies: [],
        }),
        eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
        eventBuilders['batch.ordered']({
          batchId: '13-1',
          order: { issue: 13 },
          parentBatchId: '1-1',
          routeBy,
        }),
      ] satisfies Event[]) {
        tx.append(event);
      }
    });
    const issue = f.api.issue(BREWERY, 13);
    assert.ok(issue);
    issue.labels = ['recipe:stout'];

    await cellar.serve({ until: tasted(cellar, '13-1') });

    assert.match(promptOf(cellar.session('13-1', 'draft')), /Draft the order the api way\./);
  });

  /**
   * A Cellar of both repositories, with `settings`, and stocktake `12-1` of `acme/api`, which has
   * recorded nothing yet: its first attempt records the base of `acme/api`, `STOCK`, where the
   * folder has a Stocktaker of its own.
   */
  const stocktaking = (
    settings: Readonly<Record<string, Record<string, unknown>>> = {},
  ): Cellar => {
    const survey = recipeFile(
      'survey',
      [
        {
          id: 'stocktaking',
          parallel: [brewerStep('malt', 'stocktaker', { ...LIGHT, lens: 'diff/malt' })],
        },
        brewerStep('refute', 'stocktaker-refute', LIGHT),
        { id: 'report', action: 'writeReport' },
      ],
      { testFirst: false },
    );
    const foedrums = (name: string): string => {
      const found = foedrumDefaults().brewers?.find(
        ({ path }) => path === `defaults/brewers/${name}.md`,
      );
      assert.ok(found && 'text' in found, `Foedrum has no default brewer ${name} to read`);
      return found.text;
    };
    const stocktaker = (says: string) => ({
      path: 'brewers/stocktaker.md',
      text: saying(foedrums('stocktaker'), says),
    });
    const files = brewery({
      recipes: [survey],
      brewers: [
        stocktaker('Stocktake as the Brewery does.'),
        { path: 'brewers/stocktaker-refute.md', text: foedrums('stocktaker-refute') },
      ],
      lenses: [lensFile('diff/malt', 'Mind the malt of the Brewery.\n')],
    });
    const project = projectGit({
      [WEB_CLONE]: { [FIRST]: {} },
      [API_CLONE]: {
        [FIRST]: {},
        [STOCK]: folder(stocktaker('Survey the api as it was.')),
      },
    });
    const cellar = ofBoth(project, files, true, settings);
    cellar.worktreesOf(API).baseTip = async () => STOCK;
    cellar.order('12-1', { issue: 12 }, 'survey');
    const issue = f.api.issue(BREWERY, 12);
    assert.ok(issue);
    issue.body = API;
    return cellar;
  };

  it("runs a stocktake with its repository's files at the commit it recorded", async () => {
    const cellar = stocktaking();

    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0 });

    assert.match(promptOf(cellar.session('12-1', 'malt')), /Survey the api as it was\./);
  });

  it("runs a stocktake of a repository that turned its files off with the Brewery's brewer", async () => {
    const cellar = stocktaking({ [API]: { projectFiles: false } });

    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0 });

    const prompt = promptOf(cellar.session('12-1', 'malt'));
    assert.match(prompt, /Stocktake as the Brewery does\./);
    assert.doesNotMatch(prompt, /Survey the api as it was\./);
  });

  it("starts no attempt of a stocktake whose recorded commit cannot be read, and says why once, not running it with the Brewery's brewer", async () => {
    const cellar = stocktaking();
    const gone = '6'.repeat(40);
    cellar.worktreesOf(API).baseTip = async () => gone;

    await cellar.serve({ ticks: 8 });

    assert.deepStrictEqual(cellar.sessions, []);
    const said = f.lines.filter((line) =>
      new RegExp(`\\b12-1\\b.*${gone}.*cannot be read`).test(line),
    );
    assert.equal(said.length, 1, f.lines.join('\n'));
  });

  it("runs a Brewery order of a Brewery with one repository with that repository's files, its planning steps too", async () => {
    const planner = (says: string) =>
      brewerFile(
        'planner',
        {
          inputs: [
            { name: 'order', from: 'order' },
            { name: 'gaps', from: 'lens:plan/coverage' },
          ],
        },
        says,
      );
    const files = brewery({
      recipes: [
        recipeFile('planning', [brewerStep('plan', 'planner', LIGHT)], {
          type: 'mash',
          testFirst: false,
        }),
      ],
      brewers: [planner('Plan the order as the Brewery does.')],
      lenses: [lensFile('plan/coverage', 'Look for the gaps of the Brewery.\n')],
    });
    const project = webAt({
      [FIRST]: folder(
        planner('Plan the order as the project does.'),
        lensFile('plan/coverage', 'Look for the gaps of the project.\n'),
      ),
    });
    const cellar = projectCellar(f, { setup: projectSetup(f.dir.path, { files }), project });
    cellar.order('12-1', { issue: 12 }, 'planning');

    await cellar.serve({ until: () => cellar.sessionsOf('12-1').length > 0 });

    const prompt = promptOf(cellar.session('12-1', 'plan'));
    assert.match(prompt, /Plan the order as the project does\./);
    assert.match(prompt, /Look for the gaps of the project\./);
  });

  /**
   * The choice a route of order `12-1` to the recipe `name` records in `setup`, over a folder of
   * `acme/web`, once the base was read as the intake reads it, with the repository's files at it.
   */
  const choiceOf = async (
    own: Folder,
    setup = projectSetup(f.dir.path),
    name = 'stout',
    // `null` for a route whose caller read no base.
    at: string | null = FIRST,
  ) => {
    const project = webAt({ [FIRST]: own });
    const base =
      at === null
        ? undefined
        : await projectLoader(project.git, () => setup).pinning(async () => at)(WEB);
    const store = openSqliteEventStore(':memory:');
    try {
      const { recipes, repositories } = setup;
      const log = createCommandLog({ store, recipes, repositories });
      const commands: Command[] = [
        { kind: 'order', batchId: '12-1', order: { issue: 12 } },
        {
          kind: 'route',
          batchId: '12-1',
          recipe: name,
          reason: 'label',
          source: 'label',
          ...(base === undefined ? {} : { base }),
        },
      ];
      for (const command of commands) {
        const decision = log.issue(command, t0);
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      }
      const chosen = store
        .eventsAfter(0)
        .flatMap(({ event }) => (event.type === 'batch.recipe_chosen' ? [event] : []));
      return chosen.at(-1);
    } finally {
      store.close();
    }
  };

  it("records on the choice that the repository's files count and that the recipe is the project's", async () => {
    assert.partialDeepStrictEqual(await choiceOf(projectStout()), {
      projectFiles: true,
      origin: 'project',
    });
  });

  it("records no word on the repository's files on a choice that records no base", async () => {
    const chosen = await choiceOf(projectStout(), projectSetup(f.dir.path), 'stout', null);

    assert.equal(chosen?.recipe, 'stout');
    assert.equal(chosen.base, undefined);
    assert.equal(chosen.projectFiles, undefined);
  });

  it("records the origin of a recipe that is the Brewery's", async () => {
    assert.partialDeepStrictEqual(await choiceOf({}), { projectFiles: true, origin: 'brewery' });
  });

  it("records the origin of a recipe that is Foedrum's default", async () => {
    const files = brewery();
    const pale = recipeFile(
      'pale',
      [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }],
      { testFirst: false },
    );
    const setup = projectSetup(f.dir.path, {
      files: {
        ...files,
        defaults: { ...files.defaults, recipes: [{ ...pale, path: `defaults/${pale.path}` }] },
      },
    });

    assert.partialDeepStrictEqual(await choiceOf({}, setup, 'pale'), { origin: 'default' });
  });

  it('records on the choice that the files of a repository that turned them off do not count', async () => {
    const setup = projectSetup(f.dir.path, { settings: { [WEB]: { projectFiles: false } } });

    assert.partialDeepStrictEqual(await choiceOf(projectStout(), setup), {
      projectFiles: false,
      origin: 'brewery',
    });
  });

  it('takes the recipe, brewer, lens and worktree from the recorded commit when the base changes them before the choice is recorded', async () => {
    const project = webAt({
      [FIRST]: projectStout(firstVersion),
      [LATER]: projectStout(laterVersion),
    });
    const cellar = ordered(project);
    // The base moves on as soon as the files of the first commit are listed.
    project.onListed = () => cellar.tips.set(WEB, LATER);

    await cellar.serve({ until: tasted(cellar, '12-1') });

    const { base } = cellar.chosen('12-1');
    const { word, second } = versionOf(base);
    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', second, 'taste']);
    assert.ok(
      promptOf(cellar.session('12-1', 'draft')).includes(`Draft the order the ${word} way.`),
    );
    assert.ok(promptOf(cellar.session('12-1', 'taste')).includes(`Mind the ${word} malt.`));
    const starts = cellar
      .worktreesOf(WEB)
      .calls.flatMap((call) => (call.kind === 'fromCommit' ? [call.sha] : []));
    assert.ok(starts.length > 0, cellar.story());
    assert.deepStrictEqual([...new Set(starts)], [base]);
  });

  it("keeps a batch's steps, brewer and lens at its recorded commit when the base changes them after the choice, while a later order gets the new ones", async () => {
    const cellar = ordered(
      webAt({ [FIRST]: projectStout(firstVersion), [LATER]: projectStout(laterVersion) }),
    );

    await cellar.serve({
      play: ({ ref }) => {
        if (ref.batchId === '12-1' && ref.stepId === 'draft') {
          cellar.tips.set(WEB, LATER);
          cellar.order('13-1', { issue: 13 });
        }
        return undefined;
      },
      until: tasted(cellar, '12-1', '13-1'),
    });

    for (const [batchId, { word, second }] of [
      ['12-1', firstVersion],
      ['13-1', laterVersion],
    ] as const) {
      assert.deepStrictEqual(stepsOf(cellar, batchId), ['draft', second, 'taste']);
      const draft = promptOf(cellar.session(batchId, 'draft'));
      assert.ok(draft.includes(`Draft the order the ${word} way.`), draft);
      const taste = promptOf(cellar.session(batchId, 'taste'));
      assert.ok(taste.includes(`Mind the ${word} malt.`), taste);
    }
  });

  it('reads the files at the recorded commit for a retry, a fix round and a merge of the base', async () => {
    /** A `stout` that drafts, then runs the test check, which sends a failure back once. */
    const checked = ({ word }: Version): Folder =>
      folder(
        recipeFile(
          'stout',
          [
            brewerStep('draft', 'drafter', LIGHT),
            checkStep('green', 'test', { onFail: { goto: 'draft', maxRounds: 1 } }),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
        projectWriter('drafter', `Draft the order the ${word} way.`),
      );
    const cellar = ordered(
      webAt({ [FIRST]: checked(firstVersion), [LATER]: checked(laterVersion) }),
    );
    let checks = 0;
    const failingOnce: ExecProcess = async () => {
      checks += 1;
      return { exitCode: checks === 1 ? 1 : 0, stdout: '', stderr: '', output: '' };
    };

    await cellar.serve({
      overrides: { exec: failingOnce },
      play: ({ ref }) => {
        if (ref.stepId !== 'draft' || ref.attempt !== 1) return undefined;
        cellar.tips.set(WEB, LATER);
        return { ending: { kind: 'failed', retryable: true, reason: 'a passing failure' } };
      },
      until: () => checks >= 2,
    });

    const drafts = cellar.sessionsOf('12-1', 'draft');
    assert.equal(drafts.length, 3, cellar.story());
    for (const draft of drafts) assert.match(promptOf(draft), /Draft the order the first way\./);
    assert.ok(cellar.merges.length > 0, `the base was never merged:\n${cellar.story()}`);
    assert.equal(checks, 2, cellar.story());
  });

  it("reviews a change that edits its lens through the lens as it was at the batch's start", async () => {
    const edited = 'Mind the edited malt.\n';
    const project = webAt({
      [FIRST]: projectStout(),
      [CHANGED]: { ...projectStout(), 'lenses/diff/malt.md': edited },
    });
    const setup = projectSetup(f.dir.path);
    // The brewers' commits leave each attempt branch at the commit that holds the edit.
    const cellar = projectCellar(f, { setup, project, commit: CHANGED });
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({
      play: ({ ref, plan }) => {
        if (ref.stepId === 'draft') {
          const lenses = join(plan.cwd, '.foedrum', 'lenses', 'diff');
          mkdirSync(lenses, { recursive: true });
          writeFileSync(join(lenses, 'malt.md'), edited);
        }
        return undefined;
      },
      until: tasted(cellar, '12-1'),
    });

    const taste = promptOf(cellar.session('12-1', 'taste'));
    assert.match(taste, /Mind the first malt\./);
    assert.doesNotMatch(taste, /Mind the edited malt\./);
  });

  /**
   * A serve run in which, while batch `12-1` is at `step`, `write` changes the Brewery's files;
   * three ticks later order `13-1` comes, and then the held session ends when `ends` says so.
   */
  const changedWhileRunning = (cellar: Cellar, step: string, write: () => void, ends: boolean) => {
    let tick = 0;
    let written: number | undefined;
    let release = () => {};
    return {
      play: (session: Session) => {
        const { batchId, stepId } = session.ref;
        if (batchId !== '12-1' || stepId !== step || written !== undefined) return undefined;
        write();
        written = tick;
        return new Promise<ReturnType<typeof succeeded>>((resolve) => {
          release = () => resolve(succeeded(session));
        });
      },
      onTick: (now: number) => {
        tick = now;
        if (written === undefined || now !== written + 3) return;
        cellar.order('13-1', { issue: 13 });
        if (ends) release();
      },
    };
  };

  it("keeps a running batch on the project's files when the switch is turned off, and gives the next order none of them", async () => {
    const setup = projectSetup(f.dir.path, { fields: { concurrency: 2 } });
    const watched = fakeSettings(setup.files);
    const cellar = ordered(webAt({ [FIRST]: projectStout() }), setup);
    const off = changedConfig(setup, ({ repositories }) => {
      repositories[WEB] = { ...repositories[WEB], projectFiles: false };
    });

    await cellar.serve({
      overrides: { settings: watched.settings },
      ...changedWhileRunning(cellar, 'draft', () => watched.write({ config: off }), true),
      until: () => tasted(cellar, '12-1')() && cellar.sessionsOf('13-1').length > 0,
    });

    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', 'polish', 'taste']);
    assert.match(promptOf(cellar.session('12-1', 'taste')), /Mind the first malt\./);
    assert.deepStrictEqual(stepsOf(cellar, '13-1')[0], 'brew', cellar.story());
  });

  /** A setup of `acme/web` over `files`, with its repository's files counting or turned off. */
  const switched = (projectFiles: boolean, files = brewery()): ServeSetup =>
    projectSetup(f.dir.path, {
      files,
      settings: projectFiles ? {} : { [WEB]: { projectFiles: false } },
      fields: { concurrency: 2 },
    });

  /** Batch `12-1` chosen under `setup`, with its first session running when serve stops. */
  const oneRunning = async (own: Folder, setup: ServeSetup): Promise<Cellar> => {
    const cellar = ordered(webAt({ [FIRST]: own }), setup);
    await cellar.serve({ play: hang, until: () => cellar.sessionsOf('12-1').length > 0 });
    return cellar;
  };

  it("keeps a batch on the project's files after a restart with the switch turned off", async () => {
    const cellar = await oneRunning(projectStout(), switched(true));

    await cellar.serve({ setup: switched(false), until: tasted(cellar, '12-1') });

    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', 'draft', 'polish', 'taste']);
    assert.deepStrictEqual(commandsOf(cellar.session('12-1', 'draft', 2)), ['run(npm run first)']);
    assert.match(promptOf(cellar.session('12-1', 'polish')), /Polish the draft the first way\./);
    assert.match(promptOf(cellar.session('12-1', 'taste')), /Mind the first malt\./);
  });

  it("keeps a batch on the Brewery's files after a restart with the switch turned on", async () => {
    // The Brewery's cellarman, with a command of its own and an attempt left for the restart's.
    const retried = {
      path: 'brewers/cellarman.md',
      text: brewer
        .replace('"write"] }', '"write", "run(npm run brewery)"] }')
        .replace('"maxAttempts": 1', '"maxAttempts": 3'),
    };
    const files = brewery({ brewers: [retried] });
    const own: Folder = {
      ...projectStout(),
      ...folder(
        projectWriter('cellarman', 'Brew the order the project way.', {
          tools: { allow: ['read', 'write', 'run(npm run project)'] },
        }),
      ),
    };
    const cellar = await oneRunning(own, switched(false, files));

    await cellar.serve({
      setup: switched(true, files),
      until: () => cellar.sessionsOf('12-1').length > 1,
    });

    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['brew', 'brew'], cellar.story());
    assert.deepStrictEqual(commandsOf(cellar.session('12-1', 'brew', 2)), ['run(npm run brewery)']);
  });

  for (const [what, turnedOff, need] of [
    ['brewer', { brewers: ['taster'] }, 'brewer taster'],
    ['lens', { lenses: ['diff/malt'] }, 'lens diff/malt'],
  ] as const) {
    it(`goes on with a running batch on a project's recipe when the Brewery turns off a ${what} it uses, also after a restart, and finds that recipe broken for the next order`, async () => {
      const files = brewery({ lenses: [lensFile('diff/malt', 'Mind the malt of the Brewery.\n')] });
      const setup = projectSetup(f.dir.path, { files, fields: { concurrency: 2 } });
      const watched = fakeSettings(setup.files);
      const cellar = ordered(webAt({ [FIRST]: projectStout() }), setup);
      const off = changedConfig(setup, (parsed) => {
        parsed.turnedOff = turnedOff;
      });
      const refused = new RegExp(`needs the ${need}`);
      const asked = () =>
        (f.api.comments.get(`${BREWERY}#13`) ?? []).some(({ body }) =>
          refused.test(body.replace(/[`*\\]/g, '')),
        );

      await cellar.serve({
        overrides: { settings: watched.settings },
        ...changedWhileRunning(cellar, 'polish', () => watched.write({ config: off }), false),
        until: asked,
      });

      assert.ok(asked(), cellar.story());
      await cellar.serve({
        setup: projectSetup(f.dir.path, { files, fields: { concurrency: 2, turnedOff } }),
        until: tasted(cellar, '12-1'),
      });

      assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', 'polish', 'polish', 'taste']);
      assert.match(promptOf(cellar.session('12-1', 'taste')), /Mind the first malt\./);
      assert.deepStrictEqual(stepsOf(cellar, '13-1'), []);
    });
  }

  /**
   * Batch `12-1` at `FIRST` and batch `13-1` at `LATER`, each with its first session running when
   * serve stops.
   */
  const twoRunning = async (project: ProjectGit): Promise<Cellar> => {
    const cellar = ordered(project);
    await cellar.serve({
      play: ({ ref }) => {
        if (ref.batchId === '12-1') {
          cellar.tips.set(WEB, LATER);
          cellar.order('13-1', { issue: 13 });
        }
        return hang();
      },
      until: () => cellar.sessionsOf('13-1').length > 0,
    });
    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft'], cellar.story());
    return cellar;
  };

  const bothVersions = (): ProjectGit =>
    webAt({ [FIRST]: projectStout(firstVersion), [LATER]: projectStout(laterVersion) });

  it("loads the recorded commit's files of every running batch after a restart, before it decides anything for one", async () => {
    const cellar = await twoRunning(bothVersions());

    await cellar.serve({ until: tasted(cellar, '12-1', '13-1') });

    for (const [batchId, { word, second }] of [
      ['12-1', firstVersion],
      ['13-1', laterVersion],
    ] as const) {
      assert.deepStrictEqual(stepsOf(cellar, batchId), ['draft', 'draft', second, 'taste']);
      for (const draft of cellar.sessionsOf(batchId, 'draft')) {
        assert.deepStrictEqual(commandsOf(draft), [`run(npm run ${word})`]);
      }
      const next = promptOf(cellar.session(batchId, second));
      assert.ok(next.includes(`Polish the draft the ${word} way.`), next);
      const taste = promptOf(cellar.session(batchId, 'taste'));
      assert.ok(taste.includes(`Mind the ${word} malt.`), taste);
    }
  });

  it('makes only the batch whose recorded commit cannot be read wait, with the reason, and uses no other version', async () => {
    const project = bothVersions();
    const cellar = await twoRunning(project);
    project.lost.add(FIRST);
    let meanwhile: { lost: string[]; other: string[] } | undefined;
    let otherDone: number | undefined;

    await cellar.serve({
      ticks: 80,
      onTick: (tick) => {
        if (meanwhile !== undefined || !tasted(cellar, '13-1')()) return;
        // Some ticks after the other batch got through, the commit can be read again.
        otherDone ??= tick;
        if (tick < otherDone + 10) return;
        meanwhile = { lost: stepsOf(cellar, '12-1'), other: stepsOf(cellar, '13-1') };
        project.lost.delete(FIRST);
      },
      until: tasted(cellar, '12-1', '13-1'),
    });

    assert.deepStrictEqual(meanwhile, {
      lost: ['draft'],
      other: ['draft', 'draft', 'varnish', 'taste'],
    });
    // Said once, though each tick tries to read the commit again.
    const said = f.lines.filter((line) => /\b12-1\b.*not a tree object/.test(line));
    assert.equal(said.length, 1, f.lines.join('\n'));
    for (const draft of cellar.sessionsOf('12-1', 'draft')) {
      assert.deepStrictEqual(commandsOf(draft), ['run(npm run first)']);
    }
    assert.match(promptOf(cellar.session('12-1', 'taste')), /Mind the first malt\./);
    assert.deepStrictEqual(stepsOf(cellar, '12-1'), ['draft', 'draft', 'polish', 'taste']);
  });

  it('leaves a new order whose files cannot be read unrouted, says why, and brews it with no other version', async () => {
    const project = webAt({ [FIRST]: projectStout() });
    project.lost.add(FIRST);
    const cellar = ordered(project);

    await cellar.serve();

    assert.match(f.lines.join('\n'), /not a tree object/);
    assert.deepStrictEqual(
      cellar.events().filter((event) => event.type === 'batch.recipe_chosen'),
      [],
    );
    assert.deepStrictEqual(cellar.sessions, []);
  });

  /** A project's sanitizer: Foedrum's own frontmatter, with instructions of its own. */
  const sanitizerSaying = (says: string): Folder => ({
    'brewers/sanitizer.md': saying(defaultSanitizer.text, says),
  });

  /** The session that sanitized the claimed issue whose body is `body`. */
  const sanitizing = (cellar: Cellar, body: string): Session => {
    const found = cellar.sessions.find(
      (each) => each.ref.stepId === 'sanitizer' && promptOf(each).includes(body),
    );
    assert.ok(found, `no sanitizer run read "${body}":\n${cellar.story()}`);
    return found;
  };

  /** Claims `api#21`, whose repository has a sanitizer, and `web#22`, whose repository has none. */
  const sanitized = async (sandbox = true) => {
    const project = projectGit({
      [WEB_CLONE]: { [FIRST]: {} },
      [API_CLONE]: {
        [FIRST]: sanitizerSaying('Clean the issue the first way.'),
        [LATER]: sanitizerSaying('Clean the issue the later way.'),
      },
    });
    const cellar = ofBoth(project, brewery(), sandbox);
    project.onListed = (clone) => {
      if (clone === API_CLONE) cellar.tips.set(API, LATER);
    };
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-22', { issue: 22, repo: WEB });
    await cellar.serve({
      sanitizerBrewer: true,
      until: () => cellar.sessionsOf('api-21').length > 0 && cellar.sessionsOf('web-22').length > 0,
    });
    return {
      cellar,
      api: sanitizing(cellar, 'Add it to the api.'),
      web: sanitizing(cellar, 'Add it to the web, 22.'),
    };
  };

  it("cleans a claimed issue with its project's sanitizer at the recorded commit, and another repository's with Foedrum's default", async () => {
    const { cellar, api, web } = await sanitized();

    const { word } = versionOf(cellar.chosen('api-21').base);
    assert.ok(promptOf(api).includes(`Clean the issue the ${word} way.`), promptOf(api));
    assert.match(promptOf(web), /# Sanitizer/);
    assert.doesNotMatch(promptOf(web), /Clean the issue the/);
  });

  it("holds a project's sanitizer run to the path rules and settings of any project brewer", async () => {
    // With no OS sandbox, only the hold keeps a session's file tools in its folder.
    const { api, web } = await sanitized(false);

    const held = attemptSettings(api.plan.permissions).permissions;
    assert.equal(held.blockReadsOutsideWorkingDirectories, true, promptOf(api));
    assert.equal(held.additionalDirectories, undefined);
    const free = attemptSettings(web.plan.permissions).permissions;
    assert.equal(free.blockReadsOutsideWorkingDirectories, undefined);
  });

  it("runs no project's sanitizer whose tool rule writes outside its folder, and reports the file", async () => {
    const outside = 'edit(../notes.md)';
    const reaching = sanitizerSaying('Clean the issue and keep notes.');
    const project = projectGit({
      [WEB_CLONE]: { [FIRST]: {} },
      [API_CLONE]: {
        [FIRST]: {
          'brewers/sanitizer.md': String(reaching['brewers/sanitizer.md']).replace(
            '"edit(sanitized.md)"',
            `"edit(sanitized.md)", "${outside}"`,
          ),
        },
      },
    });
    const cellar = ofBoth(project, brewery(), false);
    cellar.order('api-21', { issue: 21, repo: API });
    cellar.order('web-22', { issue: 22, repo: WEB });

    // Several polls, so a run of another sanitizer over the held issue would show.
    await cellar.serve({ sanitizerBrewer: true });

    assert.match(promptOf(sanitizing(cellar, 'Add it to the web, 22.')), /# Sanitizer/);
    assert.deepStrictEqual(
      cellar.sessions.filter(({ plan }) => plan.permissions.allow.includes(outside)),
      [],
    );
    assert.deepStrictEqual(
      cellar.sessions.filter((each) => promptOf(each).includes('Add it to the api.')),
      [],
    );
    assert.deepStrictEqual(stepsOf(cellar, 'api-21'), []);
    const comments = [...f.api.comments.values()]
      .flat()
      .map(({ body }) => body.replace(/[`*\\]/g, ''));
    assert.ok(
      comments.some((body) => body.includes('.foedrum/brewers/sanitizer.md: ')),
      cellar.story(),
    );
  });

  it('uses no project file for a guest tasting, while an order of the repository uses them', async () => {
    const own: Folder = {
      ...projectStout(),
      ...folder(
        brewerFile(
          'taster',
          { output: { doc: 'taste.md', schema: 'tasting' } },
          'Taste the draft the project way.',
        ),
        lensFile('diff/correctness', 'Mind the correctness of the project.\n'),
        recipeFile(
          'guest-tasting',
          [brewerStep('peek', 'taster', { ...LIGHT, lenses: ['diff/correctness', 'diff/malt'] })],
          { guest: true },
        ),
      ),
    };
    // Foedrum's own recipes, brewers and lenses, the Taster and its lenses among them.
    const defaults = foedrumDefaults();
    // The Brewery's guest tasting only tastes: a check of a claimed head runs only where an OS
    // sandbox holds it, so with one this test could not run on every platform.
    const files = brewery({
      recipes: [
        recipeFile(
          'guest-tasting',
          [
            brewerStep('taste', 'taster', {
              ...LIGHT,
              lenses: ['diff/correctness', 'diff/security'],
            }),
          ],
          { guest: true },
        ),
      ],
    });
    const setup = projectSetup(f.dir.path, {
      files: {
        ...files,
        brewers: files.brewers.filter(({ path }) => path !== 'brewers/taster.md'),
        defaults,
      },
      settings: { [WEB]: { alias: 'web' } },
      fields: { concurrency: 2 },
    });
    const commit = {
      sha: 'a'.repeat(40),
      author: { login: 'mallory' },
      committer: { login: 'mallory' },
      commit: { verification: { verified: false } },
    };
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [{ number: 12, labels: [], author: 'ann', title: 'T', body: 'B' }],
        [WEB]: [],
      },
      instead: (method, url) => {
        if (method !== 'GET') return undefined;
        if (/\/pulls\/\d+\/commits$/.test(url.pathname)) return { status: 200, body: [commit] };
        if (/\/pulls\/\d+\/files$/.test(url.pathname)) {
          return { status: 200, body: [{ filename: 'a.ts' }] };
        }
        return undefined;
      },
    });
    const opened = await f.api.fetch(`https://api.github.com/repos/${WEB}/pulls`, {
      method: 'POST',
      body: JSON.stringify({ title: 'T', head: 'their/branch', base: 'main', body: 'B' }),
    });
    assert.equal(opened.status, 201);
    const number = f.api.pulls.at(-1)?.number ?? assert.fail('no pull request was opened');
    f.api.issues[WEB]?.push({ number, labels: [], author: 'mallory', title: 'T', body: 'B' });
    const head = headOf(number);
    // The pull request's head holds the same files: whoever wrote it chose them.
    const project = webAt({ [FIRST]: own, [head]: own });
    const cellar = projectCellar(f, { setup, project });
    const batchId = `web-${number}`;
    const claim = cellar.log().issue(
      {
        kind: 'order_again',
        batchId,
        order: { issue: number, repo: WEB },
        by: 'ann',
        via: 'terminal',
        claimedPullRequest: claimOrigin(head),
      },
      t0,
    );
    assert.equal(claim.kind, 'accepted', JSON.stringify(claim));
    // With the base the intake reads as it routes, so the choice has a commit to read files at.
    const routed = cellar.log().issue(
      {
        kind: 'route',
        batchId,
        recipe: PULL_REQUEST_RECIPE,
        source: 'label',
        reason: 'label',
        base: FIRST,
      },
      t0,
    );
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
    assert.partialDeepStrictEqual(cellar.chosen(batchId), { base: FIRST, projectFiles: false });
    cellar.order('12-1', { issue: 12 });

    await cellar.serve({ ticks: 100, until: tasted(cellar, batchId, '12-1') });

    const ordinary = promptOf(cellar.session('12-1', 'taste'));
    assert.match(ordinary, /Taste the draft the project way\./);
    const guest = promptOf(cellar.session(batchId, 'taste'));
    assert.doesNotMatch(guest, /Taste the draft the project way\./);
    assert.doesNotMatch(guest, /Mind the correctness of the project\./);
    // A line only Foedrum's default Taster writes, and one only its correctness lens does.
    for (const text of [/Other Tasters review the same change/, /Waits without a deadline\./]) {
      assert.match(guest, text);
      assert.doesNotMatch(ordinary, text);
    }
    assert.deepStrictEqual(stepsOf(cellar, batchId), ['taste']);
  });

  const broken: Folder = { 'recipes/mild.jsonc': '{\n' };

  it("holds the new orders of a project with a broken file, while other projects' orders go on", async () => {
    const cellar = ofBoth(bothAt(broken, stoutOf('api')));
    cellar.order('web-22', { issue: 22, repo: WEB });
    cellar.order('api-21', { issue: 21, repo: API });

    await cellar.serve({ ticks: 30 });

    assert.deepStrictEqual(stepsOf(cellar, 'web-22'), [], cellar.story());
    const lane = fold(cellar.events()).batches.get('web-22')?.lane;
    assert.equal(lane?.kind === 'stuck' ? lane.reason.kind : lane?.kind, 'broken_project');
    assert.deepStrictEqual(stepsOf(cellar, 'api-21'), ['draft', 'polish', 'taste']);
  });

  it('says once for a waiting order that it is not routed, naming the order that asks', async () => {
    const cellar = ofBoth(bothAt(broken, {}));
    cellar.order('web-22', { issue: 22, repo: WEB });
    cellar.order('web-23', { issue: 23, repo: WEB });

    // Several polls.
    await cellar.serve({ ticks: 30 });

    const said = f.lines.filter((line) => line.includes('batch web-23 is not routed: '));
    assert.equal(said.length, 1, f.lines.join('\n'));
    assert.match((said[0] ?? '').split('is not routed: ')[1] ?? '', /web-22|#22\b/);
  });

  it("folds the recorded events to the recipe and steps of the project's recipe", async () => {
    const cellar = ordered(webAt({ [FIRST]: projectStout() }));
    const folded = () => fold(cellar.events()).batches.get('12-1');
    // The recipe's last step is scheduled, so the batch holds every step it will.
    await cellar.serve({ until: () => folded()?.steps.has('open-pull-request') === true });

    const batch = folded();

    assert.equal(batch?.recipe?.name, 'stout');
    assert.deepStrictEqual(
      [...(batch?.steps.keys() ?? [])],
      ['draft', 'polish', 'taste', 'open-pull-request'],
    );
    assert.partialDeepStrictEqual(cellar.chosen('12-1'), { origin: 'project' });
  });

  /** What the status comment of order `12-1` says now. */
  const commented = (): string =>
    (f.api.comments.get(`${BREWERY}#12`) ?? []).map(({ body }) => body).join('\n');

  /** What `foedrum status` prints of the Cellar's store. */
  const statusOf = async ({ setup }: Cellar): Promise<string> => {
    const { exitCode, stdout, stderr } = await runCli(
      ['status'],
      storeCliContext(f.store, fakeRecipes({}), {
        recipes: () => setup.recipes,
        config: () => BreweryConfig.parse(JSON.parse(setup.files.config ?? '')),
      }),
    );
    assert.equal(exitCode, 0, stderr);
    return stdout;
  };

  /**
   * A restart of serve over batch `12-1`, whose recorded commit cannot be read for its first 20
   * ticks: what `read` gives before that, at the last of those ticks, and once the batch went on.
   */
  const whileUnread = async (read: (cellar: Cellar) => Promise<string> | string) => {
    const project = webAt({ [FIRST]: projectStout() });
    const cellar = ordered(project);
    await cellar.serve({ play: hang, until: () => cellar.sessionsOf('12-1').length > 0 });
    const before = await read(cellar);
    project.lost.add(FIRST);
    let waiting: Promise<string> | string = '';
    await cellar.serve({
      ticks: 80,
      onTick: (tick) => {
        if (tick !== 20) return;
        waiting = read(cellar);
        project.lost.delete(FIRST);
      },
      until: () => cellar.sessionsOf('12-1', 'taste').length > 0,
    });
    assert.ok(cellar.sessionsOf('12-1', 'taste').length > 0, cellar.story());
    return { before, waiting: await waiting, after: await read(cellar) };
  };

  it('says in the status comment that a batch waits because its files cannot be read, until they are', async () => {
    const { before, waiting, after } = await whileUnread(commented);

    assert.doesNotMatch(before, /cannot be read/);
    assert.match(waiting, /cannot be read/);
    assert.doesNotMatch(after, /cannot be read/);
  });

  it('says in foedrum status that a batch waits because its files cannot be read, until they are', async () => {
    const { before, waiting, after } = await whileUnread(statusOf);

    assert.match(before, /12-1/);
    assert.doesNotMatch(before, /cannot be read/);
    assert.match(waiting, /12-1.*cannot be read/);
    assert.doesNotMatch(after, /cannot be read/);
  });

  it("posts no line of git's error that looks like a secret in the status comment of a waiting batch", async () => {
    const key = ['ghp', 'a1B2'.repeat(9)].join('_');
    const project = webAt({ [FIRST]: projectStout() });
    const cellar = ordered(project);
    await cellar.serve({ play: hang, until: () => cellar.sessionsOf('12-1').length > 0 });
    const git: Git = async (cwd, args, options) =>
      args[0] === 'ls-tree'
        ? { code: 128, stdout: '', stderr: `fatal: bad object ${key}\n` }
        : project.git(cwd, args, options);

    await cellar.serve({ overrides: { git }, ticks: 20 });

    assert.match(commented(), /cannot be read/);
    assert.ok(!commented().includes(key), commented());
  });

  it("starts a stocktake's first attempt in the tick that records the commit its files are read at", async () => {
    const cellar = stocktaking();
    let started: boolean | undefined;

    await cellar.serve({
      onTick: () => {
        const events = cellar.events();
        if (recordedStocktake(fold(events), '12-1') === undefined) return;
        started ??= events.some(
          (event) => event.type === 'step.started' && event.batchId === '12-1',
        );
      },
      until: () => started !== undefined,
    });

    assert.equal(started, true, cellar.story());
  });

  it("reads the running batches' files before serve's driver is open", async () => {
    const project = webAt({ [FIRST]: projectStout() });
    const cellar = ordered(project);
    await cellar.serve({ play: hang, until: () => cellar.sessionsOf('12-1').length > 0 });
    const opened = (): boolean => f.lines.some((line) => line.includes('brewing for'));
    f.lines.length = 0;
    let saidBeforeRead: boolean | undefined;
    const git: Git = async (cwd, args, options) => {
      if (args[0] === 'ls-tree' && saidBeforeRead === undefined) {
        // Long enough for serve to get as far as it does without these files.
        for (let turn = 0; turn < 200; turn++) await setImmediate();
        saidBeforeRead = opened();
      }
      return project.git(cwd, args, options);
    };

    await cellar.serve({ overrides: { git }, ticks: 2 });

    assert.ok(opened(), cellar.story());
    assert.equal(saidBeforeRead, false);
  });
});

/** A repository's own `lager`, a recipe the Brewery does not have. */
const lager: Folder = folder(
  recipeFile('lager', [brewerStep('draft', 'drafter', LIGHT), { action: 'openPullRequest' }], {
    testFirst: false,
  }),
  projectWriter('drafter', 'Draft a lager.'),
);

describe("the commands that choose a recipe, over a repository's own files", () => {
  /** The commit of the base on the remote, and the one the clone's origin/main is at before a fetch. */
  const NOW = '7'.repeat(40);
  const BEHIND = '9'.repeat(40);
  let checkout: TempDir;
  let store: string;
  let clone: string;
  /** What the next reads of the base on the remote answer, one each; then `NOW` again. */
  const tips: string[] = [];
  beforeEach(() => {
    tips.length = 0;
  });

  beforeEach(() => {
    checkout = makeTempDir('project-live-cli');
    store = join(checkout.path, '.foedrum', 'index.db');
    clone = join(checkout.path, 'clones', 'web');
    for (const each of ['.foedrum', 'brewers', 'recipes']) mkdirSync(join(checkout.path, each));
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(checkout.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(checkout.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(checkout.path, 'work'), clones: { [WEB]: clone } }),
    );
    writeFileSync(join(checkout.path, 'brewers', 'cellarman.md'), brewer);
    writeFileSync(
      join(checkout.path, 'brewers', 'innkeeper.md'),
      brewerText('innkeeper', { output: { doc: 'mash-in.md', schema: 'recipeChoice' } }),
    );
    writeFileSync(join(checkout.path, 'recipes', 'porter.jsonc'), porter);
    writeFileSync(
      join(checkout.path, 'recipes', 'mash-in.jsonc'),
      recipeText('mash-in', [brewerStep(undefined, 'innkeeper', { chooses: 'recipe' })]),
    );
  });
  afterEach(() => removeTree(checkout.path));

  const write = (events: readonly Event[]): void => {
    const writer = openSqliteEventStore(store);
    try {
      append(writer, events);
    } finally {
      writer.close();
    }
  };
  const choices = () => {
    const reader = openSqliteEventStore(store, { readOnly: true });
    try {
      return reader
        .eventsAfter(0)
        .flatMap(({ event }) => (event.type === 'batch.recipe_chosen' ? [event] : []));
    } finally {
      reader.close();
    }
  };

  const orderOf12 = eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-12-27T13:00:00.000Z',
  });

  /** `foedrum` run in the checkout, over a clone whose base on the remote is `NOW`. */
  const foedrum = async (
    argv: readonly string[],
    {
      env = {},
      api = fakeGitHubApi({ login: 'ann', issues: {} }),
      own = lager,
      // What git says where the remote cannot be asked, and what a listing of a folder throws.
      noRemote = undefined as string | undefined,
      noFolder = undefined as string | undefined,
    } = {},
  ) => {
    const project = projectGit({ [clone]: { [NOW]: own, [BEHIND]: {} } });
    const gh = ghOver(api.fetch).exec;
    let fetched = false;
    const exec: ExecProcess = async (_file, args, options) => {
      const answer = (exitCode: number, stdout: string, stderr = '') => ({
        exitCode,
        stdout,
        stderr,
        output: stdout,
      });
      if (noFolder !== undefined && args[0] === 'ls-tree') throw new Error(noFolder);
      if (noRemote !== undefined && (args.includes('fetch') || args.includes('ls-remote'))) {
        return answer(128, '', noRemote);
      }
      if (args[0] === 'ls-tree' || args[0] === 'cat-file') {
        const given = options.stdin === undefined ? {} : { stdin: options.stdin };
        const { code, stdout, stderr } = await project.git(options.cwd, args, given);
        return answer(code ?? 1, stdout, stderr);
      }
      if (args.includes('fetch') && !args.some((arg) => arg.startsWith('--git-dir='))) {
        fetched = true;
      }
      // A read of the base on the remote ends with a `rev-parse` of the branch it fetched.
      const moved =
        args.includes('rev-parse') && args.includes('refs/heads/main') ? tips.shift() : undefined;
      if (moved !== undefined) return answer(0, `${moved}\n`);
      const tracked = !fetched && args.some((arg) => arg.includes('origin/main'));
      return answer(
        0,
        args.includes('--git-common-dir')
          ? `${join(clone, '.git')}\nsha1\n`
          : args.includes('ls-remote')
            ? `${NOW}\trefs/heads/main\n`
            : args.includes('rev-parse')
              ? `${tracked ? BEHIND : NOW}\n`
              : '',
      );
    };
    const login = cannedGhLogin(exec);
    return cliFromCheckout([...argv], checkout.path, {
      // gh's login is canned; what it reads of GitHub comes from the fake.
      exec: (file, args, options) =>
        file !== 'git' && args[0] === 'api' ? gh(file, args, options) : login(file, args, options),
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      user: () => 'ann',
      env,
    });
  };

  const theProjects = { recipe: 'lager', base: NOW, projectFiles: true, origin: 'project' };

  it('lets foedrum recipe find a recipe only the project has, as routing does', async () => {
    write([orderOf12]);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a light one']);

    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), theProjects);
  });

  it('records at foedrum recipe the commit it checked the recipe at, when the base moves meanwhile', async () => {
    write([orderOf12]);
    // The first read of the base gets `NOW`, and a second one would get another commit.
    tips.push(NOW, BEHIND);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a light one']);

    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), theProjects);
  });

  it('refuses at foedrum recipe a recipe only the project has once its files are turned off', async () => {
    writeFileSync(join(checkout.path, 'foedrum.jsonc'), config({}, { projectFiles: false }));
    write([orderOf12]);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a light one']);

    assert.notEqual(exitCode, 0);
    assert.match(stderr, /lager/);
    assert.deepStrictEqual(choices(), []);
  });

  it('says at foedrum recipe that the base cannot be read, not that the project recipe is unknown', async () => {
    write([orderOf12]);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a light one'], {
      noRemote: 'fatal: no route to the remote\n',
    });

    assert.notEqual(exitCode, 0);
    assert.match(stderr, new RegExp(`the base of ${WEB} could not be read`));
    assert.doesNotMatch(stderr, /no recipe lager/);
    assert.deepStrictEqual(choices(), []);
  });

  it("chooses a Brewery's recipe for a repository that turned its files off, though its folder cannot be read", async () => {
    writeFileSync(join(checkout.path, 'foedrum.jsonc'), config({}, { projectFiles: false }));
    write([orderOf12]);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'porter', 'a dark one'], {
      noFolder: 'fatal: not a tree object\n',
    });

    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), { recipe: 'porter', projectFiles: false });
  });

  it('gives the first line alone of an error of several lines when an answer is refused for unread files', async () => {
    write(asking('porter', NOW, 'brew'));

    const { exitCode, stderr } = await foedrum(['answer', '12', 'lighter'], {
      noFolder: 'git could not start\nhint: run git fsck',
    });

    assert.notEqual(exitCode, 0);
    assert.match(stderr, /cannot be read: git could not start/);
    assert.doesNotMatch(stderr, /fsck/);
  });

  it('lets an answer at the recipe question find a recipe only the project has', async () => {
    const at = '2026-12-27T12:00:00.000Z';
    const ref = { batchId: '12-1', stepId: 'innkeeper', attempt: 1 };
    write([
      orderOf12,
      recipeChosenBy.label({ batchId: '12-1', recipe: 'mash-in', reason: 'label', base: NOW }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at }),
      eventBuilders['batch.stuck']({
        batchId: '12-1',
        reason: {
          kind: 'needs_input',
          stepId: 'innkeeper',
          questions: [
            {
              q: 'Which recipe brews #12?',
              options: ['porter', 'lager'],
              recommended: 'porter',
              whyBlocking: 'no label names a recipe',
            },
          ],
        },
        options: ['answer', 'cancel'],
        at,
      }),
    ]);

    const { exitCode, stderr } = await foedrum(['answer', '12', 'lager']);

    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), theProjects);
  });

  it("orders with the Barkeeper's nip the project's own nip, under the same right", async () => {
    const own: Folder = folder(
      recipeFile('nip', [brewerStep('draft', 'drafter', LIGHT), { action: 'openPullRequest' }], {
        testFirst: false,
      }),
      projectWriter('drafter', 'Draft a nip.'),
    );
    // An empty event store: the nip is for an issue nobody ordered yet.
    write([]);
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [{ number: 12, labels: [], author: 'ann', title: 'A typo', body: 'Fix it.' }],
      },
    });
    const asBarkeeper = () =>
      foedrum(['recipe', '12', 'nip', 'a small fix', '--reason', 'it is a typo'], {
        env: { FOEDRUM_SURFACE: 'barkeeper' },
        api,
        own,
      });

    const refused = await asBarkeeper();
    assert.notEqual(refused.exitCode, 0, refused.stdout);
    assert.match(refused.stderr, /grant nipper/);
    assert.deepStrictEqual(choices(), []);

    write(grantsOf(['nipper']));
    const { exitCode, stderr } = await asBarkeeper();

    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), { ...theProjects, recipe: 'nip' });
  });

  /** The events of batch `12-1` on `recipe` at `base`, which asks `step` a question. */
  const asking = (recipe: string, base: string, step: string): Event[] => {
    const at = '2026-12-27T12:00:00.000Z';
    const ref = { batchId: '12-1', stepId: step, attempt: 1 };
    return [
      orderOf12,
      recipeChosenBy.label({
        batchId: '12-1',
        recipe,
        reason: 'label',
        base,
        projectFiles: true,
        origin: 'project',
      }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at }),
      eventBuilders['batch.stuck']({
        batchId: '12-1',
        reason: {
          kind: 'needs_input',
          stepId: step,
          questions: [
            {
              q: 'Which way?',
              options: ['lighter', 'darker'],
              recommended: 'lighter',
              whyBlocking: 'the order does not say',
            },
          ],
        },
        options: ['answer', 'cancel'],
        at,
      }),
    ];
  };
  const received = () => {
    const reader = openSqliteEventStore(store, { readOnly: true });
    try {
      return reader.eventsAfter(0).filter(({ event }) => event.type === 'input.received').length;
    } finally {
      reader.close();
    }
  };

  it("decides an answer for a running batch on a project's recipe with the files at its recorded commit", async () => {
    write(asking('lager', NOW, 'draft'));

    const { exitCode, stderr } = await foedrum(['answer', '12', 'lighter']);

    assert.equal(exitCode, 0, stderr);
    assert.equal(received(), 1);
  });

  it("gives a running batch whose recorded commit cannot be read no other version: the Brewery's recipe of its name", async () => {
    // The Brewery has a porter, and the project's files at this commit would have one too.
    write(asking('porter', '6'.repeat(40), 'brew'));

    const { exitCode } = await foedrum(['answer', '12', 'lighter']);

    assert.notEqual(exitCode, 0);
    assert.equal(received(), 0);
  });

  it("gives a running batch of a repository with no clone here no other version: the Brewery's recipe of its name", async () => {
    write(asking('porter', NOW, 'brew'));
    await removeTree(clone);

    const { exitCode } = await foedrum(['answer', '12', 'lighter']);

    assert.notEqual(exitCode, 0);
    assert.equal(received(), 0);
  });

  it("checks a recipe chosen again for a batch that committed at the commit it keeps, not at today's base", async () => {
    const ref = { batchId: '12-1', stepId: 'draft', attempt: 1 };
    const at = '2026-12-27T12:00:00.000Z';
    const [ordered, chosen] = asking('lager', NOW, 'draft');
    assert.ok(ordered && chosen);
    write([
      ordered,
      chosen,
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({
        ...ref,
        at,
        worktree: { repo: WEB, path: join(checkout.path, 'w'), branch: 'b', commit: NOW },
      }),
      eventBuilders['step.finished']({ ...ref, at, tip: CHANGED }),
      eventBuilders['batch.stuck']({ batchId: '12-1', at, options: ['retry', 'recipe', 'cancel'] }),
    ]);
    // The base on the remote has moved on to a commit with no recipe of the project's.
    tips.push(BEHIND);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a lighter one']);

    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), theProjects);
  });

  /** Batch `12-1` on `lager` at `BEHIND`, which committed, then ended by `ending`. */
  const committedThenEnded = (ending: 'cancelled' | 'on_tap'): Event[] => {
    const ref = { batchId: '12-1', stepId: 'draft', attempt: 1 };
    const at = '2026-12-27T12:00:00.000Z';
    const [ordered, chosen] = asking('lager', BEHIND, 'draft');
    assert.ok(ordered && chosen);
    return [
      ordered,
      chosen,
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({
        ...ref,
        at,
        worktree: { repo: WEB, path: join(checkout.path, 'w'), branch: 'b', commit: BEHIND },
      }),
      eventBuilders['step.finished']({ ...ref, at, tip: CHANGED }),
      ending === 'cancelled'
        ? eventBuilders['batch.cancelled']({ batchId: '12-1', at })
        : eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [] }),
    ];
  };

  for (const ending of ['cancelled', 'on_tap'] as const) {
    it(`checks a recipe for an issue ordered again after its batch was ${ending} at today's base, not at the commit that batch kept`, async () => {
      write(committedThenEnded(ending));

      const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a lighter one']);

      assert.equal(exitCode, 0, stderr);
      assert.partialDeepStrictEqual(choices().at(-1), { ...theProjects, batchId: '12-2' });
    });
  }

  it("refuses at foedrum recipe a project's recipe while the project's file of the sanitizer gives no cleaned text", async () => {
    const own: Folder = folder(
      recipeFile('lager', [brewerStep('draft', 'drafter', LIGHT), { action: 'openPullRequest' }], {
        testFirst: false,
      }),
      projectWriter('drafter', 'Draft a lager.'),
      brewerFile('sanitizer', { output: { doc: 'brew.md', schema: 'outDoc' } }),
    );
    write([orderOf12]);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a light one'], { own });

    assert.notEqual(exitCode, 0);
    assert.match(
      stderr,
      /brewers\/sanitizer\.md: the sanitizer's output\.schema must be sanitized/,
    );
    assert.deepStrictEqual(choices(), []);
  });

  /** The lager of the project with its own brewer `name`, which gives a report, not a cleaned text. */
  const lagerWithReporter = (name: string): Folder =>
    folder(
      recipeFile('lager', [brewerStep('draft', 'drafter', LIGHT), { action: 'openPullRequest' }], {
        testFirst: false,
      }),
      projectWriter('drafter', 'Draft a lager.'),
      brewerFile(name, { output: { doc: 'brew.md', schema: 'outDoc' } }),
    );

  it("holds the project's file of the sanitizer that foedrum.jsonc names, not of the default name", async () => {
    writeFileSync(join(checkout.path, 'foedrum.jsonc'), config({ sanitizerBrewer: 'scrubber' }));
    // The Brewery's own sanitizer, which the setting must name.
    writeFileSync(
      join(checkout.path, 'brewers', 'scrubber.md'),
      brewerText('scrubber', { output: { doc: 'sanitized.md', schema: 'sanitized' } }),
    );
    write([orderOf12]);

    const refused = await foedrum(['recipe', '12', 'lager', 'a light one'], {
      own: lagerWithReporter('scrubber'),
    });
    assert.notEqual(refused.exitCode, 0);
    assert.match(refused.stderr, /brewers\/scrubber\.md: the sanitizer's output\.schema/);
    assert.deepStrictEqual(choices(), []);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'lager', 'a light one'], {
      own: lagerWithReporter('sanitizer'),
    });
    assert.equal(exitCode, 0, stderr);
    assert.partialDeepStrictEqual(choices().at(-1), theProjects);
  });

  it('says why the files of a running batch could not be read when its answer is refused', async () => {
    write(asking('porter', '6'.repeat(40), 'brew'));

    const { exitCode, stderr } = await foedrum(['answer', '12', 'lighter']);

    assert.notEqual(exitCode, 0);
    assert.match(stderr, new RegExp(`the files of ${WEB} at ${'6'.repeat(40)} cannot be read: `));
  });

  it('says that the repository has no clone here when a running batch of it is answered', async () => {
    write(asking('porter', NOW, 'brew'));
    await removeTree(clone);

    const { exitCode, stderr } = await foedrum(['answer', '12', 'lighter']);

    assert.notEqual(exitCode, 0);
    assert.match(
      stderr,
      new RegExp(`the files of ${WEB} at ${NOW} cannot be read: ${WEB} has no clone here`),
    );
  });
});

describe("foedrum brew over a repository's own files", () => {
  const f = brewFixture();

  it('finds a recipe only the project has, as routing does', async () => {
    f.setup = projectSetup(f.dir.path);
    const issue = f.api.issue(BREWERY, 12);
    assert.ok(issue);
    issue.labels = ['recipe:lager'];
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: lager } });
    const push = () => fakeBranchPush({ baseTip: async () => FIRST });

    const code = await runBrew(
      f.setup,
      f.shell(behave.succeed(), { git: project.git, push }),
      request,
    );

    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(f.started.includes('draft#1'), f.lines.join('\n'));
    assert.equal(f.log().state().batches.get('12-1')?.recipe?.name, 'lager');
  });

  it("reads no files of today's base for a batch already chosen at an earlier commit", async () => {
    f.setup = projectSetup(f.dir.path);
    const issue = f.api.issue(BREWERY, 12);
    assert.ok(issue);
    issue.labels = ['recipe:lager'];
    append(f.store, [
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-10-22T13:00:00.000Z',
      }),
      recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'lager',
        reason: 'label',
        base: FIRST,
        projectFiles: true,
        origin: 'project',
      }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'draft',
        attempt: 1,
        deadlineAt: '2026-10-22T13:00:00.000Z',
      }),
    ]);
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: lager, [LATER]: lager } });
    const push = () => fakeBranchPush({ baseTip: async () => LATER });

    const code = await runBrew(
      f.setup,
      f.shell(behave.succeed(), { git: project.git, push }),
      request,
    );

    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual([...new Set(project.listed)], [`${WEB_CLONE} ${FIRST}`]);
  });

  it('writes no waiting comment of a batch its driver lets be', async () => {
    f.setup = projectSetup(f.dir.path);
    const issue = f.api.issue(BREWERY, 12);
    assert.ok(issue);
    issue.labels = ['recipe:lager'];
    append(f.store, [
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-10-22T13:00:00.000Z',
      }),
      recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'lager',
        reason: 'label',
        base: FIRST,
        projectFiles: true,
        origin: 'project',
      }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'draft',
        attempt: 1,
        deadlineAt: '2026-10-22T13:00:00.000Z',
      }),
    ]);
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: lager } });
    project.lost.add(FIRST);
    /** The status comment after a driver that goes on as `holds` says applied the effects due. */
    const commentedBy = async (holds: boolean): Promise<string> => {
      const shell = f.shell(behave.succeed(), { git: project.git });
      // A lock of its own for each driver, as closing the one before released its lock.
      const opened = { lock: fakeLock('ann') };
      try {
        const { driver } = await wireDriver(f.setup, shell, opened, {
          takes: () => true,
          holds: () => holds,
          say: (line) => f.lines.push(line),
          report: () => {},
        });
        await driver.applyEffects();
      } finally {
        closeOpened(opened);
      }
      return (f.api.comments.get(`${BREWERY}#12`) ?? []).map(({ body }) => body).join('\n');
    };

    assert.doesNotMatch(await commentedBy(false), /cannot be read/);
    assert.match(await commentedBy(true), /cannot be read/);
  });

  it('says once why a batch waits when its recorded commit cannot be read, and goes on when it can be', async () => {
    f.setup = projectSetup(f.dir.path);
    const issue = f.api.issue(BREWERY, 12);
    assert.ok(issue);
    issue.labels = ['recipe:lager'];
    const ref = { batchId: '12-1', stepId: 'draft', attempt: 1 };
    append(f.store, [
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-10-22T13:00:00.000Z',
      }),
      recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'lager',
        reason: 'label',
        base: FIRST,
        projectFiles: true,
        origin: 'project',
      }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-22T13:00:00.000Z' }),
    ]);
    const project = projectGit({ [WEB_CLONE]: { [FIRST]: lager } });
    project.lost.add(FIRST);
    let ticks = 0;
    const shell = f.shell(behave.succeed(), {
      git: project.git,
      wait: async () => {
        ticks++;
        // Some ticks later the commit can be read again.
        if (ticks === 4) project.lost.delete(FIRST);
        if (ticks > 20) assert.fail(`brew did not stop:\n${f.lines.join('\n')}`);
      },
    });

    const code = await runBrew(f.setup, shell, request);

    assert.equal(code, 0, f.lines.join('\n'));
    const said = f.lines.filter((line) => /#12 waits: .*cannot be read/.test(line));
    assert.equal(said.length, 1, f.lines.join('\n'));
    assert.ok(f.started.includes('draft#1'), f.lines.join('\n'));
  });
});
