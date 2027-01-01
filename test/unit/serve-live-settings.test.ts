// `foedrum serve` takes over changed files of its Brewery while it runs: all of them together, from
// the next step on, each change said, a mistake named and the last good settings kept. An in-memory
// store, fake worktrees, a fake GitHub and files held in memory; the test drives each tick and the
// clock, and ends each attempt itself.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { QUIET_MS } from '../../src/cli/live-settings.ts';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import { type ServeInputs, serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { repositoryChecks } from '../helpers/brewery-config.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeApiIssue, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { agentsFile } from '../helpers/models.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { ruleText } from '../helpers/rule-file.ts';
import { brewer, config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { ownCopy, TURNED_OFF } from '../helpers/turned-off.ts';

type Files = ServeInputs['files'];

const passing = { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };

/** A brewer step `id` of the cellarman on `level`. */
const step = (id: string, level: 'light' | 'standard' = 'light') =>
  brewerStep(id, 'cellarman', { model: level, effort: 'small' });

/** The file of the recipe `name` with `steps`, then its pull request. */
const recipeFile = (name: string, steps: readonly unknown[]) => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(name, [...steps, { action: 'openPullRequest' }], { testFirst: false }),
});
const stout = (...steps: readonly unknown[]) =>
  recipeFile('stout', steps.length === 0 ? [step('first'), step('second')] : steps);

/**
 * The cellarman's file, whose instructions start with `words` and end with its house rules, with a
 * deadline past the hour a test's clock may move.
 */
const cellarman = (words: string) => ({
  path: 'brewers/cellarman.md',
  text: brewer
    .replace('"deadline": "10m"', '"deadline": "3h"')
    .replace('"maxAttempts": 1', '"maxAttempts": 1,\n  "houseYeast": true')
    .replace('Brew the order in {order}.', `${words} {order}.\n{houseYeast}`),
});

/** A level's model of the agent the Brewery starts with, and of the one a test switches to. */
const SUB = { light: 'sub-light', standard: 'sub-standard' };
const API = { light: 'api-light', standard: 'api-standard' };

const modelsFile = (
  sub: Record<string, unknown> = {},
  others: Record<string, Record<string, unknown>> = {
    claude_api: { models: API, efforts: { small: 'low' } },
  },
): string =>
  agentsFile({ claude_sub: { models: SUB, efforts: { small: 'low' }, ...sub }, ...others });

const rule = (body: string) => ({
  path: 'house-yeast/one-rule.md',
  text: ruleText('one-rule', body),
});

const order = (number: number, more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number,
  labels: ['recipe:stout'],
  author: 'ann',
  body: 'Add it.',
  ...more,
});

/** An attempt the fake runner started, which the test plans and ends. */
interface Attempt {
  start: AttemptStart;
  plan: () => Promise<AttemptPlan>;
  succeed: () => void;
  /** Ends it failed after claude started, as one a retry can pass. */
  fail: () => void;
  stopped: boolean;
}

