// What a kept answer about a repository's broken files reaches beyond serve's own routing (`foedrum
// recipe`, `foedrum brew`, a planner's recipe lists and rack's archive), and what the Barkeeper's
// cancel at the question is held to. git, GitHub, the worktrees and the sessions are fakes, so no
// process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runBrew } from '../../src/cli/brew.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { BROKEN_QUESTION } from '../../src/engine/broken-project.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { finishedGroups } from '../../src/engine/rack.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { append, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { type Folder, projectGit } from '../helpers/project-git.ts';
import {
  API,
  API_CLONE,
  BREWERY,
  brewery,
  FIRST,
  folder,
  LIGHT,
  projectCellar,
  projectSetup,
  projectStout,
  projectWriter,
  promptOf,
  type Session,
  WEB,
  WEB_CLONE,
} from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, config, recipe } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { lensFile } from '../helpers/shelf.ts';
import { plannedOrder } from '../helpers/stocktake-walk.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** A repository whose `stout` does not load, which the Brewery has a version of. */
const brokenStout: Folder = { ...projectStout(), 'recipes/stout.jsonc': '{\n' };

type Cellar = ReturnType<typeof projectCellar>;

const asks = (cellar: Cellar): boolean =>
  cellar
    .events()
    .some((event) => event.type === 'batch.stuck' && event.reason.kind === 'broken_project');

const replace = (cellar: Cellar, batchId: string): void => {
  const decision = cellar.log().issue(
    {
      kind: 'answer',
      batchId,
      by: 'ann',
      via: 'terminal',
      answers: [{ q: BROKEN_QUESTION, answer: 'replace' }],
    },
    cellar.now(),
  );
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
};

/** The files a choice of `batchId`'s recipe recorded as replaced. */
const replacedOf = (events: readonly Event[], batchId: string): string[] | undefined =>
  events
    .flatMap((event) => (event.type === 'batch.recipe_chosen' ? [event] : []))
    .findLast((event) => event.batchId === batchId)
    ?.replaced?.files.map(({ path }) => path);

const STOUT_PATH = '.foedrum/recipes/stout.jsonc';

describe('foedrum brew on a repository whose files are broken', () => {
  const f = serveFixture();

  const project = () => projectGit({ [WEB_CLONE]: { [FIRST]: brokenStout } });

  const brew = async (cellar: Cellar, target: { issue: number; alias?: string }) => {
    f.controller = new AbortController();
    // A serve before this one released its lock.
    f.lock = fakeLock('cellar');
    let ticks = 0;
    const shell = f.shell({
      git: project().git,
      clock: () => new Date(cellar.now().getTime() + ticks * 5_000),
      wait: async () => {
        ticks += 1;
        if (ticks > 20) f.controller.abort();
      },
      worktrees: async () => fakeWorktrees({ root: join(f.dir.path, 'brewed') }),
      push: () => fakeBranchPush({ baseTip: async () => FIRST }),
      runner: () => fakeBrewerRunner(() => behave.succeed()),
    });
    // The owner the fake lock is for.
    return runBrew(cellar.setup, shell, { target, owner: 'cellar', by: 'ann', via: 'terminal' });
  };

  it('brews a later order on the kept answer', async () => {
    const cellar = projectCellar(f, { setup: projectSetup(f.dir.path), project: project() });
    cellar.order('12-1', { issue: 12 });
    await cellar.serve({ ticks: 20 });
    assert.ok(asks(cellar), cellar.story());
    replace(cellar, '12-1');
    cellar.order('13-1', { issue: 13 });

    await brew(cellar, { issue: 13 });

    assert.deepStrictEqual(replacedOf(cellar.events(), '13-1'), [STOUT_PATH], f.lines.join('\n'));
  });

  it('does not say it routed a claimed issue whose route asked about the files', async () => {
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [],
        [WEB]: [
          {
            number: 13,
            labels: ['foedrum', 'recipe:stout'],
            author: 'ann',
            title: 'Dark',
            body: 'Add it.',
          },
        ],
      },
    });
    const setup = projectSetup(f.dir.path, {
      settings: { [WEB]: { alias: 'web', intake: { labels: ['foedrum'] } } },
    });
    const cellar = projectCellar(f, { setup, project: project() });

    await brew(cellar, { alias: 'web', issue: 13 });

    assert.ok(asks(cellar), f.lines.join('\n'));
    assert.doesNotMatch(f.lines.join('\n'), /routed .* to the recipe/);
  });
});

