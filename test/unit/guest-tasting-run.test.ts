// The system run of a proven Dependabot bump, as the check runner runs it: the check step `run` of
// the guest-tasting recipe, at the head a person approved, the repository's setup first, through
// the checks' process runner and no model. A `command` passes when it exits 0 within the step's
// deadline; a `start` passes by the start rule (it exits 0 or is still running once `settle` has
// passed, and prints no error line before then). The settle time runs on injected timers, the
// process on a fake spawner: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import { passed } from '../../src/checks/gravity.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { readingText } from '../../src/engine/status-comment.ts';
import {
  type ExecProcess,
  type ExecResult,
  execProcessWith,
} from '../../src/platform/processes.ts';
import type { RepositorySetup, SystemRun } from '../../src/schemas/brewery-config.ts';
import type { GravityReading } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { FakeExitChild, fakeSpawner, recordedTimers } from '../helpers/fake-spawner.ts';
import { APPROVED_HEAD, claimOrigin } from '../helpers/pull-request-claim.ts';

const t0 = new Date('2026-12-19T12:00:00.000Z');
const deadlineAt = '2026-12-19T12:30:00.000Z';
const batchId = 'web-7';
const worktreePath = join('/work', 'run');
// Built at run time, so no scanner takes this file for one that holds a key.
const leak = ['ghp', 'A1b2'.repeat(9)].join('_');

/** The default of a repository that names no systemRun, as the order gives it. */
const START_DEFAULT = 'npm start';
const DEFAULT_SETTLE_MS = 10_000;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Call {
  label: string;
  file: string;
  cwd: string;
  shell: boolean | undefined;
  timeoutMs: number | undefined;
}

/** A process runner that answers `answer(file)` over the defaults of a run that passed, and records the calls. */
const recorded = (
  calls: Call[],
  label = 'run',
  answer: (file: string) => Partial<ExecResult> = () => ({}),
): ExecProcess => {
  return (file, _args, options) => {
    calls.push({
      label,
      file,
      cwd: options.cwd,
      shell: options.shell,
      timeoutMs: options.timeoutMs,
    });
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', output: '', ...answer(file) });
  };
};

interface Scenario {
  exec: ExecProcess;
  /** What the repository's systemRun is; none for a repository that names none. */
  systemRun?: SystemRun | undefined;
  setup?: { of: () => RepositorySetup | undefined; exec: ExecProcess };
  /** The clock of the run; the step's deadline is 30 minutes after `t0`. */
  now?: Date;
}

/** The check step `run` of a claimed pull request's batch, started at the approved head, ended. */
const stepOf = ({ exec, systemRun, setup, now = t0 }: Scenario): Promise<AttemptEnd> => {
  const ref = { batchId, stepId: 'run', attempt: 1 };
  const events = [
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 7, repo: 'acme/web' },
      routeBy: deadlineAt,
      claimedPullRequest: claimOrigin(APPROVED_HEAD),
    }),
    recipeChosenBy.label({ batchId, recipe: 'guest-tasting', reason: 'a claimed pull request' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at: t0.toISOString(),
      worktree: {
        repo: 'acme/web',
        path: worktreePath,
        branch: 'foedrum/web-7/run/1',
        commit: APPROVED_HEAD,
      },
    }),
  ];
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: {
      // The system run lists no check of the repository's.
      find: (_recipe, stepId) => (stepId === 'run' ? [] : ['typecheck']),
      any: () => true,
      proves: () => undefined,
      redProof: () => undefined,
      runsSystem: (_recipe, stepId) => stepId === 'run',
    },
    repositoryChecks: () => ({
      build: 'npm run build',
      typecheck: 'npm run typecheck',
      lint: 'npm run lint',
      format: 'npm run format',
      test: 'npm test',
    }),
    systemRun: () => systemRun,
    ...(setup === undefined ? {} : { setup }),
    testReport: () => undefined,
    exec,
    git: () => Promise.reject(new Error('no commits read')),
    clone: () => {
      throw new Error('no commits read');
    },
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    clock: () => now,
    platform: 'linux',
    sandbox: true,
  });
  const limits = { outDoc: { file: 'out.md', schema: undefined as never } };
  return runner.start({ ref, limits }).ended;
};

/** What the run read: the last reading of the step, which is the system's, never the setup's. */
const runReading = (end: AttemptEnd): GravityReading => {
  const readings = (end.readings ?? []).filter(
    (reading) => reading.result === 'skipped' || reading.setup !== true,
  );
  const reading = readings.at(-1);
  assert.ok(reading !== undefined, 'the step recorded no reading of the system run');
  return reading;
};

const tailOf = (reading: GravityReading): string =>
  reading.result === 'skipped' ? '' : reading.tail;

