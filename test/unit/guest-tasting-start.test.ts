// Where the guest-tasting recipe's attempts start and what its Tasters read: every attempt of a
// claimed pull request's batch starts at the head a person approved, never at the base as it stands
// (the base moves while a stranger's head waits), and a Taster reads the change from the base to
// that head. The real default recipe on a fake runner, fake worktrees and a fake git: no process.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { type LoadedRecipes, loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { type FakeWorktrees, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { claudeModels } from '../helpers/models.ts';
import { APPROVED_HEAD, claimOrigin } from '../helpers/pull-request-claim.ts';

const now = new Date('2026-12-18T12:00:00.000Z');
const HEAD = APPROVED_HEAD;
/** The tip of the base now, which has moved on since the pull request was approved. */
const BASE_TIP = 'd'.repeat(40);
const batchId = 'web-7';
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

const loaded = (): Extract<LoadedRecipes, { valid: true }> => {
  const result = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

/** A runner whose attempts all end at once, done, and that records the attempts it started. */
const instantRunner = () => {
  const started: AttemptStart['ref'][] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const ended = Promise.resolve<AttemptEnd>({ ending: succeeded });
      return { ended, stop: () => {} };
    },
    progress: () => undefined,
  };
  return { runner, started };
};

/** The commits a fake manager was asked to read, in the order it was asked, however it was asked. */
const commitsRead = (manager: FakeWorktrees): string[] =>
  manager.calls.flatMap((call) => {
    switch (call.kind) {
      case 'create':
        return [call.base];
      case 'fromCommit':
        return [call.sha];
      case 'recreate':
        return [call.commit];
      case 'checkout':
        return [call.target.kind === 'new' ? call.target.base : call.target.commit];
      case 'clean':
        return [];
      default: {
        const unknown: never = call;
        throw new Error(`Unknown call ${JSON.stringify(unknown)}`);
      }
    }
  });

describe('the attempts of a batch that claimed a pull request, on the driver', () => {
  let store: EventStore;
  let log: CommandLog;
  let web: FakeWorktrees;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes: loaded().recipes });
    web = fakeWorktrees({ root: 'web-attempts', baseTip: () => BASE_TIP });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** `foedrum pr` ordered acme/web#7 at HEAD (or a plain order, unclaimed), brewed with `recipe`. */
  const order = (recipe: string, claimed: boolean): void => {
    const ordered = {
      kind: 'order_again',
      batchId,
      order: { issue: 7, repo: 'acme/web' },
      by: 'ada',
      via: 'terminal',
      ...(claimed ? { claimedPullRequest: claimOrigin(HEAD) } : {}),
    } as const;
    assert.equal(log.issue(ordered, now).kind, 'accepted');
    const route = { kind: 'route', batchId, recipe, reason: 'label', source: 'label' } as const;
    const routed = log.issue(route, now);
    assert.equal(routed.kind, 'accepted', JSON.stringify(routed));
  };

  const open = async (runner: BrewerRunner, more: Partial<DriverOptions> = {}) => {
    const driver = await openDriver({
      store,
      runner,
      recipes: loaded().recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/web', base: 'origin/main', manager: web }],
      ...more,
    });
    drivers.push(driver);
    return driver;
  };

  it('starts every attempt of the guest recipe at the approved head, never at the base', async () => {
    const recipe = loaded().recipes.find('guest-tasting');
    assert.ok(recipe !== undefined, 'the defaults ship no recipe guest-tasting');
    order('guest-tasting', true);
    const { runner, started } = instantRunner();
    const driver = await open(runner);
    // Drive until the batch stops starting attempts.
    for (let round = 0, before = -1; round < 30 && before !== started.length; round++) {
      before = started.length;
      await driver.drive();
    }
    const steps = started.map(({ stepId }) => stepId);
    const brewers = loaded().brewers;
    assert.ok(
      steps.some((id) => brewers.find('guest-tasting', id)?.brewer.name === 'taster'),
      `no Taster started: ${steps.join(', ')}`,
    );
    assert.ok(
      steps.some((id) => loaded().checks.find('guest-tasting', id) !== undefined),
      `no check step started: ${steps.join(', ')}`,
    );
    const read = commitsRead(web);
    assert.ok(read.length >= steps.length, `${read.length} reads for ${steps.length} attempts`);
    assert.deepEqual(
      read.filter((commit) => commit !== HEAD),
      [],
      `a step started at a commit that is not the approved head: ${read.join(', ')}`,
    );
    assert.deepEqual(
      web.calls.filter((call) => call.kind === 'create'),
      [],
    );
  });

  it('starts the first attempt of a batch that claimed no pull request at the base: regression test', async () => {
    order('nip', false);
    const { runner } = instantRunner();
    const driver = await open(runner);
    await driver.drive();
    // The first worktree it made, after the clean the driver starts with.
    const made = web.calls.filter((call) => call.kind !== 'clean');
    assert.equal(made[0]?.kind, 'create');
    assert.deepEqual(commitsRead(web).slice(0, 1), ['origin/main']);
  });
});