describe('runServe: the settings taken over while serve runs', () => {
  let running: (() => Promise<unknown>) | undefined;
  // Before the fixture's hook, so serve ends before the folder goes, also after a failed assertion.
  afterEach(async () => {
    await running?.();
    running = undefined;
  });
  const f = serveFixture();

  /** The files the Brewery starts with, `fields` of foedrum.jsonc on top. */
  const files = (fields: Record<string, unknown> = {}, more: Partial<Files> = {}): Files => ({
    config: config({ pollEvery: '30s', ...fields }),
    local: local({ workRoot: f.dir.path }),
    models: modelsFile(),
    brewery: { recipes: [stout()], brewers: [cellarman('Brew the order in')] },
    houseYeast: [rule('Keep the old rule.')],
    ...more,
  });
  /** foedrum.jsonc as a person saves it with `fields` changed. */
  const saved = (fields: Record<string, unknown> = {}, web: Record<string, unknown> = {}) =>
    config({ pollEvery: '30s', ...fields }, web);

  const state = () => createCommandLog({ store: f.store, recipes: f.setup.recipes }).state();
  const said = (text: string): number =>
    f.lines.filter((line) => line === `foedrum serve: ${text}`).length;
  const lines = (pattern: RegExp): string[] => f.lines.filter((line) => pattern.test(line));
  const agents = (): string[] =>
    f.store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.started' && event.session !== undefined ? [event.session.agent] : [],
      );

  /**
   * Serve over `start` with the order of issue 12 routed to stout. It waits after each tick until
   * the test asks for the next one.
   */
  const serving = async (
    start: Files,
    issues: FakeApiIssue[] = [order(12)],
    platform: NodeJS.Platform = 'linux',
    routedOver: Files = start,
    overrides: Partial<ServeShell> = {},
  ) => {
    const setupOf = (given: Files) => {
      const result = serveSetup(serveInputs({ files: given, platform }));
      assert.equal(
        result.kind,
        'ready',
        result.kind === 'refused' ? result.problems.join('\n') : '',
      );
      return result.kind === 'ready' ? result.setup : assert.fail();
    };
    f.setup = setupOf(start);
    // A store of its own: the fixture's holds an order routed to the fixture's recipe.
    f.store = { ...openSqliteEventStore(':memory:'), close: () => void f.closed++ };
    const log = createCommandLog({ store: f.store, recipes: setupOf(routedOver).recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    log.issue(
      { kind: 'route', batchId: '12-1', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    const watched = fakeSettings(start);
    const attempts: Attempt[] = [];
    const commands: string[] = [];
    let now = t0.getTime();
    let parked = (): void => {};
    let arrived = (): void => {};
    const arrival = () => new Promise<void>((resolve) => (arrived = resolve));
    const first = arrival();
    const runner = (plan: (start: AttemptStart) => Promise<AttemptPlan>): BrewerRunner => ({
      start: (begun) => {
        let end: (result: AttemptEnd) => void = () => {};
        const attempt: Attempt = {
          start: begun,
          plan: () => plan(begun),
          succeed: () =>
            end({
              ending: {
                kind: 'succeeded',
                output: { status: 'done', summary: 'Brewed', assumptions: [] },
              },
            }),
          fail: () =>
            end({
              ending: { kind: 'failed', retryable: true, reason: 'tests fail' },
              session: {
                sessionId: 'reported',
                claudeVersion: '2.1.310',
                model: 'claude-sonnet-5-5',
              },
            }),
          stopped: false,
        };
        attempts.push(attempt);
        return {
          ended: new Promise<AttemptEnd>((resolve) => (end = resolve)),
          stop: () => {
            attempt.stopped = true;
          },
        };
      },
      // As a brewer at work: its lease is renewed at each tick while it reports.
      progress: () => ({ lastProgressAt: new Date(now), turnsWithoutProgress: 0 }),
    });
    const done = runServe(
      f.setup,
      f.shell({
        fetch: fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': issues } }).fetch,
        settings: watched.settings,
        clock: () => new Date(now),
        runner: (_claude, plan) => runner(plan),
        exec: async (file, args) => {
          commands.push([file, ...args].join(' '));
          return passing;
        },
        wait: () =>
          new Promise<void>((resolve) => {
            if (f.controller.signal.aborted) return resolve();
            parked = resolve;
            arrived();
          }),
        ...overrides,
      }),
    );
    const waiting = (next: Promise<void>): Promise<void> =>
      Promise.race([
        next,
        done.then((code) => assert.fail(`serve ended with ${code}:\n${f.lines.join('\n')}`)),
      ]);
    const stop = () => {
      f.controller.abort();
      parked();
      return done;
    };
    running = stop;
    await waiting(first);

    /** One tick more, `ms` later on the clock. */
    const tick = async (ms = 5000): Promise<void> => {
      now += ms;
      // Lets the pass underway go on between ticks, as the real wait does.
      await new Promise((resolve) => setTimeout(resolve, 1));
      const next = arrival();
      parked();
      await waiting(next);
    };
    const ticks = async (count: number, ms?: number): Promise<void> => {
      for (let i = 0; i < count; i++) await tick(ms);
    };
    /** Ticks until `holds`, at most 60 times. */
    const until = async (what: string, holds: () => boolean, ms?: number): Promise<void> => {
      for (let i = 0; i < 60 && !holds(); i++) await tick(ms);
      assert.ok(holds(), `${what} never happened:\n${f.lines.join('\n')}`);
    };
    /** The attempt started as number `index`, once it has. */
    const attempt = async (index: number): Promise<Attempt> => {
      await until(`attempt ${index + 1}`, () => attempts.length > index);
      return attempts[index] ?? assert.fail();
    };
    const line = (text: string) => until(`the line "${text}"`, () => said(text) > 0);
    const matching = (pattern: RegExp) =>
      until(`a line like ${pattern}`, () => lines(pattern).length > 0);
    return { watched, attempts, commands, tick, ticks, until, attempt, line, matching, stop };
  };

  describe("a step's own agent", () => {
    const SUB_HELPER = '/home/ann/bin/sub-key-helper';
    const API_HELPER = '/home/ann/bin/api-key-helper';
    /** A brewer step `id` of the cellarman that names the agent `agent`. */
    const onAgent = (id: string, agent: string) =>
      brewerStep(id, 'cellarman', { model: 'light', effort: 'small', agent });
    /** claude_sub and claude_api, each with its own models, effort word and `settings`. */
    const twoAgents = (
      api: Record<string, unknown> = { settings: { apiKeyHelper: API_HELPER } },
      models: Record<string, string> = API,
    ): string =>
      modelsFile(
        { settings: { apiKeyHelper: SUB_HELPER } },
        { claude_api: { models, efforts: { small: 'medium' }, ...api } },
      );
    const brewing = (...steps: readonly unknown[]) => ({
      recipes: [stout(...steps)],
      brewers: [cellarman('Brew the order in')],
    });
    const givenTo = (plan: AttemptPlan) => ({
      model: plan.call.model,
      effort: plan.call.effort,
      settings: plan.permissions.agentSettings,
    });
    const onSub = { model: 'sub-light', effort: 'low', settings: { apiKeyHelper: SUB_HELPER } };
    const onApi = { model: 'api-light', effort: 'medium', settings: { apiKeyHelper: API_HELPER } };

    it("a step's agent wins over the default", async () => {
      const serve = await serving(
        files(
          { agent: 'claude_sub' },
          { models: twoAgents(), brewery: brewing(onAgent('first', 'claude_api')) },
        ),
      );

      const plan = await (await serve.attempt(0)).plan();

      assert.deepStrictEqual(givenTo(plan), onApi);
      assert.equal(plan.asked?.agent, 'claude_api');
      assert.deepStrictEqual(agents(), ['claude_api']);
    });

    it('a step that names no agent runs on the agent of foedrum.jsonc', async () => {
      const serve = await serving(
        files(
          { agent: 'claude_api' },
          {
            models: twoAgents(),
            brewery: brewing(onAgent('first', 'claude_sub'), step('second')),
          },
        ),
      );
      const first = await serve.attempt(0);
      assert.deepStrictEqual(givenTo(await first.plan()), onSub);
      first.succeed();

      const second = await serve.attempt(1);

      assert.deepStrictEqual(givenTo(await second.plan()), onApi);
      assert.deepStrictEqual(agents(), ['claude_sub', 'claude_api']);
    });

    it("a step whose agent has no login settings gets none of the default agent's", async () => {
      const serve = await serving(
        files({}, { models: twoAgents({}), brewery: brewing(onAgent('first', 'claude_api')) }),
      );

      const plan = await (await serve.attempt(0)).plan();

      assert.deepStrictEqual(givenTo(plan), {
        model: 'api-light',
        effort: 'medium',
        settings: undefined,
      });
    });

    /** `brewing` with a cellarman whose retry resumes its session. */
    const resuming = (...steps: readonly unknown[]) => {
      const file = cellarman('Brew the order in');
      const text = file.text.replace(
        '"maxAttempts": 1',
        '"maxAttempts": 2,\n  "retryMode": "resume"',
      );
      return { recipes: [stout(...steps)], brewers: [{ ...file, text }] };
    };

    it("a retry that resumes its session takes the settings of the step's agent", async () => {
      const serve = await serving(
        files({}, { models: twoAgents(), brewery: resuming(onAgent('first', 'claude_api')) }),
      );
      const first = await serve.attempt(0);
      await first.plan();
      first.fail();

      const plan = await (await serve.attempt(1)).plan();

      assert.equal(plan.call.session.kind, 'resume');
      assert.deepStrictEqual(givenTo(plan), onApi);
      assert.deepStrictEqual(agents(), ['claude_api', 'claude_api']);
    });

    it("a step's changed agent counts from the next attempt, without a restart", async () => {
      const serve = await serving(
        files({}, { models: twoAgents(), brewery: resuming(step('first')) }),
      );
      const first = await serve.attempt(0);
      assert.deepStrictEqual(givenTo(await first.plan()), onSub);
      serve.watched.write({ brewery: resuming(onAgent('first', 'claude_api')) });
      await serve.line('recipe stout changed');
      first.fail();

      const plan = await (await serve.attempt(1)).plan();

      assert.deepStrictEqual(givenTo(plan), onApi);
      assert.deepStrictEqual(agents(), ['claude_sub', 'claude_api']);
      assert.deepStrictEqual(lines(/restart/), []);
    });

    it("a changed model of a step's agent counts from the next attempt", async () => {
      const serve = await serving(
        files({}, { models: twoAgents(), brewery: resuming(onAgent('first', 'claude_api')) }),
      );
      const first = await serve.attempt(0);
      await first.plan();
      serve.watched.write({ models: twoAgents(undefined, { ...API, light: 'api-newer' }) });
      await serve.matching(/api-light.*->.*api-newer/);
      first.fail();

      const plan = await (await serve.attempt(1)).plan();

      assert.equal(plan.call.model, 'api-newer');
    });

    it('a brewer in a parallel group runs on the agent its own step names', async () => {
      const taster = {
        path: 'brewers/taster.md',
        text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
      };
      const taste = (lens: string, more: { agent?: string } = {}) =>
        brewerStep(lens, 'taster', {
          lens: `diff/${lens}`,
          model: 'light',
          effort: 'small',
          ...more,
        });
      const group = {
        id: 'taste',
        parallel: [taste('correctness', { agent: 'claude_api' }), taste('security')],
        onFindings: { goto: 'first', maxRounds: 1 },
      };
      // The Tasters read the change, which git gives: an empty one.
      const git: ServeShell['git'] = async (_cwd, args) => ({
        code: 0,
        stdout:
          args[0] === 'merge-base' && args[1] !== '--is-ancestor' ? `${'b'.repeat(40)}\n` : '',
        stderr: '',
      });
      const serve = await serving(
        files(
          {},
          {
            models: twoAgents(),
            brewery: {
              recipes: [stout(step('first'), group)],
              brewers: [cellarman('Brew the order in'), taster],
              lenses: [
                { path: 'lenses/diff/correctness.md', text: 'Correctness.' },
                { path: 'lenses/diff/security.md', text: 'Security.' },
              ],
            },
          },
        ),
        undefined,
        undefined,
        undefined,
        { git },
      );
      (await serve.attempt(0)).succeed();
      await serve.attempt(2);
      const planOf = async (stepId: string) => {
        const found = serve.attempts.find(({ start }) => start.ref.stepId === stepId);
        return (found ?? assert.fail(`no attempt of ${stepId}`)).plan();
      };

      assert.deepStrictEqual(givenTo(await planOf('correctness')), onApi);
      assert.deepStrictEqual(givenTo(await planOf('security')), onSub);
    });
  });

  describe('from the next step on', () => {
    it('a changed default agent counts from the next step, without a restart', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      assert.equal((await first.plan()).call.model, 'sub-light');
      serve.watched.write({ config: saved({ agent: 'claude_api' }) });
      await serve.line('agent claude_sub -> claude_api');
      first.succeed();
      const second = await serve.attempt(1);
      assert.equal((await second.plan()).call.model, 'api-light');
      assert.deepStrictEqual(agents(), ['claude_sub', 'claude_api']);
      assert.equal(said('agent claude_sub -> claude_api'), 1, f.lines.join('\n'));
    });

    it("a level's changed model counts from the next step, said with the old and the new one", async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      assert.equal((await first.plan()).call.model, 'sub-light');
      serve.watched.write({ models: modelsFile({ models: { ...SUB, light: 'sub-newer' } }) });
      await serve.matching(/sub-light.*->.*sub-newer/);
      first.succeed();
      const second = await serve.attempt(1);
      assert.equal((await second.plan()).call.model, 'sub-newer');
      assert.equal(lines(/sub-light.*->.*sub-newer/).length, 1, f.lines.join('\n'));
    });

    it('a running step keeps the settings it began with', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      serve.watched.write({
        config: saved({ agent: 'claude_api' }),
        brewery: { recipes: [stout()], brewers: [cellarman('Brew with care')] },
      });
      await serve.line('agent claude_sub -> claude_api');
      // Planned only now: the step began before the change.
      const plan = await first.plan();
      assert.equal(plan.call.model, 'sub-light');
      assert.match(plan.prompt, /Brew the order in/);
      assert.doesNotMatch(plan.prompt, /Brew with care/);
      assert.equal(first.stopped, false);
      assert.equal(serve.attempts.length, 1);
      first.succeed();
      const next = await (await serve.attempt(1)).plan();
      assert.equal(next.call.model, 'api-light');
      assert.match(next.prompt, /Brew with care/);
    });

    it('a changed house rule reaches the next step and is named', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      assert.match((await first.plan()).prompt, /Keep the old rule\./);
      assert.deepStrictEqual(lines(/one-rule/), []);
      serve.watched.write({ houseYeast: [rule('Keep the new rule.')] });
      await serve.matching(/one-rule/);
      first.succeed();
      const next = await (await serve.attempt(1)).plan();
      assert.match(next.prompt, /Keep the new rule\./);
      assert.doesNotMatch(next.prompt, /Keep the old rule\./);
    });

    it('names a house rule that was removed, which the next step no longer gets', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      assert.match((await first.plan()).prompt, /Keep the old rule\./);
      serve.watched.write({ houseYeast: [] });
      await serve.matching(/one-rule/);
      first.succeed();
      assert.doesNotMatch((await (await serve.attempt(1)).plan()).prompt, /Keep the old rule\./);
    });

    it('an order under way gets a changed recipe at its next step', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      assert.deepStrictEqual(lines(/stout.*recipe|recipe.*stout/), []);
      serve.watched.write({
        brewery: {
          recipes: [stout(step('first'), step('extra', 'standard'), step('second'))],
          brewers: [cellarman('Brew the order in')],
        },
      });
      await serve.matching(/stout.*recipe|recipe.*stout/);
      first.succeed();
      const next = await serve.attempt(1);
      assert.equal(next.start.ref.stepId, 'extra');
      assert.equal((await next.plan()).call.model, 'sub-standard');
    });

    it('an order whose step is gone from its recipe stops for the engineer', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      serve.watched.write({
        brewery: {
          recipes: [stout(step('begin'), step('second'))],
          brewers: [cellarman('Brew the order in')],
        },
      });
      await serve.matching(/stout.*recipe|recipe.*stout/);
      await serve.ticks(2);
      assert.equal(first.stopped, false, 'the running step goes on');
      first.succeed();
      await serve.until('the stop', () => state().batches.get('12-1')?.lane.kind === 'stuck');
      const lane = state().batches.get('12-1')?.lane;
      assert.deepStrictEqual(lane?.kind === 'stuck' ? lane.reason : undefined, {
        kind: 'blocked',
        stepId: 'first',
        blockerKind: 'divergence',
        summary: 'recipe stout has no step first any more: its file changed under the batch',
      });
      await serve.ticks(3);
      assert.equal(serve.attempts.length, 1);
      assert.deepStrictEqual(lines(/could not|tick failed/), []);
      assert.equal(await serve.stop(), 0);
    });

    it('a changed check command is the one the next check step runs', async () => {
      const recipes = [stout(step('brew'), checkStep('green', 'test'))];
      const brewery = { recipes, brewers: [cellarman('Brew the order in')] };
      const serve = await serving(files({}, { brewery }));
      const first = await serve.attempt(0);
      serve.watched.write({
        config: saved({}, { checks: repositoryChecks({ test: 'npm run test:all' }) }),
      });
      await serve.matching(/npm test.*->.*npm run test:all/);
      first.succeed();
      await serve.until('the check', () => serve.commands.length > 0);
      assert.match(serve.commands.join('\n'), /npm run test:all/);
      assert.doesNotMatch(serve.commands.join('\n'), /npm test/);
    });
  });

  /** The cellarman, who reads the lens diff/house too. */
  const housed = (words: string) => ({
    path: 'brewers/cellarman.md',
    text: cellarman(words)
      .text.replace(
        '{ "name": "order", "from": "order" }',
        '{ "name": "order", "from": "order" }, { "name": "house", "from": "lens:diff/house" }',
      )
      .replace('{houseYeast}', '{houseYeast}\n{house}'),
  });

  describe('the lens of a running step', () => {
    it('a running step keeps the lens text it began with', async () => {
      const reading = (text: string) => ({
        recipes: [stout()],
        brewers: [housed('Brew the order in')],
        lenses: [{ path: 'lenses/diff/house.md', text }],
      });
      const serve = await serving(files({}, { brewery: reading('Mind the malt.\n') }));
      const first = await serve.attempt(0);
      serve.watched.write({ brewery: reading('Mind the hops.\n') });
      await serve.matching(/diff\/house/);
      // Planned only now: the step began before the change.
      const { prompt } = await first.plan();
      assert.match(prompt, /Mind the malt\./);
      assert.doesNotMatch(prompt, /Mind the hops\./);
      first.succeed();
      assert.match((await (await serve.attempt(1)).plan()).prompt, /Mind the hops\./);
    });
  });

  describe('what the Brewery turns off', () => {
    const brewery = {
      recipes: [stout()],
      brewers: [housed('Brew the order in')],
      lenses: [{ path: 'lenses/diff/house.md', text: 'Mind the malt.\n' }],
    };
    const all = { recipes: ['stout'], brewers: ['cellarman'], lenses: ['diff/house'] };

    it('a batch that chose a recipe before it was turned off runs its next step with it', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      serve.watched.write({ config: saved({ turnedOff: { recipes: ['stout'] } }) });
      await serve.matching(/turnedOff/);
      assert.deepStrictEqual(lines(/keeping the last good settings/), []);
      first.succeed();
      assert.equal((await serve.attempt(1)).start.ref.stepId, 'second');
    });

    it('such a batch keeps the brewers and lenses of its recipe when they are turned off with it', async () => {
      const serve = await serving(files({}, { brewery }));
      const first = await serve.attempt(0);
      serve.watched.write({ config: saved({ turnedOff: all }) });
      await serve.matching(/turnedOff/);
      assert.deepStrictEqual(lines(/keeping the last good settings/), []);
      first.succeed();
      const { prompt } = await (await serve.attempt(1)).plan();
      assert.match(prompt, /Brew the order in/);
      assert.match(prompt, /Mind the malt\./);
    });

    it("after a restart with all three turned off, the batch's next session still gets the brewer's prompt and the lens's text", async () => {
      const serve = await serving(
        files({ turnedOff: all }, { brewery }),
        [order(12)],
        'linux',
        files({}, { brewery }),
      );
      const { prompt } = await (await serve.attempt(0)).plan();
      assert.match(prompt, /Brew the order in/);
      assert.match(prompt, /Mind the malt\./);
    });

    it('an order with the label of a recipe turned off is not routed, and the reason says the Brewery turned it off', async () => {
      const recipes = [stout(), recipeFile('pale', [step('first')])];
      const start = files(
        { concurrency: 5, turnedOff: { recipes: ['pale'] } },
        { brewery: { recipes, brewers: [cellarman('Brew the order in')] } },
      );
      const serve = await serving(start, [order(12), order(13, { labels: ['recipe:pale'] })]);
      await serve.matching(TURNED_OFF);
      assert.match(lines(TURNED_OFF).join('\n'), /\b13\b/);
      const batch = state().batches.get('13-1');
      assert.equal(batch?.lane.kind, 'ordered');
      assert.equal(batch?.recipe, undefined);
    });
  });

  describe('new orders', () => {
    it('takes the order of a user added to users without a restart', async () => {
      const issues = [order(12), order(13, { author: 'bob' })];
      const serve = await serving(files({ concurrency: 5 }), issues);
      await serve.ticks(14);
      assert.equal(state().batches.has('13-1'), false);
      serve.watched.write({ config: saved({ concurrency: 5, users: ['ann', 'bob'] }) });
      await serve.until('the order of bob', () => state().batches.has('13-1'));
    });

    it('brews an order with a recipe added while serve runs', async () => {
      const issues = [order(12), order(13, { labels: ['recipe:pale'] })];
      const serve = await serving(files(), issues);
      await serve.ticks(14);
      assert.equal(state().batches.has('13-1'), false, 'one order brews at once');
      serve.watched.write({
        config: saved({ concurrency: 5 }),
        brewery: {
          recipes: [stout(), recipeFile('pale', [step('pale-brew')])],
          brewers: [cellarman('Brew the order in')],
        },
      });
      await serve.until('the pale step', () =>
        serve.attempts.some(({ start }) => start.ref.stepId === 'pale-brew'),
      );
      assert.equal(state().batches.get('13-1')?.recipe?.name, 'pale');
    });
  });

  describe('the issues serve opens', () => {
    it('opens the issue of a schedule added while serve runs', async () => {
      const serve = await serving(files());
      assert.deepStrictEqual(lines(/opened the stout issue/), []);
      serve.watched.write({ config: saved({ schedules: [{ recipe: 'stout', every: '7d' }] }) });
      // The schedules are read once an hour.
      await serve.until('the issue', () => lines(/opened the stout issue/).length > 0, 20 * 60_000);
    });

    it('opens the rack issue once a rack entry is added while serve runs, not with its recipe alone', async () => {
      // A learning issue closed: an engine that times rack by its name would open one at once.
      const learning = order(20, { labels: ['recipe:repitch'], state: 'closed' });
      const serve = await serving(files(), [order(12), learning]);
      serve.watched.write({
        brewery: {
          recipes: [stout(), ownCopy('recipes', 'rack', 'rack')],
          brewers: [cellarman('Brew the order in')],
        },
      });
      await serve.matching(/recipe rack added/);
      // Past the hour after which serve reads again.
      await serve.ticks(5, 20 * 60_000);
      assert.deepStrictEqual(lines(/opened the rack issue/), []);
      serve.watched.write({ config: saved({ schedules: [{ recipe: 'rack', every: '28d' }] }) });
      // The schedules are read once an hour.
      await serve.until(
        'the rack issue',
        () => lines(/opened the rack issue/).length > 0,
        20 * 60_000,
      );
    });

    it('routes a pull request claimed after pullRequestRecipe changed to the recipe it names now', async () => {
      /** A guest recipe of one check step, under `name`. */
      const guest = (name: string) => ({
        path: `recipes/${name}.jsonc`,
        text: recipeText(name, [checkStep('checks', 'test')], {
          guest: true,
          guidance: undefined,
        }),
      });
      const web = { alias: 'web', intake: { labels: ['foedrum'] } };
      const brewery = {
        recipes: [stout(), guest('guest-tasting'), guest('house-guest')],
        brewers: [cellarman('Brew the order in')],
      };
      const start = files({}, { config: saved({ concurrency: 5 }, web), brewery });
      const claimedIssue = order(30, { labels: [], body: 'web#7' });
      const serve = await serving(start, [order(12), claimedIssue]);
      serve.watched.write({
        config: saved({ concurrency: 5, pullRequestRecipe: 'house-guest' }, web),
      });
      await serve.until('the setting taken over', () => lines(/pullRequestRecipe/).length > 0);
      const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      const key = effectKey.encode({ batchId: 'web-7', effect: 'order.issue' });
      for (const command of [
        {
          kind: 'order_again',
          batchId: 'web-7',
          order: { issue: 7, repo: 'acme/web' },
          by: 'ann',
          via: 'terminal',
          claimedPullRequest: claimOrigin(),
        },
        { kind: 'record', event: eventBuilders['effect.applied']({ key, result: 30 }) },
      ] as const) {
        const decision = log.issue(command, t0);
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      }
      await serve.until('the route', () => state().batches.get('web-7')?.recipe !== undefined);
      assert.equal(state().batches.get('web-7')?.recipe?.name, 'house-guest');
    });
  });

  describe('when the files are read', () => {
    it('two files changed together are taken over together', async () => {
      const only = modelsFile({}, {});
      const serve = await serving(files({}, { models: only }));
      const first = await serve.attempt(0);
      // foedrum.jsonc names an agent models.jsonc does not define yet, and the files keep changing
      // for twice the quiet time: counted from the first change, it would end before models.jsonc
      // defines the agent.
      let text = saved({ agent: 'claude_api' });
      serve.watched.write({ config: text });
      await serve.tick(100);
      for (let waited = 100; waited < 2 * QUIET_MS; waited += 100) {
        text = `${text}\n`;
        serve.watched.write({ config: text });
        await serve.tick(100);
      }
      serve.watched.write({ models: modelsFile() });
      await serve.line('agent claude_sub -> claude_api');
      assert.deepStrictEqual(lines(/is not defined/), []);
      first.succeed();
      assert.equal((await (await serve.attempt(1)).plan()).call.model, 'api-light');
    });

    it('takes over a change the operating system did not report, by a slow check', async () => {
      const serve = await serving(files());
      serve.watched.change({ config: saved({ concurrency: 3 }) });
      await serve.until('the slow check', () => said('concurrency 1 -> 3') > 0, 60_000);
    });

    it('stops watching the files when it stops', async () => {
      const serve = await serving(files());
      assert.ok(serve.watched.watching() > 0, 'serve watches its files');
      assert.equal(await serve.stop(), 0);
      assert.equal(serve.watched.watching(), 0);
    });

    it('says nothing while the files stay as serve started with them: regression test', async () => {
      const serve = await serving(files());
      await serve.attempt(0);
      serve.watched.report();
      await serve.ticks(8, 60_000);
      assert.deepStrictEqual(lines(/ -> |restart|\.jsonc|recipes\/|brewers\//), []);
    });
  });

  describe('what runs outside an OS sandbox on native Windows', () => {
    const outside = () => lines(/outside an OS sandbox/).map((line) => line.split(' run')[0]);
    const setup = { command: 'npm ci', timeout: '10m' };
    const afterRules = { command: 'npm run rules:write', timeout: '5m' };
    const withCheck: Partial<Files> = {
      brewery: {
        recipes: [stout(step('first'), checkStep('check', 'test'))],
        brewers: [cellarman('Brew the order in')],
      },
    };

    it('says it of a setup, afterRules and first check step added while it runs, each once', async () => {
      const serve = await serving(files(), [order(12)], 'win32');
      assert.deepStrictEqual(outside(), [], 'nothing runs outside one at the start');
      serve.watched.write({ config: saved({}, { setup }) });
      await serve.matching(/outside an OS sandbox/);
      assert.deepStrictEqual(outside(), ["foedrum serve: acme/web's setup"]);
      serve.watched.write({ config: saved({}, { setup, afterRules }), ...withCheck });
      await serve.matching(/check steps run outside/);
      await serve.ticks(3);
      assert.deepStrictEqual(outside(), [
        "foedrum serve: acme/web's setup",
        'foedrum serve: check steps',
        "foedrum serve: acme/web's afterRules",
      ]);
    });

    it('says nothing of them where they run in the sandbox', async () => {
      const serve = await serving(files());
      serve.watched.write({ config: saved({}, { setup, afterRules }), ...withCheck });
      await serve.matching(/recipe stout changed/);
      await serve.ticks(2);
      assert.deepStrictEqual(outside(), []);
    });
  });

  describe('a mistake', () => {
    const brokenStout = {
      path: 'recipes/stout.jsonc',
      text: stout().text.replace('"type": "brew"', '"type": "ale"'),
    };
    const brokenBrewery = { recipes: [brokenStout], brewers: [cellarman('Brew the order in')] };
    const goodBrewery = { recipes: [stout()], brewers: [cellarman('Brew the order in')] };

    it('a mistake in one file keeps all the last good settings and is named', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      serve.watched.write({
        config: saved({ agent: 'claude_api', concurrency: 2 }),
        brewery: brokenBrewery,
      });
      await serve.matching(/recipes\/stout\.jsonc.*type/);
      await serve.ticks(5, 60_000);
      assert.equal(lines(/recipes\/stout\.jsonc/).length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(lines(/ -> /), []);
      assert.deepStrictEqual(f.lock.recorded, []);
      first.succeed();
      const second = await serve.attempt(1);
      assert.equal((await second.plan()).call.model, 'sub-light');
      // Mended: the whole of what was saved is taken over.
      serve.watched.write({ brewery: goodBrewery });
      await serve.line('agent claude_sub -> claude_api');
      await serve.until('the count', () => said('concurrency 1 -> 2') > 0);
      assert.deepStrictEqual(f.lock.recorded.at(-1), { concurrency: 2 });
    });

    it('names every file with a mistake, not only the first', async () => {
      const serve = await serving(files());
      serve.watched.write({
        models: modelsFile({ efforts: { small: 'huge' } }),
        brewery: brokenBrewery,
      });
      await serve.matching(/models\.jsonc.*small/);
      await serve.matching(/recipes\/stout\.jsonc.*type/);
    });

    it('names a mistake that a start finds only across two files', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      serve.watched.write({ models: modelsFile({ models: { standard: 'sub-standard' } }) });
      await serve.matching(/the level "light".*models\.jsonc/);
      first.succeed();
      assert.equal((await (await serve.attempt(1)).plan()).call.model, 'sub-light');
    });

    it('names the new mistake when the files break in another way', async () => {
      const serve = await serving(files());
      serve.watched.write({ brewery: brokenBrewery });
      await serve.matching(/recipes\/stout\.jsonc/);
      serve.watched.write({ brewery: goodBrewery, models: '{ "claude_sub": ' });
      await serve.matching(/models\.jsonc/);
    });

    it('keeps the last good settings when the files cannot be read, and says why once', async () => {
      const serve = await serving(files());
      serve.watched.change({ config: saved({ concurrency: 3 }) });
      serve.watched.fail(new Error('EBUSY: resource busy or locked'));
      await serve.matching(/EBUSY/);
      await serve.ticks(5, 60_000);
      assert.equal(lines(/EBUSY/).length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(lines(/ -> /), []);
      serve.watched.fail(undefined);
      await serve.line('concurrency 1 -> 3');
    });
  });

  describe('a value that can hold a secret', () => {
    // Built at run time: the commit's secret scan reads this file.
    const value = (part: string): string => ['made', 'up', part].join('-');
    const settings = (which: string) => ({
      settings: {
        apiKeyHelper: `print-key ${value(`helper-${which}`)}`,
        env: { ANTHROPIC_CUSTOM_HEADERS: value(`env-${which}`) },
      },
    });
    const printed = (): string[] =>
      [...f.lines, ...f.logged].filter((line) => line.includes(value('')));

    it('a changed env value is not printed', async () => {
      const serve = await serving(files({}, { models: modelsFile(settings('old')) }));
      serve.watched.write({ models: modelsFile(settings('new')) });
      await serve.matching(/claude_sub.*env|env.*claude_sub/);
      await serve.ticks(2);
      assert.deepStrictEqual(printed(), []);
    });

    it('does not print an env value of a file with a mistake', async () => {
      const serve = await serving(files());
      const text = modelsFile(settings('new'));
      // Cut right after the value of the env, where the syntax mistake then is.
      const end = text.indexOf(value('env-new')) + value('env-new').length + 1;
      serve.watched.write({ models: text.slice(0, end) });
      await serve.matching(/models\.jsonc/);
      assert.deepStrictEqual(printed(), []);
    });
  });

  describe('what cannot change while serve runs', () => {
    it('a setting that needs a restart says so', async () => {
      const serve = await serving(files());
      const first = await serve.attempt(0);
      const moved = join(f.dir.path, 'moved');
      serve.watched.write({ local: local({ workRoot: moved }) });
      await serve.matching(/workRoot.*restart|restart.*workRoot/);
      await serve.ticks(8, 60_000);
      assert.equal(lines(/workRoot/).length, 1, f.lines.join('\n'));
      first.succeed();
      const next = await (await serve.attempt(1)).plan();
      assert.ok(!next.settingsFile.startsWith(moved), next.settingsFile);
      assert.ok(next.settingsFile.startsWith(f.dir.path), next.settingsFile);
    });

    it("says that the Brewery's changed name needs a restart", async () => {
      const serve = await serving(files());
      serve.watched.write({ config: saved({ brewery: 'Acme/Cellar' }) });
      await serve.matching(/brewery.*restart|restart.*brewery(?!\/)/i);
    });

    it('takes over the other settings of a save that also changes one that needs a restart', async () => {
      const serve = await serving(files());
      serve.watched.write({
        config: saved({ concurrency: 3 }),
        local: local({ workRoot: join(f.dir.path, 'moved') }),
      });
      await serve.line('concurrency 1 -> 3');
      await serve.matching(/workRoot.*restart|restart.*workRoot/);
    });
  });
});
