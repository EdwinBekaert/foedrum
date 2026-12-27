// An agent that picks its own session id: the start of its attempt has none, and an event records it
// once it is known, from a headless run's output or from the object's sessionId for a session opened
// with the engineer. The real driver, attempt plans and runners over fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { newSessionId } from '../../src/brewers/agents.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import {
  type InteractiveRunnerDeps,
  interactiveBrewerRunnerWith,
} from '../../src/brewers/interactive-runner.ts';
import { brewerRunnerWith, type RunnerDeps } from '../../src/brewers/runner.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { attemptSessionEvent } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import {
  LATE_ID,
  lateIdAgent,
  OUT_OF_TURNS_LINE,
  REFUSED_ID,
  SECOND_ID,
  sessionLine,
} from '../helpers/late-id-agent.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
/** The interactive runner's clock as it opens a session: later than the attempt's start. */
const openedAt = new Date('2026-10-15T12:05:00.000Z');
const minute = 60_000;
const after = (time: Date, ms: number) => new Date(time.getTime() + ms);
const withoutAt = (event: Event): Record<string, unknown> => {
  const { at: _, ...rest } = event as unknown as Record<string, unknown>;
  return rest;
};

const loaded = loadRecipes({
  recipes: [
    recipeFile('pale', [brewerStep('brew', 'brewmaster')]),
    recipeFile('porter', [
      brewerStep('talk', 'brewmaster', { interactive: true, prompt: 'Talk it over.' }),
    ]),
  ],
  brewers: [brewerFile('brewmaster', { maxAttempts: 3 })],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const { recipes, brewers } = loaded;

const report = outDoc({ status: 'done', summary: 'Done' });
const clean = {
  commits: async () => ({ kind: 'counted', count: 0 }) as const,
  scan: async () => ({ kind: 'scanned', findings: [] }) as const,
  touches: async (_clone: string, _commit: string, paths: readonly string[]) =>
    ({ kind: 'read', present: new Set(paths) }) as const,
};
const files = {
  writeSettings: () => {},
  writeSystemPrompt: () => {},
  clearOutDoc: () => {},
  restoreOutDoc: () => {},
};

/** A headless run's output; one that hangs ends only when it is stopped. */
interface Output {
  lines: string[];
  hang?: true;
}

/** A batch `b1` in a store of its own, and what drives it with the late-id agent. */
const brewery = (t: TestContext) => {
  const store = openSqliteEventStore(':memory:');
  const intake = createCommandLog({ store, recipes });
  const other = lateIdAgent();
  const drivers: Driver[] = [];
  let now = t0;
  t.after(() => {
    for (const driver of drivers) driver.close();
    store.close();
  });
  const plans = createAttemptPlans({
    state: () => intake.state(),
    brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    git: async () => ({ code: 0, stdout: '', stderr: '' }),
    sandbox: false,
    workRoot: join('/work-root', 'acme.brewery'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Keep the live lines in place.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    repositories: [{ repo: 'acme/app', base: 'origin/main' }],
  });

  const issue = (command: Parameters<typeof intake.issue>[0]) =>
    assert.equal(intake.issue(command, now).kind, 'accepted', JSON.stringify(command));
  const events = (): Event[] => store.eventsAfter(0).map(({ event }) => event);
  /** The attempt.session events, in the order they were recorded. */
  const recorded = () =>
    events()
      .filter((event) => (event.type as string) === 'attempt.session')
      .map(withoutAt);
  const starts = () => events().flatMap((event) => (event.type === 'step.started' ? [event] : []));
  const finishes = () =>
    events().flatMap((event) => (event.type === 'step.finished' ? [event] : []));

  const openWith = async (options: Partial<DriverOptions> & { runner: BrewerRunner }) => {
    const driver = await openDriver({
      store,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: (ref) => plans.limits(ref),
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  return {
    agent: other,
    events,
    recorded,
    starts,
    finishes,
    plans,
    order: (recipe: 'pale' | 'porter') => {
      issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } });
      issue({ kind: 'route', batchId: 'b1', recipe, reason: 'label', source: 'label' });
    },
    retry: () => issue({ kind: 'retry', batchId: 'b1', by: 'ada', via: 'terminal' }),
    advance: (ms: number) => {
      now = after(now, ms);
    },
    openWith,
    /** A driver whose new sessions get no id: the agent picks its own. */
    open: (runner: BrewerRunner, more: Partial<DriverOptions> = {}) =>
      openWith({
        runner,
        agent: 'other_sub',
        sessionId: () => undefined as unknown as string,
        ...more,
      }),
    /** Ticks until `done`, for a bounded number of turns. */
    until: async (driver: Driver, done: () => boolean, what: string) => {
      for (let turn = 0; turn < 40; turn += 1) {
        await driver.tick();
        if (done()) return;
        await new Promise(setImmediate);
      }
      assert.fail(
        `never ${what}: ${events()
          .map((event) => event.type)
          .join(' ')}`,
      );
    },
    /** The headless runner, whose starts play `outputs` in turn, the last one again. */
    headless: (outputs: Output[]) => {
      let started = 0;
      /** The ids recorded once each run's lines were read, while its process still ran. */
      const whileRunning: unknown[][] = [];
      const deps: RunnerDeps = {
        agent: other.agent,
        program: '/opt/other/bin/other',
        plan: plans.plan,
        stream: async (_file, _args, { onLine, signal }) => {
          const output = outputs[Math.min(started, outputs.length - 1)] as Output;
          started += 1;
          for (const line of output.lines) onLine(line);
          await new Promise(setImmediate);
          whileRunning.push(recorded().map((event) => event.sessionId));
          if (output.hang === true && signal?.aborted === false) {
            await new Promise((done) => signal.addEventListener('abort', done, { once: true }));
          }
          return signal?.aborted
            ? { exitCode: null, stderr: '', killed: 'stopped' }
            : { exitCode: 0, stderr: '' };
        },
        files: {
          ...files,
          readOutDoc: () => ({ kind: 'text', text: report }),
          copyOutDoc: () => {},
        },
        now: () => now,
        wait: async () => {},
        ...clean,
      };
      return { whileRunning, runner: brewerRunnerWith(deps) };
    },
    /**
     * The interactive runner, whose sessions run `during` in turn while they are open and leave the
     * out doc `docs` names for each.
     */
    interactive: (
      during: ((session: OpenSession) => Promise<void> | void)[] = [],
      docs: ('valid' | 'missing')[] = [],
    ) => {
      let clock = openedAt;
      let open = false;
      let opened = 0;
      const said: string[] = [];
      /** How often the agent was asked for an id since the last session closed. */
      let askedByClose = 0;
      const deps: InteractiveRunnerDeps & {
        wait: (ms: number, signal: AbortSignal) => Promise<void>;
      } = {
        claude: '/opt/other/bin/other',
        agent: other.agent,
        plan: plans.plan,
        headless: () => assert.fail('no attempt runs headless'),
        foreground: async (_program, _args, cwd) => {
          open = true;
          const script = during[opened];
          opened += 1;
          await script?.({
            cwd,
            /** Lets `turns` pass with the session open, the driver's heartbeat looking at it. */
            stayOpen: async (ref, turns = 5) => {
              for (let turn = 0; turn < turns; turn += 1) {
                clock = after(clock, minute);
                runner.progress(ref);
                await new Promise(setImmediate);
              }
            },
          });
          open = false;
          askedByClose = other.asked.length;
          return 0;
        },
        terminalEnv: {},
        platform: 'linux',
        files: {
          ...files,
          writePrompt: () => {},
          readOutDoc: () =>
            docs[opened - 1] === 'missing' ? { kind: 'missing' } : { kind: 'text', text: report },
        },
        ...clean,
        now: () => clock,
        say: (line) => said.push(line),
        // While a session is open a wait passes at once; after it none ends.
        wait: () =>
          new Promise<void>((done) => {
            if (open) setImmediate(done);
          }),
      };
      const runner = interactiveBrewerRunnerWith(deps);
      return { runner, said, asksSinceClose: () => other.asked.length - askedByClose };
    },
  };
};

interface OpenSession {
  cwd: string;
  stayOpen: (ref: AttemptRef, turns?: number) => Promise<void>;
}

const brew = { batchId: 'b1', stepId: 'brew', attempt: 1 };
const talk = { batchId: 'b1', stepId: 'talk', attempt: 1 };
/** The event that records `LATE_ID` for attempt `ref`, its time aside. */
const lateEvent = (ref: AttemptRef) =>
  withoutAt(attemptSessionEvent({ ...ref, sessionId: LATE_ID }));

describe('a session id the agent picks, in a headless run', () => {
  it('an agent that gives its session id only after the start is recorded and continued', async (t) => {
    const b = brewery(t);
    b.order('pale');
    const { runner } = b.headless([
      { lines: [sessionLine(LATE_ID), OUT_OF_TURNS_LINE] },
      { lines: [sessionLine(LATE_ID)] },
    ]);
    const driver = await b.open(runner);

    await b.until(driver, () => b.finishes().length === 2, 'finished the retry');

    assert.deepStrictEqual(b.agent.runs, [
      { kind: 'run', id: undefined },
      { kind: 'continue', id: LATE_ID },
    ]);
    const [first, second] = b.starts().map((start) => start.session);
    assert.deepStrictEqual(Object.keys(first ?? {}).sort(), ['agent', 'worktree']);
    assert.deepStrictEqual(second, {
      id: LATE_ID,
      agent: 'other_sub',
      resumes: LATE_ID,
      worktree: first?.worktree,
    });
    // The retry, whose id is recorded on its start, records none of its own.
    assert.deepStrictEqual(b.recorded(), [lateEvent(brew)]);
    const ofFirst = b
      .events()
      .filter((event) => 'attempt' in event && event.attempt === 1)
      .map((event) => event.type);
    assert.deepStrictEqual(ofFirst.slice(-4), [
      'step.started',
      'attempt.session',
      'attempt.read',
      'step.finished',
    ]);
    assert.deepStrictEqual(
      b.finishes().map(({ outcome }) => outcome.kind),
      ['failed', 'succeeded'],
    );
  });

  it("records a run's id while the run goes on, so the retry after a stopped driver continues its session", async (t) => {
    const b = brewery(t);
    b.order('pale');
    const dead = b.headless([{ lines: [sessionLine(LATE_ID)], hang: true }]);
    const first = await b.open(dead.runner);
    await b.until(first, () => dead.whileRunning.length === 1, 'read the output');
    assert.deepStrictEqual(dead.whileRunning, [[LATE_ID]]);

    // That driver dies: its leases run out, and one started again takes the batch.
    b.advance(10 * minute);
    const live = b.headless([{ lines: [] }]);
    const second = await b.open(live.runner);
    await b.until(second, () => b.finishes().length === 2, 'finished the retry');

    assert.deepStrictEqual(b.agent.runs, [
      { kind: 'run', id: undefined },
      { kind: 'continue', id: LATE_ID },
    ]);
    assert.equal(b.starts()[1]?.session?.resumes, LATE_ID);
  });

  it('keeps the first id of an attempt whose agent gives a second one', async (t) => {
    const b = brewery(t);
    b.order('pale');
    const { runner } = b.headless([
      { lines: [sessionLine(LATE_ID), sessionLine(SECOND_ID), OUT_OF_TURNS_LINE] },
      { lines: [] },
    ]);
    const driver = await b.open(runner);

    await b.until(driver, () => b.finishes().length === 2, 'finished the retry');

    assert.deepStrictEqual(b.agent.runs[1], { kind: 'continue', id: LATE_ID });
    assert.equal(b.starts()[1]?.session?.id, LATE_ID);
  });

  it('never records nor passes on an id the agent does not take, and ends blocked on its environment', async (t) => {
    const b = brewery(t);
    b.order('pale');
    // A run that goes on after the line: the attempt ends only when the runner stops it.
    const { runner } = b.headless([{ lines: [sessionLine(REFUSED_ID)], hang: true }]);
    const driver = await b.open(runner);

    await b.until(driver, () => b.finishes().length === 1, 'finished the attempt');

    const outcome = b.finishes()[0]?.outcome;
    assert.equal(outcome?.kind, 'failed');
    assert.match(outcome.reason, /^blocked \(environment\): /);
    assert.deepStrictEqual(b.recorded(), []);
    const log = JSON.stringify(b.events());
    for (const key of ['sessionId', 'id', 'resumes']) {
      assert.ok(!log.includes(`"${key}":${JSON.stringify(REFUSED_ID)}`), log);
    }
    assert.deepStrictEqual(b.agent.runs, [{ kind: 'run', id: undefined }]);
  });

  it('retries an attempt that ended before the agent gave an id in a fresh session, with the reason recorded', async (t) => {
    const b = brewery(t);
    b.order('pale');
    const dead = b.headless([{ lines: [], hang: true }]);
    const first = await b.open(dead.runner);
    await b.until(first, () => dead.whileRunning.length === 1, 'started the run');

    b.advance(10 * minute);
    const live = b.headless([{ lines: [] }]);
    const second = await b.open(live.runner);
    await b.until(second, () => b.finishes().length === 2, 'finished the retry');

    assert.deepStrictEqual(b.agent.runs, [
      { kind: 'run', id: undefined },
      { kind: 'run', id: undefined },
    ]);
    const session = b.starts()[1]?.session;
    assert.equal(session?.resumes, undefined);
    assert.match(session?.fallback ?? '', /^brew#1 .*\bid\b/);
  });
});

describe('a session id the agent picks, in a session with the engineer', () => {
  const stuck = (driver: Driver) => () => driver.state().batches.get('b1')?.lane.kind === 'stuck';

  it('records the id the agent gives for the session it opened, while the session is still open', async (t) => {
    const b = brewery(t);
    b.order('porter');
    let whileOpen: unknown[] = [];
    const { runner } = b.interactive([
      async ({ cwd, stayOpen }) => {
        b.agent.records.push({ id: LATE_ID, cwd, startedAt: after(openedAt, 1000) });
        await stayOpen(talk);
        whileOpen = b.recorded();
      },
    ]);
    const driver = await b.open(runner, { sessions: true });

    await b.until(driver, () => b.finishes().length === 1, 'finished the session');

    assert.deepStrictEqual(whileOpen, [lateEvent(talk)]);
  });

  it('asks in the worktree and from the time the session opened, so another session is not taken for it', async (t) => {
    const b = brewery(t);
    b.order('porter');
    let worktree = '';
    const { runner } = b.interactive([
      async ({ cwd, stayOpen }) => {
        worktree = cwd;
        b.agent.records.push(
          { id: 'other-4', cwd, startedAt: after(openedAt, -minute) },
          { id: 'other-5', cwd: join(cwd, '..', 'elsewhere'), startedAt: after(openedAt, 2000) },
        );
        // Its own session is kept only later, so a wrong question meets another's first.
        await stayOpen(talk);
        b.agent.records.push({ id: LATE_ID, cwd, startedAt: after(openedAt, 1000) });
        await stayOpen(talk);
      },
    ]);
    const driver = await b.open(runner, { sessions: true });

    await b.until(driver, () => b.finishes().length === 1, 'finished the session');

    assert.ok(b.agent.asked.length > 0, 'the agent was never asked');
    for (const asked of b.agent.asked) {
      assert.deepStrictEqual(asked, { cwd: worktree, startedAt: openedAt });
    }
    assert.deepStrictEqual(b.recorded(), [lateEvent(talk)]);
  });

  it('asks once more after the session closes for an id it did not have, and records it before the attempt ends', async (t) => {
    const b = brewery(t);
    b.order('porter');
    const { runner, asksSinceClose } = b.interactive([
      async ({ cwd, stayOpen }) => {
        await stayOpen(talk);
        // The agent writes its record as it closes.
        b.agent.records.push({ id: LATE_ID, cwd, startedAt: after(openedAt, 1000) });
      },
    ]);
    const driver = await b.open(runner, { sessions: true });

    await b.until(driver, () => b.finishes().length === 1, 'finished the session');

    assert.equal(asksSinceClose(), 1);
    assert.deepStrictEqual(b.recorded(), [lateEvent(talk)]);
    const types: string[] = b.events().map((event) => event.type);
    assert.ok(types.indexOf('attempt.session') < types.indexOf('step.finished'), types.join(' '));
  });

  it('goes on through openSession in the session whose out doc was refused, with the recorded id and that first message', async (t) => {
    const b = brewery(t);
    b.order('porter');
    const { runner } = b.interactive(
      [
        async ({ cwd, stayOpen }) => {
          b.agent.records.push({ id: LATE_ID, cwd, startedAt: after(openedAt, 1000) });
          await stayOpen(talk);
        },
      ],
      ['missing', 'valid'],
    );
    const driver = await b.open(runner, { sessions: true, resumes: () => true });
    await b.until(driver, stuck(driver), 'waited for a person');
    b.retry();
    await b.until(driver, () => b.finishes().length === 2, 'finished the retry');

    const again = b.agent.opened[1];
    assert.deepStrictEqual(again?.session, { kind: 'resume', id: LATE_ID });
    assert.match(
      again.firstMessage ?? '',
      /^Read .+prompt\.md: out\.md was refused, and it says why\.$/,
    );
    const [first, second] = b.starts().map((start) => start.session);
    assert.deepStrictEqual(second, {
      id: LATE_ID,
      agent: 'other_sub',
      resumes: LATE_ID,
      worktree: first?.worktree,
    });
  });

  it('asks for no id again in a resumed session whose id is recorded, and records no second one', async (t) => {
    const b = brewery(t);
    b.order('porter');
    let askedBefore = 0;
    const { runner } = b.interactive(
      [
        async ({ cwd, stayOpen }) => {
          b.agent.records.push({ id: LATE_ID, cwd, startedAt: after(openedAt, 1000) });
          await stayOpen(talk);
        },
        async ({ cwd, stayOpen }) => {
          askedBefore = b.agent.asked.length;
          // A record a resumed session's watch would take for its own.
          b.agent.records.push({ id: SECOND_ID, cwd, startedAt: after(openedAt, 60 * minute) });
          await stayOpen({ ...talk, attempt: 2 });
        },
      ],
      ['missing', 'valid'],
    );
    const driver = await b.open(runner, { sessions: true, resumes: () => true });
    await b.until(driver, stuck(driver), 'waited for a person');
    b.retry();
    await b.until(driver, () => b.finishes().length === 2, 'finished the retry');

    assert.deepStrictEqual(b.agent.opened[1]?.session, { kind: 'resume', id: LATE_ID });
    assert.ok(askedBefore > 0, 'the first session never asked');
    assert.equal(b.agent.asked.length, askedBefore);
    assert.deepStrictEqual(b.recorded(), [lateEvent(talk)]);
  });

  for (const [what, id] of [
    ['never came', undefined],
    ['was not accepted', REFUSED_ID],
  ] as const) {
    it(`neither closes nor fails a session whose id ${what}: its valid out doc counts`, async (t) => {
      const b = brewery(t);
      b.order('porter');
      let stayed = false;
      const { runner } = b.interactive([
        async ({ cwd, stayOpen }) => {
          if (id !== undefined) {
            b.agent.records.push({ id, cwd, startedAt: after(openedAt, 1000) });
          }
          await stayOpen(talk, 8);
          stayed = true;
        },
      ]);
      const driver = await b.open(runner, { sessions: true });

      await b.until(driver, () => b.finishes().length === 1, 'finished the session');

      assert.ok(stayed);
      assert.ok(b.agent.asked.length > 0, 'the agent was never asked');
      assert.equal(b.finishes()[0]?.outcome.kind, 'succeeded');
      assert.deepStrictEqual(b.recorded(), []);
      const log = JSON.stringify(b.events());
      assert.ok(!log.includes(JSON.stringify(REFUSED_ID)), log);
    });
  }

  it('opens a fresh session for the retry of a refused out doc with no recorded id, and the attempt line says why', async (t) => {
    const b = brewery(t);
    b.order('porter');
    const { runner } = b.interactive([], ['missing', 'valid']);
    const driver = await b.open(runner, { sessions: true, resumes: () => true });
    await b.until(driver, stuck(driver), 'waited for a person');
    b.retry();
    await b.until(driver, () => b.finishes().length === 2, 'finished the retry');

    assert.deepStrictEqual(
      b.agent.opened.map(({ session }) => session.kind),
      ['new', 'new'],
    );
    const session = b.starts()[1]?.session;
    assert.equal(session?.resumes, undefined);
    assert.match(session?.fallback ?? '', /^talk#1 .*\bid\b/);
  });

  it('leaves an id that is not known yet out of the line it prints when a session opens', async (t) => {
    const b = brewery(t);
    b.order('porter');
    const { runner, said } = b.interactive();
    const driver = await b.open(runner, { sessions: true });

    await b.until(driver, () => b.finishes().length === 1, 'finished the session');

    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0] as string, /^foedrum brew: opening (?:a )?session of b1 talk#1 in /);
    assert.doesNotMatch(said[0] as string, /undefined/);
  });
});

describe('the id a new session starts with, as the agent object says', () => {
  it('is none for an agent that picks its own', () => {
    assert.strictEqual(newSessionId(lateIdAgent().agent), undefined);
  });

  it('is one claude takes, and another for each new session of claude', () => {
    const [first, second] = [newSessionId(claudeAgent), newSessionId(claudeAgent)];

    assert.ok(first !== undefined && claudeAgent.takesSessionId(first), String(first));
    assert.notStrictEqual(second, first);
  });
});

describe("claude's session id", () => {
  for (const [kind, recipe, sessions] of [
    ['a headless', 'pale', false],
    ['an interactive', 'porter', true],
  ] as const) {
    it(`is on step.started before claude starts, for ${kind} step`, async (t) => {
      const b = brewery(t);
      b.order(recipe);
      /** The ids on the step.started events as each run started. */
      const atStart: (string | undefined)[][] = [];
      const runner: BrewerRunner = {
        start: () => {
          atStart.push(b.starts().map((start) => start.session?.id));
          return { ended: new Promise(() => {}), stop: () => {} };
        },
        progress: () => undefined,
      };
      const driver = await b.openWith({ runner, sessions });

      await driver.drive();

      assert.equal(atStart.length, 1);
      const [id, ...more] = atStart[0] ?? [];
      assert.deepStrictEqual(more, []);
      assert.ok(id !== undefined && claudeAgent.takesSessionId(id), String(id));
    });
  }
});
