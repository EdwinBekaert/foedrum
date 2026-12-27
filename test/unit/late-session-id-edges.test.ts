// An agent that picks its own session id, where an id is missing, late or fails to record: the fold,
// the runners, foedrum resume, the driver's order of events and a chaos run with worktrees. No
// process starts.

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { scoutFolderOf } from '../../src/brewers/attempt-session.ts';
import {
  type InteractiveRunnerDeps,
  interactiveBrewerRunnerWith,
} from '../../src/brewers/interactive-runner.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, type RunnerDeps } from '../../src/brewers/runner.ts';
import { type ResumeSetup, type ResumeShell, runResume } from '../../src/cli/resume.ts';
import type { AttemptLimits } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { RecordedEvent } from '../../src/engine/decide.ts';
import { openDriver } from '../../src/engine/driver.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import {
  type ChaosRun,
  fakeCodeHost,
  killPlan,
  openChaosEngine,
  runChaos,
} from '../helpers/chaos.ts';
import { generateScenario, recording } from '../helpers/event-sequences.ts';
import { attemptSessionEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import {
  LATE_ID,
  lateIdAgent,
  lateSession,
  OUT_OF_TURNS_LINE,
  sessionLine,
} from '../helpers/late-id-agent.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const deadlineAt = '2026-10-16T12:00:00.000Z';
const report = outDoc({ status: 'done', summary: 'Done' });
const ref = { batchId: '12-1', stepId: 'brew', attempt: 1 };
const clean = {
  scan: async () => ({ kind: 'scanned', findings: [] }) as const,
  touches: async (_clone: string, _commit: string, paths: readonly string[]) =>
    ({ kind: 'read', present: new Set(paths) }) as const,
};

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
assert.ok(assembled.kind === 'assembled');

/** The plan of an attempt whose new session has no id yet. */
const latePlan = (more: Partial<AttemptPlan> = {}): AttemptPlan => ({
  cwd: '/work/tree',
  env: {},
  prompt: assembled.prompt,
  call: {
    model: 'other-model',
    effort: 'low',
    maxTurns: 3,
    tools: [],
    session: { kind: 'new', id: '' },
  },
  permissions: { allow: [], deny: [], sandbox: false },
  settingsFile: '/work/attempt/settings.json',
  ...more,
});

const limits: AttemptLimits = {
  outDoc: { file: 'out.md', schema: OutDocFrontmatter },
  maxTurns: 3,
  commitsSince: 'c'.repeat(40),
};

describe('the fold of attempt.session', () => {
  const ordered = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  ];
  const given = attemptSessionEvent({ ...ref, sessionId: LATE_ID });

  it('refuses it for an attempt that has not started, or started with no session', () => {
    assert.throws(() => fold([...ordered, given]), /is not started/);
    const bare = eventBuilders['step.started'](ref);
    assert.throws(() => fold([...ordered, bare, given]), /has no session/);
  });

  it("gives a resumed attempt the scout folder of the session it continues, not one named from the agent's id", () => {
    const worktree = '/work/acme.app/attempts/12-1/brew/1';
    const again = { ...ref, attempt: 2 };
    const state = fold([
      ...ordered,
      eventBuilders['step.started']({ ...ref, session: lateSession(worktree) }),
      given,
      eventBuilders['step.finished']({
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason: 'tests fail' },
      }),
      eventBuilders['step.scheduled']({ ...again, deadlineAt }),
      eventBuilders['step.started']({
        ...again,
        session: { id: LATE_ID, agent: 'other_sub', resumes: LATE_ID, worktree },
      }),
    ]);
    const attempts = state.batches.get('12-1')?.steps.get('brew')?.attempts;
    const folders = [1, 2].map((n) => {
      const attempt = attempts?.get(n);
      assert.ok(attempt !== undefined && attempt.phase !== 'scheduled' && attempt.session);
      return scoutFolderOf('scouting', '12-1', attempt.session);
    });
    assert.equal(folders[1], folders[0]);
    assert.ok(!folders[0]?.includes(LATE_ID), folders[0]);
  });
});