describe('the commands after and at a question about broken files', () => {
  const f = serveFixture();
  let checkout: TempDir;
  let clone: string;

  beforeEach(() => {
    checkout = makeTempDir('broken-project-choices');
    clone = join(checkout.path, 'clones', 'web');
    for (const each of ['.foedrum', 'brewers', 'recipes']) mkdirSync(join(checkout.path, each));
    mkdirSync(clone, { recursive: true });
    writeFileSync(join(checkout.path, 'foedrum.jsonc'), config());
    writeFileSync(
      join(checkout.path, '.foedrum', 'local.jsonc'),
      JSON.stringify({ workRoot: join(checkout.path, 'work'), clones: { [WEB]: clone } }),
    );
    writeFileSync(join(checkout.path, 'brewers', 'cellarman.md'), brewer);
    writeFileSync(join(checkout.path, 'recipes', 'stout.jsonc'), recipe);
  });
  afterEach(() => removeTree(checkout.path));

  const storeFile = () => join(checkout.path, '.foedrum', 'index.db');

  const write = (events: readonly Event[]): void => {
    const writer = openSqliteEventStore(storeFile());
    try {
      append(writer, events);
    } finally {
      writer.close();
    }
  };

  const written = (): Event[] => {
    const reader = openSqliteEventStore(storeFile(), { readOnly: true });
    try {
      return eventsOf(reader);
    } finally {
      reader.close();
    }
  };

  /** The ledger of a serve whose order `12-1` asked, with `13-1` waiting, in the checkout. */
  const ledger = async (): Promise<void> => {
    const cellar = projectCellar(f, {
      setup: projectSetup(f.dir.path),
      project: projectGit({ [WEB_CLONE]: { [FIRST]: brokenStout } }),
    });
    cellar.order('12-1', { issue: 12 });
    cellar.order('13-1', { issue: 13 });
    await cellar.serve({ ticks: 20 });
    assert.ok(asks(cellar), cellar.story());
    write(cellar.events());
  };

  /**
   * `foedrum` run in the checkout, over a clone whose base holds `brokenStout`, on a GitHub where
   * the Brewery's issue 12 has `labels`.
   */
  const foedrum = async (
    argv: readonly string[],
    {
      labels = [],
      env = {},
      calls = [],
    }: { labels?: string[]; env?: Record<string, string>; calls?: string[] } = {},
  ) => {
    const project = projectGit({ [clone]: { [FIRST]: brokenStout } });
    const issues = [12, 13].map((number) => ({
      number,
      labels,
      author: 'ann',
      title: 'Dark',
      body: 'Add it.',
    }));
    const api = fakeGitHubApi({ login: 'ann', issues: { [BREWERY]: issues } });
    const gh = ghOver(api.fetch).exec;
    const exec: ExecProcess = async (_file, args, options) => {
      const done = (exitCode: number, stdout: string, stderr = '') => ({
        exitCode,
        stdout,
        stderr,
        output: stdout,
      });
      const at = args.findIndex((arg) => arg === 'ls-tree' || arg === 'cat-file');
      if (at >= 0) {
        const given = options.stdin === undefined ? {} : { stdin: options.stdin };
        const { code, stdout, stderr } = await project.git(clone, args.slice(at), given);
        return done(code ?? 1, stdout, stderr);
      }
      if (args.includes('--git-common-dir')) return done(0, `${join(clone, '.git')}\nsha1\n`);
      if (args.includes('ls-remote')) return done(0, `${FIRST}\trefs/heads/main\n`);
      return done(0, args.includes('rev-parse') ? `${FIRST}\n` : '');
    };
    const login = cannedGhLogin(exec);
    return cliFromCheckout([...argv], checkout.path, {
      exec: (file, args, options) => {
        if (file === 'git' || args[0] !== 'api') return login(file, args, options);
        calls.push(args.join(' '));
        return gh(file, args, options);
      },
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      user: () => 'ann',
      env,
    });
  };

  it('chooses a recipe for a later order on the kept answer with foedrum recipe', async () => {
    await ledger();
    const answered = await foedrum(['answer', '12', 'replace']);
    assert.equal(answered.exitCode, 0, answered.stderr);

    const { exitCode, stderr } = await foedrum(['recipe', '13', 'stout', 'brew it now']);

    assert.equal(exitCode, 0, stderr);
    assert.deepStrictEqual(replacedOf(written(), '13-1'), [STOUT_PATH]);
  });

  it('asks the files a batch built its commits on of foedrum recipe, though no answer holds now', async () => {
    const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
    const replaced = {
      files: [{ path: STOUT_PATH, instead: 'brewery' as const }],
      via: 'terminal' as const,
    };
    write([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
      recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'stout',
        base: FIRST,
        projectFiles: true,
        replaced,
      }),
      eventBuilders['step.scheduled'](ref),
      eventBuilders['step.started']({
        ...ref,
        worktree: { repo: WEB, path: '/work/brew', branch: 'b', commit: FIRST },
      }),
      eventBuilders['step.finished']({ ...ref, tip: 'c'.repeat(40) }),
      eventBuilders['batch.stuck']({ batchId: '12-1', options: ['retry', 'recipe', 'cancel'] }),
    ]);

    const { exitCode, stderr } = await foedrum(['recipe', '12', 'stout', 'once more']);

    assert.equal(exitCode, 0, stderr);
    assert.deepStrictEqual(replacedOf(written(), '12-1'), [STOUT_PATH]);
  });

  it("reads no label of the issue for a Barkeeper's answer again, which ends no order", async () => {
    await ledger();
    write(grantsOf(['retry']));
    const calls: string[] = [];

    const { exitCode, stderr } = await foedrum(['answer', '12', 'again', '--reason', REASON], {
      env: { FOEDRUM_SURFACE: 'barkeeper' },
      calls,
    });

    assert.equal(exitCode, 0, stderr);
    assert.deepStrictEqual(
      calls.filter((call) => call.includes('issues/12')),
      [],
    );
  });

  /** `foedrum answer 12 cancel` of a Barkeeper with the cancel right, the issue with `labels`. */
  const barkeeperCancels = async (labels: string[]) => {
    await ledger();
    write(grantsOf(['cancel']));
    return foedrum(['answer', '12', 'cancel', '--reason', REASON], {
      labels,
      env: { FOEDRUM_SURFACE: 'barkeeper' },
    });
  };

  it('refuses the Barkeeper a cancel of an order whose recipe a person chose by label', async () => {
    const { exitCode, stderr } = await barkeeperCancels(['recipe:stout']);

    assert.notEqual(exitCode, 0);
    assert.match(stderr, /chose the recipe/);
    assert.equal(fold(written()).batches.get('12-1')?.lane.kind, 'stuck');
  });

  it('takes that cancel of the Barkeeper where the issue has no recipe label', async () => {
    const { exitCode, stderr } = await barkeeperCancels([]);

    assert.equal(exitCode, 0, stderr);
    assert.equal(fold(written()).batches.get('12-1')?.lane.kind, 'cancelled');
  });
});

