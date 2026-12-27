// An agent that picks its own session id, where an id is missing, late or fails to record: the fold,
// the runners and foedrum resume. No process starts.

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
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
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { attemptSessionEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { LATE_ID, lateIdAgent, lateSession, sessionLine } from '../helpers/late-id-agent.ts';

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

  it("gives claude's resumed scout session the folder of the session it continues, named from its id", () => {
    const worktree = '/work/acme.app/attempts/12-1/brew/1';
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const claude = { id, agent: 'claude_sub', worktree };
    const again = { ...ref, attempt: 2 };
    const state = fold([
      ...ordered,
      eventBuilders['step.started']({ ...ref, session: claude }),
      eventBuilders['step.finished']({
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason: 'tests fail' },
      }),
      eventBuilders['step.scheduled']({ ...again, deadlineAt }),
      eventBuilders['step.started']({ ...again, session: { ...claude, resumes: id } }),
    ]);
    const attempts = state.batches.get('12-1')?.steps.get('brew')?.attempts;
    const folders = [1, 2].map((n) => {
      const attempt = attempts?.get(n);
      assert.ok(attempt !== undefined && attempt.phase !== 'scheduled' && attempt.session);
      return scoutFolderOf('scouting', '12-1', attempt.session);
    });
    const named = join(tmpdir(), `foedrum-scout-${id}`);
    assert.deepStrictEqual(folders, [named, named]);
  });
});

describe('a headless run of a late-id agent', () => {
  /** Runs one attempt whose check before its end fails, playing `outputs` in turn. */
  const sentBack = async (
    outputs: string[][],
    { takes, record }: { takes?: () => boolean; record?: (id: string) => void } = {},
  ) => {
    const other = lateIdAgent();
    const starts: (readonly string[])[] = [];
    const deps: RunnerDeps = {
      agent: takes === undefined ? other.agent : { ...other.agent, takesSessionId: takes },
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
    const attempt = { ref, limits, ...(record === undefined ? {} : { recordSession: record }) };
    const end = await brewerRunnerWith(deps).start(attempt).ended;
    return { end, starts };
  };

  it('sends the brewer back in the session whose id came on a later line, also with nothing to record it', async () => {
    const { starts, end } = await sentBack([['working', sessionLine(LATE_ID)], []]);
    assert.deepStrictEqual(starts, [['run'], ['continue', LATE_ID]], JSON.stringify(end));
  });

  it('sends no brewer back whose session id never came: its first end stands', async () => {
    const { end, starts } = await sentBack([[]]);
    assert.deepStrictEqual(starts, [['run']]);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('neither records nor passes on an id its agent takes and the event log refuses, and ends blocked on its environment', async () => {
    const recorded: string[] = [];
    const { end, starts } = await sentBack([['working', sessionLine('../x')], []], {
      takes: () => true,
      record: (id) => recorded.push(id),
    });
    assert.deepStrictEqual({ recorded, starts }, { recorded: [], starts: [['run']] });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(end.ending.summary, /gave a session id it does not take$/);
  });
});

describe('a session with the engineer of a late-id agent', () => {
  const session = async (
    given: Pick<InteractiveRunnerDeps, 'wait'>,
    record: ((id: string) => void) | undefined,
    sessionId: () => string | undefined,
    takes?: () => boolean,
  ) => {
    const other = lateIdAgent();
    const deps: InteractiveRunnerDeps = {
      claude: '/opt/other/bin/other',
      agent: {
        ...other.agent,
        sessionId,
        ...(takes === undefined ? {} : { takesSessionId: takes }),
      },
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

  it('passes over an id its agent takes and the event log refuses, and records the one that follows', async () => {
    const recorded: string[] = [];
    const given = ['../x', LATE_ID];
    let waits = 0;
    const end = await session(
      {
        // Two asks while the session is open, then no more.
        wait: () => {
          waits += 1;
          return waits <= 2 ? Promise.resolve() : new Promise(() => {});
        },
      },
      (id) => recorded.push(id),
      () => given.shift() ?? LATE_ID,
      () => true,
    );
    assert.deepStrictEqual(recorded, [LATE_ID]);
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('with no wait given, asks once as the session closes, and waits no longer', async (t) => {
    const set = t.mock.method(globalThis, 'setTimeout');
    const clear = t.mock.method(globalThis, 'clearTimeout');
    const recorded: string[] = [];
    await session(
      {},
      (id) => recorded.push(id),
      () => LATE_ID,
    );
    assert.deepStrictEqual(recorded, [LATE_ID]);
    // The five seconds' wait before the next ask was pending as the session closed.
    const waits = set.mock.calls.filter((call) => call.arguments[1] === 5000);
    assert.equal(waits.length, 1);
    const cleared = clear.mock.calls.map((call) => call.arguments[0]);
    assert.ok(cleared.includes(waits[0]?.result), 'the pending wait was not aborted');
  });

  it('asks no more after the session has closed, for an id that never came', async () => {
    let asks = 0;
    let waits = 0;
    await session(
      {
        // As waitFor: a wait ends once the session has closed. Only the first few end, so a watch
        // that goes on fails the counts below instead of hanging the test.
        wait: (_ms, signal) =>
          new Promise<void>((done) => {
            waits += 1;
            if (waits > 3) return;
            if (signal.aborted) done();
            else signal.addEventListener('abort', () => done(), { once: true });
          }),
      },
      undefined,
      () => {
        asks += 1;
        return undefined;
      },
    );
    await new Promise(setImmediate);
    assert.deepStrictEqual({ asks, waits }, { asks: 1, waits: 1 });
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
      start: (stepId: string, id: string | undefined, inWorktree?: boolean) => void,
    ) => void,
    step?: string,
  ) => {
    const store = openSqliteEventStore(':memory:');
    const log = createCommandLog({ store, recipes });
    const issue = (command: Parameters<typeof log.issue>[0]) =>
      assert.equal(log.issue(command, t0).kind, 'accepted', JSON.stringify(command));
    issue({ kind: 'order', batchId: '31-1', order: { issue: 31 } });
    issue({ kind: 'route', batchId: '31-1', recipe: 'pint', reason: 'label', source: 'label' });
    play(issue, (stepId, id, inWorktree = true) => {
      const path = worktree(stepId);
      const session = id === undefined ? lateSession(path) : { ...lateSession(path), id };
      const held = {
        repo: 'acme/api',
        path,
        branch: `foedrum/31-1/${stepId}/1`,
        commit: '1'.repeat(40),
      };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({
          batchId: '31-1',
          stepId,
          attempt: 1,
          session,
          ...(inWorktree ? { worktree: held } : {}),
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
    const result = await runResume({ batch: '31-1', step }, shell);
    store.close();
    return result;
  };

  it('refuses a finished attempt whose id is recorded but which has no worktree', async () => {
    const result = await resumed((issue, start) => {
      start('plan', LATE_ID, false);
      issue({
        kind: 'finish',
        batchId: '31-1',
        stepId: 'plan',
        attempt: 1,
        ending: { kind: 'failed', retryable: true, reason: 'tests fail' },
      });
    }, 'plan#1');
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /attempt plan#1 of batch 31-1 ran no brewer/);
  });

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