describe('a headless run of a late-id agent', () => {
  /** Runs one attempt whose check before its end fails, playing `outputs` in turn. */
  const sentBack = async (outputs: string[][]) => {
    const other = lateIdAgent();
    const starts: (readonly string[])[] = [];
    const deps: RunnerDeps = {
      agent: other.agent,
      program: '/opt/other/bin/other',
      plan: async () =>
        latePlan({
          commits: { clone: '/work/clone.git', branch: 'foedrum/12-1/brew/1', baseMerges: [] },
          sendBack: {
            checks: [{ check: 'typecheck', command: 'tsc', files: false }],
            redTests: [],
            deadlineAt,
            env: {},
            unsandboxed: false,
          },
        }),
      stream: async (_file, args, { onLine }) => {
        starts.push(args);
        for (const line of outputs[starts.length - 1] ?? []) onLine(line);
        return { exitCode: 0, stderr: '' };
      },
      checks: async () => ({ exitCode: 1, stdout: 'it fails\n', stderr: '', output: 'it fails\n' }),
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        readOutDoc: () => ({ kind: 'text', text: report }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
        copyOutDoc: () => {},
      },
      now: () => t0,
      wait: async () => {},
      commits: async () => ({ kind: 'counted', count: 1 }),
      ...clean,
    };
    const end = await brewerRunnerWith(deps).start({ ref, limits }).ended;
    return { end, starts };
  };

  it('sends the brewer back in the session whose id came, also with nothing to record it', async () => {
    const { starts, end } = await sentBack([[sessionLine(LATE_ID)], []]);
    assert.deepStrictEqual(starts, [['run'], ['continue', LATE_ID]], JSON.stringify(end));
  });

  it('sends no brewer back whose session id never came: its first end stands', async () => {
    const { end, starts } = await sentBack([[]]);
    assert.deepStrictEqual(starts, [['run']]);
    assert.equal(end.ending.kind, 'succeeded');
  });
});

describe('a session with the engineer of a late-id agent', () => {
  const session = async (
    given: Pick<InteractiveRunnerDeps, 'wait'>,
    record: ((id: string) => void) | undefined,
    sessionId: () => string | undefined,
  ) => {
    const other = lateIdAgent();
    const deps: InteractiveRunnerDeps = {
      claude: '/opt/other/bin/other',
      agent: { ...other.agent, sessionId },
      plan: async () =>
        latePlan({
          interactive: { file: '/work/attempt/prompt.md', firstMessage: 'Read it.' },
          commits: { clone: '/work/clone.git', branch: 'foedrum/12-1/brew/1', baseMerges: [] },
        }),
      headless: () => assert.fail('no attempt runs headless'),
      // Open for a turn of the event loop.
      foreground: async () => {
        await new Promise(setImmediate);
        return 0;
      },
      terminalEnv: {},
      platform: 'linux',
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        writePrompt: () => {},
        readOutDoc: () => ({ kind: 'text', text: report }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
      },
      commits: async () => ({ kind: 'counted', count: 1 }),
      now: () => t0,
      say: () => {},
      ...given,
      ...clean,
    };
    const attempt = { ref, limits, ...(record === undefined ? {} : { recordSession: record }) };
    return await interactiveBrewerRunnerWith(deps).start(attempt).ended;
  };

  it('asks again every five seconds after an ask or a record that throws', async () => {
    const waits: number[] = [];
    const recorded: string[] = [];
    let asks = 0;
    let records = 0;
    const end = await session(
      {
        wait: (ms) => {
          waits.push(ms);
          return waits.length < 4 ? Promise.resolve() : new Promise(() => {});
        },
      },
      (id) => {
        records += 1;
        if (records === 1) throw new Error('database is locked');
        recorded.push(id);
      },
      () => {
        asks += 1;
        if (asks === 1) throw new Error('half a record');
        return LATE_ID;
      },
    );
    assert.deepStrictEqual([waits, recorded], [[5000, 5000, 5000], [LATE_ID]]);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('with no wait given, asks once as the session closes, and waits no longer', async () => {
    const recorded: string[] = [];
    await session(
      {},
      (id) => recorded.push(id),
      () => LATE_ID,
    );
    assert.deepStrictEqual(recorded, [LATE_ID]);
  });

  it('takes a session whose id nothing records', async () => {
    const end = await session({}, undefined, () => LATE_ID);
    assert.equal(end.ending.kind, 'succeeded');
  });
});

describe('foedrum resume of an attempt whose agent has given no session id', () => {
  const recipes = fakeRecipes({
    pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 1 }),
  });
  const worktree = (stepId: string) => join(sep, 'work-root', 'attempts', '31-1', stepId, '1');

  /** Batch 31-1 with a log that `play` writes, resumed; nothing may open. */
  const resumed = async (
    play: (
      issue: (command: Parameters<ReturnType<typeof createCommandLog>['issue']>[0]) => void,
      start: (stepId: string, id: string | undefined) => void,
    ) => void,
  ) => {
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    issue({ kind: 'order', batchId: '31-1', order: { issue: 31 } });
    issue({ kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' });
    play(issue, (stepId, id) => {
      const path = worktree(stepId);
      const session = id === undefined ? lateSession(path) : { ...lateSession(path), id };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          batchId: '31-1',
          stepId,
          attempt: 1,
          session,
          worktree: {
            repo: 'acme/api',
            path,
            branch: `foedrum/31-1/${stepId}/1`,
            commit: '1'.repeat(40),
          },
        }) as RecordedEvent,
      });
    });
    const shell = {
      cwd: join(sep, 'brewery'),
      openStore: () => ({ ...store, close: () => {} }),
      setup: async () => ({ kind: 'ready', setup: {} as ResumeSetup }),
      running: () => assert.fail('nothing is taken over'),
      claude: () => assert.fail('nothing opens'),
      now: () => t0,
    } as unknown as ResumeShell;
    const result = await runResume({ batch: '31-1' }, shell);
    store.close();
    return result;
  };

  it('refuses a running step, saying its agent has given none', async () => {
    const result = await resumed((_issue, start) => start('plan', undefined));
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /plan#1 of batch 31-1 has no session id yet/);
  });

  it('with no step named, refuses the latest attempt rather than open an earlier one', async () => {
    const result = await resumed((issue, start) => {
      start('plan', LATE_ID);
      issue({
        kind: 'finish',
        batchId: '31-1',
        stepId: 'plan',
        attempt: 1,
        ending: { kind: 'succeeded', output: {} },
      });
      start('implement', undefined);
      issue({
        kind: 'finish',
        batchId: '31-1',
        stepId: 'implement',
        attempt: 1,
        ending: { kind: 'failed', retryable: true, reason: 'tests fail' },
      });
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /implement#1 of batch 31-1 has no session id/);
  });
});

