// What a driver that is wired once does with settings taken over while it runs: what it keeps
// from before them, and what it reads from the new ones. serve's fixture through wireDriver, with a
// `live` setup the test replaces; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runTextMeasure } from '../../src/checks/text-measure.ts';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import {
  CROP,
  cropEvents,
  proofRecipes,
  ruleQuestion,
  sourceEvents,
} from '../helpers/proof-store.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import {
  assertAllAsked,
  type Lookup,
  recordedBrewers,
  recordedChecks,
  recordedRecipes,
} from '../helpers/shelf.ts';
import { ACCEPTANCE, CORRECTNESS, fake, IMPROVED, KEYS } from '../helpers/text-comparison.ts';

describe('wireDriver: settings taken over while the driver runs', () => {
  const f = serveFixture();

  /** Wires `start`; `takeOver` then replaces what the driver reads as the settings of the moment. */
  const wired = async (start: ServeSetup, shell: Parameters<typeof f.shell>[0] = {}) => {
    let current = start;
    const { driver } = await wireDriver(
      start,
      f.shell(shell),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {}, live: () => current },
    );
    const takeOver = (changed: Partial<ServeSetup> = {}): void => {
      current = { ...current, ...changed };
    };
    return { driver, takeOver };
  };

  const started = (): string[] =>
    f.store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.started' ? [event.batchId] : []));

  it('measures a text again from what the measuring before a takeover sent back', async () => {
    const inputs = serveInputs();
    const { defaults = {} } = readBreweryFiles(join(f.dir.path, 'no-brewery'));
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        local: local({ workRoot: f.dir.path }),
        brewery: { ...inputs.files.brewery, defaults },
      },
    });
    const setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    log.issue({ kind: 'order', batchId: '12-1', order: { issue: 12 } }, t0);
    log.issue(
      { kind: 'route', batchId: '12-1', recipe: 'split-batch', reason: 'label', source: 'label' },
      t0,
    );
    const comparison = fake(IMPROVED);
    const befores: boolean[] = [];
    const issue = {
      number: 12,
      labels: ['recipe:split-batch'],
      author: 'ann',
      title: 'Make the correctness lens better',
      body: 'Change defaults/lenses/diff/correctness.md, evaluate and improve.',
    };
    const { driver, takeOver } = await wired(setup, {
      fetch: fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [issue] } }).fetch,
      runner: () => fakeBrewerRunner(() => behave.succeed('Done')),
      textMeasure: async (_worktree, before) => {
        befores.push(before !== undefined);
        // Saved while the first measuring runs, so the next one is another setup's.
        if (befores.length === 1) takeOver();
        return runTextMeasure(
          {
            changed: async () => [CORRECTNESS, ACCEPTANCE],
            keys: async () => KEYS,
            compare: comparison.compare,
            runs: 3,
          },
          before === undefined ? {} : { before },
        );
      },
    });
    for (let i = 0; i < 30 && befores.length < 2; i++) {
      await driver.tick();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepStrictEqual(befores, [false, true]);
    // The old text once, the new one once, then only the case it missed.
    assert.equal(comparison.calls.length, 3);
  });

  it('holds a continued order at the open-order limit taken over, and starts it once the limit allows', async () => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const who = { by: 'ada', via: 'terminal' } as const;
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    log.issue({ kind: 'pause', order: { issue: 13 }, ...who }, t0);
    log.issue({ kind: 'continue', order: { issue: 13 }, ...who }, t0);
    const { driver, takeOver } = await wired(f.setup, {
      runner: () =>
        fakeBrewerRunner(() => behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 })),
    });
    const { intake } = f.setup;
    takeOver({ intake: { ...intake, openOrders: 1 } });
    await driver.tick();
    assert.deepStrictEqual(started(), ['12-1']);
    takeOver({ intake });
    await driver.tick();
    assert.deepStrictEqual(started(), ['12-1', '13-1']);
  });

  it('records the draft it made as its own when the call failed and settings were taken over before the retry', async () => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    const applied = (effect: string, result: unknown): void => {
      const key = effectKey.encode({ batchId: '13-1', effect });
      const event = eventBuilders['effect.applied']({ key, result });
      log.issue({ kind: 'record', event }, t0);
    };
    // A pull request Foedrum made ready for a brief that no longer holds: a draft is due.
    const pullRequest = 'https://github.com/acme/web/pull/12';
    const head = 'a'.repeat(40);
    log.issue(
      {
        kind: 'record',
        event: eventBuilders['effect.applied']({
          key: effectKey.encode(pushKey('13-1', 1)),
          result: { branch: 'brew/13-1', commit: head, from: 'start' },
        }),
      },
      t0,
    );
    // Its checks as read on the head that push made, appended as no lane of this batch records them.
    f.store.withTransaction((tx) =>
      tx.append(
        eventBuilders['pull_request.checks_finished']({
          batchId: '13-1',
          pullRequest,
          head,
          checks: [],
        }),
      ),
    );
    applied('brief.1', { comment: 1, pullRequest, head, digest: '1'.repeat(16) });
    applied('brief.1.ready.1', { ready: true });
    f.api.pulls.push({
      repo: 'acme/web',
      number: 12,
      author: 'ada',
      head: 'brew/13-1',
      base: 'main',
      title: 'Order 13',
      body: '',
      draft: false,
    });
    let dropped = false;
    // A draft is due for an outdated brief alone only with the setting off.
    const off = { ...f.setup, barkeeperDecidesReady: false };
    const { driver, takeOver } = await wired(off, {
      // GitHub turns it into a draft, and its answer is lost on the way back, once.
      fetch: async (input, init) => {
        const response = await f.api.fetch(input, init);
        if (!dropped && String(init?.body).includes('convertPullRequestToDraft')) {
          dropped = true;
          throw new Error('the connection dropped');
        }
        return response;
      },
    });
    const mark = () => f.store.findEffect({ batchId: '13-1', effect: 'brief.1.draft.1' });
    await driver.tick();
    assert.ok(dropped);
    assert.equal(mark(), undefined);
    takeOver();
    await driver.tick();
    assert.deepStrictEqual(mark()?.result, { draft: true });
  });

  it("asks every lookup of an order's recipe, brewer and checks with the one repository of its Brewery", async () => {
    const lookups: Lookup[] = [];
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    // porter has a check step too, so the check's lookups are among them.
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'porter', reason: 'label', source: 'label' },
      t0,
    );
    const passing = { exitCode: 0, stdout: 'ok 1\n', stderr: '', output: 'ok 1\n' };
    const { driver } = await wired(
      {
        ...f.setup,
        recipes: recordedRecipes(f.setup.recipes, lookups),
        brewers: recordedBrewers(f.setup.brewers, lookups),
        checks: recordedChecks(f.setup.checks, lookups),
      },
      { exec: async () => passing },
    );
    const onTap = () =>
      f.store
        .eventsAfter(0)
        .some(({ event }) => event.type === 'batch.on_tap' && event.batchId === '13-1');
    for (let i = 0; i < 12 && !onTap(); i++) {
      await driver.tick();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(onTap(), f.lines.join('\n'));
    assert.ok(lookups.some(({ of }) => of === 'recipe'));
    assert.ok(lookups.some(({ of, name }) => of === 'brewer' && name === 'porter green'));
    assert.ok(lookups.some(({ of, name }) => of === 'check' && name === 'porter green'));
    assertAllAsked(lookups, { repo: 'acme/web' });
  });

  it('marks a learning list by the lessonRepeats taken over', async () => {
    const recipes = proofRecipes();
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of [...sourceEvents(), ...cropEvents()]) tx.append(event);
    });
    // The crop's end schedules the one proof of its rule, which the driver starts.
    createCommandLog({ store, recipes }).issue(
      { kind: 'finish', ...CROP, ending: { kind: 'needs_input', questions: [ruleQuestion()] } },
      t0,
    );
    const { driver, takeOver } = await wired(
      { ...f.setup, recipes, lessonRepeats: 2 },
      { openStore: () => store },
    );
    takeOver({ lessonRepeats: 1 });
    await driver.tick();
    const [stuck] = store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    assert.match(stuck.reason.questions[0]?.whyBlocking ?? '', /luck/);
  });
});