/** A sound `lager` of `acme/api`'s own, beside a `stout` of it that does not load. */
const brokenApi: Folder = {
  ...folder(
    recipeFile('porter', [brewerStep('brew', 'cellarman', LIGHT), { action: 'openPullRequest' }], {
      testFirst: false,
    }),
  ),
  'recipes/stout.jsonc': '{\n',
};

/** The commit a Brewery order's checkouts are at. */
const CHECKOUT = '3'.repeat(40);

/** The Brewery's files, with a recipe that plans an order over several repositories. */
const planning = () =>
  brewery({
    recipes: [
      recipeFile(
        'breakdown',
        [
          brewerStep('plan', 'brewmaster', LIGHT),
          brewerStep('taste', 'taster', {
            ...LIGHT,
            lens: 'plan/scope',
            onFindings: { goto: 'plan', maxRounds: 1 },
          }),
        ],
        { testFirst: false },
      ),
    ],
    brewers: [
      brewerFile('brewmaster', {
        output: { doc: 'plan.md', schema: 'plan' },
        inputs: ['order', 'recipes', 'repositories'].map((name) => ({ name, from: name })),
      }),
      projectWriter('idler', 'Idle.'),
    ],
    lenses: [lensFile('plan/scope', 'Mind the scope.\n')],
  });

/** Whether the planner of `session` may plan a sub-order of `acme/api` on its `porter`. */
const takesPorter = (session: Session): boolean =>
  session.limits.outDoc.schema.safeParse({
    status: 'done',
    summary: 'Planned',
    assumptions: [],
    subOrders: [
      plannedOrder('one', {
        repo: API,
        recipe: 'porter',
        touches: [{ path: 'src/one.ts', new: true }],
      }),
    ],
  }).success;