describe('a driver with a late-id agent', () => {
  it('records the id between the start and the end of the attempt, and retries with it', async (t) => {
    const loaded = loadRecipes({
      recipes: [recipeFile('pale', [brewerStep('brew', 'brewmaster')])],
      brewers: [brewerFile('brewmaster', { maxAttempts: 3 })],
    });
    assert.ok(loaded.valid);
    const store = openSqliteEventStore(':memory:');
    const intake = createCommandLog({ store, recipes: loaded.recipes });
    const other = lateIdAgent();
    const plans = createAttemptPlans({
      state: () => intake.state(),
      brewers: loaded.brewers,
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
    let runs = 0;
    const runner = brewerRunnerWith({
      agent: other.agent,
      program: '/opt/other/bin/other',
      plan: plans.plan,
      stream: async (_file, _args, { onLine }) => {
        runs += 1;
        onLine(sessionLine(LATE_ID));
        if (runs === 1) onLine(OUT_OF_TURNS_LINE);
        return { exitCode: 0, stderr: '' };
      },
      files: {
        writeSettings: () => {},
        writeSystemPrompt: () => {},
        readOutDoc: () => ({ kind: 'text', text: report }),
        clearOutDoc: () => {},
        restoreOutDoc: () => {},
        copyOutDoc: () => {},
      },
      now: () => t0,
      wait: async () => {},
      commits: async () => ({ kind: 'counted', count: 0 }),
      ...clean,
    });
    for (const command of [
      { kind: 'order', batchId: 'b1', order: { issue: 1 } },
      { kind: 'route', batchId: 'b1', recipe: 'pale', reason: 'label', source: 'label' },
    ] as const) {
      assert.equal(intake.issue(command, t0).kind, 'accepted');
    }
    const driver = await openDriver({
      store,
      recipes: loaded.recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: (of) => plans.limits(of),
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      runner,
      agent: 'other_sub',
      sessionId: () => undefined,
    });
    t.after(() => {
      driver.close();
      store.close();
    });
    const events = (): Event[] => store.eventsAfter(0).map(({ event }) => event);
    const finishes = () =>
      events().flatMap((event) => (event.type === 'step.finished' ? [event] : []));
    for (let turn = 0; turn < 40 && finishes().length < 2; turn += 1) {
      await driver.tick();
      await new Promise(setImmediate);
    }

    assert.deepStrictEqual(
      finishes().map(({ outcome }) => outcome.kind),
      ['failed', 'succeeded'],
    );
    const ofFirst = events()
      .filter((event) => 'attempt' in event && event.attempt === 1)
      .map((event) => event.type);
    assert.deepStrictEqual(ofFirst.slice(-4), [
      'step.started',
      'attempt.session',
      'attempt.read',
      'step.finished',
    ]);
  });
});

describe('chaos runs with worktrees and a late-id agent', () => {
  it('record a session id after its start, and restart from a log that holds it', async () => {
    let recorded = false;
    let killed = false;
    for (let seed = 1; seed <= 30 && !(recorded && killed); seed++) {
      const scenario = { moves: [], plays: [] };
      const source = recording(generateScenario(seed, 40, false, true), scenario);
      const host = fakeCodeHost();
      const engine = await openChaosEngine(
        ':memory:',
        (attempt) => source.play(attempt),
        killPlan(seed),
        host,
        { lateIds: true, worktrees: true },
      );
      try {
        const run: ChaosRun = { engine, host, scenario, moves: [] };
        await runChaos(run, source);
        if (engine.events().some((event) => event.type === 'attempt.session')) {
          recorded = true;
          killed ||= engine.kills.length > 0;
        }
      } finally {
        engine.close();
      }
    }
    assert.deepStrictEqual({ recorded, killed }, { recorded: true, killed: true });
  });
});