describe('the system run step of a claimed pull request: a command', () => {
  const demo: SystemRun = { command: 'npm run demo', briefLines: 30 };

  it("a proven Dependabot bump runs the repository's systemRun command at its head", async () => {
    const calls: Call[] = [];
    const end = await stepOf({
      exec: recorded(calls),
      systemRun: demo,
      setup: { of: () => ({ command: 'npm ci', timeout: '10m' }), exec: recorded(calls, 'setup') },
    });
    // The setup first, then the command, both in the worktree of the head.
    assert.deepEqual(
      calls.map(({ label, file, cwd }) => [label, file, cwd]),
      [
        ['setup', 'npm ci', worktreePath],
        ['run', 'npm run demo', worktreePath],
      ],
    );
    assert.equal(calls[1]?.shell, true);
    assert.equal(end.ending.kind, 'succeeded');
    const reading = runReading(end);
    assert.ok(reading.result === 'exited');
    assert.equal(reading.exitCode, 0);
    assert.equal(reading.command, 'npm run demo');
  });

  it('records a systemRun command that exits with a code as a failed run, and still ends the step succeeded', async () => {
    const end = await stepOf({
      exec: recorded([], 'run', () => ({ exitCode: 3, output: 'demo failed\n' })),
      systemRun: demo,
    });
    const reading = runReading(end);
    assert.ok(reading.result === 'exited');
    assert.equal(reading.exitCode, 3);
    assert.ok(!passed(reading));
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('fails a systemRun command that does not end by the deadline of the step', async () => {
    const calls: Call[] = [];
    const end = await stepOf({
      exec: recorded(calls, 'run', () => ({ exitCode: null, killed: 'timed-out' })),
      systemRun: demo,
    });
    const reading = runReading(end);
    assert.ok(reading.result === 'killed');
    assert.equal(reading.killed, 'timed-out');
    // The step has 30 minutes left, and the command is killed within them.
    const timeout = calls[0]?.timeoutMs;
    assert.ok(timeout !== undefined && timeout <= 30 * 60_000, String(timeout));
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('passes a systemRun command that exits 0 whatever it prints, the start rule being for a start only', async () => {
    const end = await stepOf({
      exec: recorded([], 'run', () => ({ output: 'Error: handled and logged\nnpm error noted\n' })),
      systemRun: demo,
    });
    assert.ok(passed(runReading(end)));
  });

  it('leaves out of the reading each line of the run that looks like a secret', async () => {
    const end = await stepOf({
      exec: recorded([], 'run', () => ({ output: `starting\nAuthorization ${leak}\nfinished\n` })),
      systemRun: demo,
    });
    const tail = tailOf(runReading(end));
    assert.ok(tail.includes('starting') && tail.includes('finished'), tail);
    assert.ok(!tail.includes(leak), tail);
    assert.doesNotMatch(tail, /A1b2/);
    assert.match(tail, /left out: a line that looks like a secret/);
  });
});

describe('the system run step of a claimed pull request: a start', () => {
  /** The step run over the real process runner on a fake spawner and injected timers. */
  const started = (
    systemRun: SystemRun | undefined,
    child = new FakeExitChild(),
    now: Date = t0,
  ) => {
    const { spawned, killed, spawner } = fakeSpawner(child);
    const timers = recordedTimers();
    let over = false;
    const ended = stepOf({ exec: execProcessWith(spawner, timers), systemRun, now }).then((end) => {
      over = true;
      return end;
    });
    /** Lets the runner reach its process, and says so when it never started one. */
    const reached = async (): Promise<void> => {
      for (let turns = 0; turns < 50 && spawned.length === 0 && !over; turns++) await settle();
      assert.equal(spawned.length, 1, 'the app was not started');
    };
    return { child, spawned, killed, timers, ended, reached };
  };

  it('with no systemRun the run starts npm start and passes when it is still running after the settle time', async () => {
    const app = started(undefined);
    await app.reached();
    assert.equal(app.spawned[0]?.file, START_DEFAULT);
    assert.equal(app.spawned[0]?.shell, true);
    assert.ok(app.timers.delays.includes(DEFAULT_SETTLE_MS), app.timers.delays.join());
    app.child.stdout.write('listening on 3000\n');
    await settle();
    app.timers.fireDelay(DEFAULT_SETTLE_MS);
    const end = await app.ended;
    const reading = runReading(end);
    assert.ok(passed(reading), JSON.stringify(reading));
    assert.equal(reading.result === 'skipped' ? '' : reading.command, START_DEFAULT);
    assert.ok(tailOf(reading).includes('listening on 3000'), tailOf(reading));
    assert.equal(end.ending.kind, 'succeeded');
  });

  it("settles after the repository's own settle time and starts its own line", async () => {
    const app = started({ start: 'npm run serve', settle: '30s', briefLines: 30 });
    await app.reached();
    assert.equal(app.spawned[0]?.file, 'npm run serve');
    assert.ok(app.timers.delays.includes(30_000), app.timers.delays.join());
    assert.ok(!app.timers.delays.includes(DEFAULT_SETTLE_MS), app.timers.delays.join());
    app.timers.fireDelay(30_000);
    assert.ok(passed(runReading(await app.ended)));
  });

  it('a start that exits 0 before the settle time passes', async () => {
    const app = started(undefined);
    await app.reached();
    app.child.stdout.write('built the cache\n');
    await settle();
    app.child.close(0);
    const end = await app.ended;
    assert.ok(passed(runReading(end)), JSON.stringify(runReading(end)));
    assert.deepEqual(app.killed, []);
  });

  it('a start that exits with another code fails the run and names the code', async () => {
    const app = started(undefined);
    await app.reached();
    app.child.stderr.write('cannot start\n');
    await settle();
    app.child.close(2);
    const reading = runReading(await app.ended);
    assert.ok(reading.result === 'exited');
    assert.equal(reading.exitCode, 2);
    assert.ok(!passed(reading));
    const said = readingText(reading);
    assert.ok(said.includes(START_DEFAULT) && said.includes('exit code 2'), said);
  });

  it('fails a start that a signal ended, and names the signal', async () => {
    const app = started(undefined);
    await app.reached();
    app.child.close(null, 'SIGSEGV');
    const reading = runReading(await app.ended);
    assert.ok(!passed(reading));
    assert.ok(readingText(reading).includes('SIGSEGV'), readingText(reading));
  });

  // What an error line is, as the order fixes it: `npm ERR!`, `npm error` or `Uncaught` at the start
  // of a line, or `Error:` after only word characters (`TypeError:`), on stdout or on stderr.
  const errorLines: [string, string][] = [
    ['npm ERR!', 'npm ERR! code ELIFECYCLE'],
    ['npm error', 'npm error code ELIFECYCLE'],
    ['Uncaught', 'Uncaught ReferenceError: app is not defined'],
    ['Error:', 'Error: listen EADDRINUSE: address already in use :::3000'],
    ['an Error: after word characters and spaces', '  TypeError: app.listen is not a function'],
  ];
  for (const [what, line] of errorLines) {
    for (const pipe of ['stdout', 'stderr'] as const) {
      const exact =
        'a start that prints an error line before the settle time fails the run and names the line';
      const named = what === 'Error:' && pipe === 'stdout' ? exact : `${exact}: ${what} on ${pipe}`;
      it(named, async () => {
        const app = started(undefined);
        await app.reached();
        app.child.stdout.write('starting\n');
        app.child[pipe].write(`${line}\n`);
        await settle();
        // The run may fail on the line at once or at the settle time; only the settle timer runs.
        if (app.timers.waiting(DEFAULT_SETTLE_MS)) app.timers.fireDelay(DEFAULT_SETTLE_MS);
        const reading = runReading(await app.ended);
        assert.ok(!passed(reading), JSON.stringify(reading));
        assert.ok(tailOf(reading).includes(line), tailOf(reading));
        // The reason names the error line itself, not the 'starting' line printed before it.
        const said = readingText(reading);
        assert.ok(said.includes(line.trim()), said);
        assert.ok(!said.includes('starting'), said);
      });
    }
  }

  it('fails a start that exits 0 after it printed an error line', async () => {
    const app = started(undefined);
    await app.reached();
    app.child.stdout.write('Error: the port is taken\n');
    await settle();
    app.child.close(0);
    assert.ok(!passed(runReading(await app.ended)));
  });

  it('passes a start whose output only mentions an error in the middle of a line', async () => {
    const app = started(undefined);
    await app.reached();
    app.child.stdout.write('logged: no Error: here\nretry on error, 0 errors\nlistening\n');
    await settle();
    app.timers.fireDelay(DEFAULT_SETTLE_MS);
    const reading = runReading(await app.ended);
    assert.ok(passed(reading), JSON.stringify(reading));
  });

  it('the started process tree is stopped once the settle time passed', async () => {
    const app = started(undefined, new FakeExitChild(7_001));
    await app.reached();
    await settle();
    assert.deepEqual(app.killed, [], 'killed before the settle time passed');
    // The step's deadline stays unreached: the tree is stopped by the settle time alone.
    app.timers.fireDelay(DEFAULT_SETTLE_MS);
    const end = await app.ended;
    assert.deepEqual(app.killed, [7_001]);
    assert.ok(passed(runReading(end)), JSON.stringify(runReading(end)));
  });

  it('fails a start that is still running when the deadline of the step passes before the settle time', async () => {
    // One minute is left of the step, and the settle time is five.
    const app = started(
      { start: 'npm start', settle: '5m', briefLines: 30 },
      new FakeExitChild(7_002),
      new Date(Date.parse(deadlineAt) - 60_000),
    );
    await app.reached();
    assert.ok(app.timers.waiting(300_000), app.timers.delays.join());
    app.timers.fireOtherThan(300_000);
    const reading = runReading(await app.ended);
    assert.ok(!passed(reading), JSON.stringify(reading));
    assert.ok(
      reading.result === 'killed' && reading.killed === 'timed-out',
      JSON.stringify(reading),
    );
    assert.deepEqual(app.killed, [7_002]);
  });

  it('leaves out of the reading of a start each line that looks like a secret', async () => {
    const app = started(undefined);
    await app.reached();
    app.child.stdout.write(`listening\nAuthorization ${leak}\n`);
    await settle();
    app.timers.fireDelay(DEFAULT_SETTLE_MS);
    const tail = tailOf(runReading(await app.ended));
    assert.ok(tail.includes('listening'), tail);
    assert.ok(!tail.includes(leak), tail);
    assert.match(tail, /left out: a line that looks like a secret/);
  });
});