describe("the change a guest Taster reads, from the base to the pull request's head", () => {
  const worktree = join('/work', 'acme.web', 'attempts', batchId, 'taste', '1');

  /** What a Taster step's prompt holds when its worktree is at HEAD, and the git it asked of. */
  const promptOf = async (recipe: string, stepId: string) => {
    const calls: string[][] = [];
    const git: Git = async (_cwd, args) => {
      calls.push([...args]);
      if (args.includes('log')) return { code: 0, stdout: 'abc1234 Bump zod\n', stderr: '' };
      if (args.includes('diff')) {
        return { code: 0, stdout: 'diff --git a/package.json b/package.json\n', stderr: '' };
      }
      // Anything else git is asked (the merge base of the base and the head, its tip) is the base.
      return { code: 0, stdout: `${BASE_TIP}\n`, stderr: '' };
    };
    const ref = { batchId, stepId, attempt: 1 };
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId,
        order: { issue: 7, repo: 'acme/web' },
        claimedPullRequest: claimOrigin(HEAD),
        routeBy: '2026-12-18T13:00:00.000Z',
      }),
      recipeChosenBy.label({ batchId, recipe, reason: 'a claimed pull request' }),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-12-18T13:00:00.000Z' }),
      eventBuilders['step.started']({
        ...ref,
        at: now.toISOString(),
        session: { id: randomUUID(), agent: 'claude_sub', worktree },
        worktree: {
          repo: 'acme/web',
          path: worktree,
          branch: `foedrum/${batchId}/${stepId}/1`,
          commit: HEAD,
        },
      }),
    ];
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
      orderText: async () => 'Review the pull request.',
      orderComments: async () => [],
      git,
      files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
      random: () => Buffer.alloc(32, 7),
    });
    const { prompt } = await plans.plan({ ref, limits: plans.limits(ref) });
    return { prompt, calls };
  };

  /** The first Taster step of the guest recipe. */
  const taster = () => {
    const { recipes, brewers } = loaded();
    const recipe = recipes.find('guest-tasting');
    assert.ok(recipe !== undefined, 'the defaults ship no recipe guest-tasting');
    const stepId = recipe.steps.find(
      (id) => brewers.find('guest-tasting', id)?.brewer.name === 'taster',
    );
    assert.ok(stepId !== undefined, 'guest-tasting has no Taster step');
    return stepId;
  };

  it('gives the Taster the commits and the diff from the base to the head, never the empty range from the head to itself', async () => {
    const { prompt, calls } = await promptOf('guest-tasting', taster());
    assert.ok(
      prompt.includes(`source="the change since commit ${BASE_TIP}" name="change">`),
      'the prompt does not hold the change since the base',
    );
    assert.ok(!prompt.includes(`the change since commit ${HEAD}`), 'the change starts at the head');
    assert.match(prompt, /diff --git a\/package\.json/);
    const diff = calls.find((args) => args.includes('diff'));
    assert.deepEqual(diff?.slice(-2), [BASE_TIP, HEAD]);
    const logged = calls.find((args) => args.includes('log'));
    assert.equal(logged?.at(-1), `${BASE_TIP}..${HEAD}`);
  });
});