describe("a planner's recipe lists and an answer about broken files", () => {
  const f = serveFixture();

  /** A Cellar of two repositories where `acme/api`'s order has asked about its files. */
  const asking = async () => {
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        [BREWERY]: [
          { number: 12, labels: [], author: 'ann', title: 'Dark', body: 'Add a dark theme.' },
        ],
        [WEB]: [],
        [API]: [{ number: 21, labels: [], author: 'alice', title: 'Dark', body: 'Add it.' }],
      },
    });
    const setup = projectSetup(f.dir.path, { repositories: [WEB, API], files: planning() });
    const commits = (own: Folder) => ({ [FIRST]: own, [CHECKOUT]: own });
    const project = projectGit({
      [WEB_CLONE]: commits(projectStout()),
      [API_CLONE]: commits(brokenApi),
    });
    const cellar = projectCellar(f, { setup, project, commit: CHECKOUT });
    const git: typeof project.git = async (cwd, args, options) =>
      args[0] === 'rev-parse'
        ? { code: 0, stdout: `${FIRST}\n`, stderr: '' }
        : project.git(cwd, args, options);
    const serve = (until: () => boolean) =>
      cellar.serve({ until, play: () => new Promise<never>(() => {}), overrides: { git } });
    cellar.order('api-21', { issue: 21, repo: API });
    await serve(() => asks(cellar));
    assert.ok(asks(cellar), cellar.story());
    /** Plans a Brewery order, and gives its planner's session. */
    const plan = async (): Promise<Session> => {
      cellar.order('12-1', { issue: 12 }, 'breakdown');
      await serve(() => cellar.sessionsOf('12-1').length > 0);
      return cellar.session('12-1', 'plan');
    };
    return { cellar, plan };
  };

  it('lists the recipes of a repository on the kept answer, and takes a plan of one', async () => {
    const { cellar, plan } = await asking();
    replace(cellar, 'api-21');

    const planner = await plan();

    assert.match(promptOf(planner), /\bporter\b/);
    assert.equal(takesPorter(planner), true);
  });

  it('holds a plan to the lists its planner was given, whatever was answered since', async () => {
    const { cellar, plan } = await asking();
    const planner = await plan();
    assert.doesNotMatch(promptOf(planner), /\bporter\b/);

    replace(cellar, 'api-21');

    assert.equal(takesPorter(planner), false);
  });
});

const stopAbout = (repo: string): StuckReason => ({
  kind: 'broken_project',
  repo,
  commit: FIRST,
  digest: 'd',
  files: [{ path: STOUT_PATH, problem: 'not JSON', instead: 'brewery' }],
  more: 0,
  askedAt: '2026-10-15T12:00:00.000Z',
});

/** The order `batchId` of the Brewery's issue `issue`, asking about the files of `acme/web`. */
const asked = (batchId: string, issue: number, by?: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue },
    ...(by === undefined ? {} : { by, via: 'terminal' }),
  }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: stopAbout('acme/web'),
    options: ['answer', 'cancel'],
  }),
];

describe("the Barkeeper's cancel at broken files", () => {
  const context: Context = {
    now: new Date('2026-10-15T12:00:01.000Z'),
    reminderMs: 48 * hour,
    routingMs: hour,
    recipes: fakeRecipes({}),
  };

  const cancels = (by?: string) =>
    decide(
      fold([eventBuilders['right.granted']({ kind: 'cancel' }), ...asked('b1', 12, by)]),
      {
        kind: 'answer',
        batchId: 'b1',
        by: 'ada',
        via: 'barkeeper',
        answers: [{ q: BROKEN_QUESTION, answer: 'cancel' }],
        barkeeperReason: REASON,
      },
      context,
    );

  it('is refused for an order a person placed by hand, and taken for one nobody did', () => {
    const byHand = cancels('grace');

    assert.match(byHand.kind === 'refused' ? byHand.reason : byHand.kind, /ordered it by hand/);
    assert.equal(cancels().kind, 'accepted');
  });
});

describe('a recipe chosen again', () => {
  it('drops the files replaced for the choice before', () => {
    const replaced = {
      files: [{ path: STOUT_PATH, instead: 'brewery' as const }],
      via: 'terminal' as const,
    };
    const first = [
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 12 } }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'stout', replaced }),
    ];
    assert.deepStrictEqual(fold(first).batches.get('b1')?.replaced, replaced);

    const again = fold([...first, recipeChosenBy.human({ batchId: 'b1', recipe: 'stout' })]);

    assert.equal(again.batches.get('b1')?.replaced, undefined);
  });
});

describe('rack and a kept answer about broken files', () => {
  /** `batchId`, answered `replace`, and on tap with its issue closed. */
  const answeredAndDone = (batchId: string, issue: number): Event[] => [
    ...asked(batchId, issue),
    eventBuilders['batch.resumed']({
      batchId,
      action: 'answer',
      routeBy: '2026-10-15T13:00:00.000Z',
      replaced: true,
    }),
    recipeChosenBy.label({ batchId, recipe: 'stout' }),
    eventBuilders['batch.on_tap']({ batchId, pullRequests: [] }),
    eventBuilders['effect.applied']({ key: JSON.stringify([batchId, 'close.comment']), result: 1 }),
    eventBuilders['effect.applied']({
      key: JSON.stringify([batchId, 'close.issue']),
      result: null,
    }),
  ];

  const finished = (events: readonly Event[]): string[] =>
    finishedGroups(fold(events), new Date('2027-01-01T00:00:00.000Z'), fakeRecipes({}), [
      { repo: 'acme/web' },
    ]).flatMap((group) => group.map(({ id }) => id));

  it("keeps the batch whose answer is the repository's latest, and lets an earlier one go", () => {
    const first = answeredAndDone('b1', 12);

    assert.deepStrictEqual(finished(first), []);
    assert.deepStrictEqual(finished([...first, ...answeredAndDone('b2', 13)]), ['b1']);
  });
});
