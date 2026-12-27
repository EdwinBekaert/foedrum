// A stop signal while brew has a session open: the wait for a lauter session, what it records and
// starts, and the line that names the plan a lost session left. runBrew with the interactive
// runner over a `claude` the test closes by hand and a clock only the test moves, with the real
// out doc files in fake worktrees; no process starts.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { z } from 'zod';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { interactiveBrewerRunnerWith } from '../../src/brewers/interactive-runner.ts';
import { clearOutDocFile, restoreOutDocFile } from '../../src/brewers/runner.ts';
import { type BrewRequest, runBrew } from '../../src/cli/brew.ts';
import { brewShellOf, brewWriter } from '../../src/cli/brew-main.ts';
import { foregroundGate } from '../../src/cli/foreground-gate.ts';
import { INTERVAL_MS, type ServeShell } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import type { AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { readOutDocFile } from '../../src/platform/bounded-read.ts';
import { stopOnSignals } from '../../src/platform/processes.ts';
import { brewFixture, request } from '../helpers/brew-fixture.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { type Behaviour, behave, fakeBrewerRunner, outDoc } from '../helpers/fake-brewer-runner.ts';
import { flagValue } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { alternatives, subOrder } from '../helpers/mash-plan.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer, local, serveInputs } from '../helpers/serve-brewery.ts';

const t0 = Date.parse('2026-10-22T12:00:00.000Z');
const MINUTE = 60_000;
/** How long after a stop brew waits for a lauter session. */
const LAUTER_DEADLINE = 2 * MINUTE;

const Answer = z.object({
  summary: z.string(),
  subOrders: z.array(z.object({ id: z.string() })).optional(),
});

/** How Node names a file request still under way. */
const FILE_REQUEST = /^(FSReq|FileHandle.*Req)/;

/**
 * Lets everything run that waits for no timer. A file read under way is waited for however long
 * the disk takes, so the test's clock never moves past one; the real time bound only ends a hang.
 */
const settle = async (): Promise<void> => {
  const hung = performance.now() + 30_000;
  for (let idle = 0; idle < 50; idle++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (process.getActiveResourcesInfo().some((name) => FILE_REQUEST.test(name))) idle = 0;
    assert.ok(performance.now() < hung, 'a file request never ended');
  }
};

/** A clock only the test moves, and the waits that end as it passes their time. */
const fakeTime = () => {
  let now = t0;
  const timers = new Set<{ due: number; end: () => void }>();
  const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = {
        due: now + ms,
        end: () => {
          timers.delete(timer);
          signal.removeEventListener('abort', timer.end);
          resolve();
        },
      };
      timers.add(timer);
      signal.addEventListener('abort', timer.end);
    });
  const advance = async (ms: number): Promise<void> => {
    const until = now + ms;
    for (;;) {
      await settle();
      const [next] = [...timers].filter(({ due }) => due <= until).sort((a, b) => a.due - b.due);
      if (next === undefined) break;
      now = next.due;
      next.end();
    }
    now = until;
    await settle();
  };
  /** Moves the clock `ms` in one step and ends each wait then due once, so a long one costs no loop. */
  const jump = async (ms: number): Promise<void> => {
    await settle();
    now += ms;
    for (const timer of [...timers].filter(({ due }) => due <= now)) timer.end();
    await settle();
  };
  return { clock: () => new Date(now), wait, advance, jump };
};

/** The person's `claude` in the foreground: open until the test closes it. */
interface Session {
  cwd: string;
  /** Exits claude with `code`. */
  close: (code: number) => void;
}

const steward = brewer
  .replace('"cellarman"', '"steward"')
  .replace('"maxAttempts": 1', '"maxAttempts": 3');
const small = { model: 'light', effort: 'small' } as const;
const recipeOf = (name: string, steps: readonly object[]) => ({
  path: `recipes/${name}.jsonc`,
  text: JSON.stringify({
    name,
    type: 'brew',
    description: 'Brews an order with a person.',
    guidance: testGuidance,
    steps: [...steps, { action: 'openPullRequest' }],
    testFirst: false,
  }),
});
// A step follows the lauter, so its recorded end makes one due.
const review = recipeOf('review', [
  brewerStep('plan', 'steward', small),
  { id: 'approval', gate: 'human', deadline: '1h' },
  brewerStep('lauter', 'steward', {
    ...small,
    interactive: true,
    chosenBy: 'lauter',
    prompt: 'Correct it with me.',
  }),
  brewerStep('notes', 'steward', small),
]);
// An interactive step no lauter chooses, as a pilot's panel is.
const panel = recipeOf('panel', [
  brewerStep('panel', 'steward', { ...small, interactive: true, prompt: 'Sit with me.' }),
]);

const approved = behave.succeedWith({ verdict: 'approve', findings: [] }, 'Nothing here');
/** The mash up to its review: a plan its two lenses approve. */
const mashPlanned: Readonly<Record<string, readonly Behaviour[]>> = {
  plan: [behave.succeedWith({ subOrders: [subOrder('schema')], alternatives }, 'Planned')],
  coverage: [approved],
  sizing: [approved],
};
const correctedPlan = outDoc({
  status: 'done',
  summary: 'Corrected',
  subOrders: [subOrder('schema'), subOrder('writer')],
  alternatives,
});
const notes = outDoc({ status: 'done', summary: 'Refined by hand' });

describe('runBrew and a stop while a session is open (#616)', () => {
  const f = brewFixture();
  let time: ReturnType<typeof fakeTime>;
  let sessions: Session[];
  /** Called as each session opens. */
  let opening: (session: Session) => void;
  /** `<step>#<attempt>` of each headless attempt. */
  let headless: string[];
  let signals: Map<NodeJS.Signals, () => void>;

  /** The Brewery with the two recipes above and Foedrum's own, the mash among them. */
  const setupWith = (): ServeSetup => {
    const inputs = serveInputs({
      files: { ...serveInputs().files, local: local({ workRoot: f.dir.path }) },
    });
    const { brewery } = inputs.files;
    const { defaults } = readBreweryFiles(f.dir.path);
    const result = serveSetup({
      ...inputs,
      files: {
        ...inputs.files,
        brewery: {
          ...brewery,
          recipes: [...brewery.recipes, review, panel],
          brewers: [...brewery.brewers, { path: 'brewers/steward.md', text: steward }],
          ...(defaults === undefined ? {} : { defaults }),
        },
      },
    });
    return result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  };

  beforeEach(() => {
    f.setup = setupWith();
    time = fakeTime();
    sessions = [];
    opening = () => {};
    headless = [];
  });

  /** Gives order 12 the recipe `name`. */
  const ordered = (name: string): void => {
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: [`recipe:${name}`],
            author: 'ann',
            title: 'Export the batches',
            body: 'Add an export of the batches.',
          },
        ],
      },
    });
  };

  /**
   * brew's shell as brew-main makes it: the foreground gate, the stop signals behind it, and the
   * interactive runner, its headless attempts playing `scripts`.
   */
  const shellOf = (
    scripts: Readonly<Record<string, readonly Behaviour[]>>,
    print: (line: string) => void = (line) => f.lines.push(line),
  ): ServeShell => {
    signals = new Map();
    const gate = foregroundGate(print, (name, handler) => signals.set(name, handler));
    const inner = fakeBrewerRunner(scripts);
    const scripted = (plan: (attempt: AttemptStart) => Promise<AttemptPlan>): BrewerRunner => ({
      start: (attempt) => {
        headless.push(`${attempt.ref.stepId}#${attempt.ref.attempt}`);
        let stopRun = () => {};
        const ended = plan(attempt).then(async (planned) => {
          const run = inner.start(attempt);
          stopRun = () => run.stop();
          const end = await run.ended;
          // The out doc stays in its worktree, which a later step reads.
          if (end.outDoc !== undefined) {
            mkdirSync(planned.cwd, { recursive: true });
            writeFileSync(join(planned.cwd, attempt.limits.outDoc.file), end.outDoc);
          }
          return end;
        });
        return { ended, stop: () => stopRun() };
      },
      progress: inner.progress,
    });
    const base = f.shell(behave.succeed(), {
      out: gate.out,
      signal: stopOnSignals(gate.listen),
      clock: time.clock,
      wait: time.wait,
      timer: time.wait,
      lock: (_workRoot, { owner }) => {
        f.lock = fakeLock(owner);
        return f.lock;
      },
    });
    return brewShellOf(base, undefined, (claude, plan, opensResumed) =>
      interactiveBrewerRunnerWith({
        claude,
        agent: claudeAgent,
        plan,
        opensResumed,
        headless: scripted,
        foreground: (_program, _args, cwd) =>
          gate.foreground(
            () =>
              new Promise<number>((close) => {
                mkdirSync(cwd, { recursive: true });
                const session = { cwd, close };
                sessions.push(session);
                opening(session);
              }),
          ),
        terminalEnv: {},
        platform: 'linux',
        files: {
          writeSettings: () => {},
          writeSystemPrompt: () => {},
          writePrompt: () => {},
          readOutDoc: readOutDocFile,
          clearOutDoc: clearOutDocFile,
          restoreOutDoc: restoreOutDocFile,
        },
        commits: async () => ({ kind: 'counted', count: 1 }),
        scan: async () => ({ kind: 'scanned', findings: [] }),
        touches: async () => ({ kind: 'read', present: new Set() }),
        now: time.clock,
        say: print,
      }),
    );
  };

  /** A brew under way, and whether it returned. */
  const brew = (shell: ServeShell, asked: BrewRequest = request) => {
    const run = { returned: false, exit: undefined as number | undefined, thrown: undefined };
    void runBrew(f.setup, shell, asked).then(
      (exit) => Object.assign(run, { returned: true, exit }),
      (thrown: unknown) => Object.assign(run, { returned: true, thrown }),
    );
    return run;
  };
  type Run = ReturnType<typeof brew>;

  /**
   * Waits until `done`, moving the clock a second at a time for at most `seconds`; with none it
   * stays where it is. Brew can wait for the disk where `settle` sees no file request, so real
   * time passes before each second and after the last one, its bound only ending a hang.
   */
  const passUntil = async (done: () => boolean, seconds = 120): Promise<void> => {
    await settle();
    const hung = performance.now() + 30_000;
    let second = 0;
    while (!done() && performance.now() < hung) {
      await new Promise((later) => setTimeout(later, 25));
      await settle();
      if (second < seconds && !done()) {
        await time.advance(1000);
        second++;
      }
    }
    assert.ok(done(), f.lines.join('\n'));
  };

  const returns = async (run: Run): Promise<void> => {
    await passUntil(() => run.returned);
    assert.equal(run.thrown, undefined);
  };

  /** The stop signal of a closed terminal. */
  const stop = (): void => signals.get('SIGHUP')?.();

  const attemptOf = (stepId: string, attempt = 1) =>
    f.log().state().batches.get('12-1')?.steps.get(stepId)?.attempts.get(attempt);
  const outcomeOf = (stepId: string, attempt = 1) => {
    const found = attemptOf(stepId, attempt);
    return found?.phase === 'finished' ? found.outcome : undefined;
  };

  /**
   * Brews order 12 to its plan's review with the recipe `name`, then opens a lauter session on it;
   * the brew and its session.
   */
  const openLauter = async (
    name: 'mash' | 'review',
    print?: (line: string) => void,
  ): Promise<{ run: Run; session: Session }> => {
    ordered(name);
    const planned = name === 'mash' ? mashPlanned : { plan: [behave.succeed('Planned')] };
    const first = brew(shellOf(planned, print));
    await returns(first);
    assert.equal(first.exit, 3, f.lines.join('\n'));
    const run = brew(shellOf({}, print), { ...request, lauter: '12-1' });
    await passUntil(() => sessions.length === 1 || run.returned);
    const [session] = sessions;
    assert.ok(session !== undefined, f.lines.join('\n'));
    return { run, session };
  };

  /** Writes `text` as the session's out doc, when given, and exits claude with `code`. */
  const leave = (session: Session, file: string, text?: string, code = 0): void => {
    if (text !== undefined) writeFileSync(join(session.cwd, file), text);
    session.close(code);
  };

  /** What the succeeded attempt of `stepId` answered; fails when it did not succeed. */
  const answerOf = (stepId: string, attempt = 1) => {
    const outcome = outcomeOf(stepId, attempt);
    assert.equal(outcome?.kind, 'succeeded', f.lines.join('\n'));
    return Answer.parse(outcome.kind === 'succeeded' ? outcome.output : undefined);
  };

  it('records the lauter attempt succeeded with its out doc when claude exits after the stop, whatever its exit code', async () => {
    const { run, session } = await openLauter('mash');
    stop();
    await settle();
    leave(session, 'plan.md', correctedPlan, 129);
    await returns(run);
    assert.equal(answerOf('lauter').summary, 'Corrected');
    assert.equal(f.lock.held, false);
  });

  it('records a lauter session that a plain brew opened and a stop then found open', async () => {
    ordered('mash');
    await returns(brew(shellOf(mashPlanned)));
    // Asked for where no session opens, so the batch waits for one.
    await returns(brew(shellOf({}), { ...request, lauter: '12-1', noSessions: 'claude-code' }));
    const run = brew(shellOf({}));
    await passUntil(() => sessions.length === 1 || run.returned);
    const [session] = sessions;
    assert.ok(session !== undefined, f.lines.join('\n'));
    stop();
    await settle();
    leave(session, 'plan.md', correctedPlan, 129);
    await returns(run);
    // The attempt that waited for a session was the first.
    assert.equal(answerOf('lauter', 2).summary, 'Corrected');
  });

  it('records a lauter session that ends 10 s after the stop, and leaves the batch Stuck as plan_review on its corrected plan', async () => {
    const { run, session } = await openLauter('mash');
    stop();
    await time.advance(10_000);
    assert.equal(run.returned, false, f.lines.join('\n'));
    leave(session, 'plan.md', correctedPlan);
    await returns(run);
    assert.deepStrictEqual(
      answerOf('lauter').subOrders?.map(({ id }) => id),
      ['schema', 'writer'],
    );
    const lane = f.log().state().batches.get('12-1')?.lane;
    assert.deepStrictEqual(lane?.kind === 'stuck' ? lane.reason : lane?.kind, {
      kind: 'plan_review',
      stepId: 'lauter',
      attempt: 1,
    });
  });

  it('records a stopped lauter that closes with no out doc as one that was not stopped', async () => {
    const { run, session } = await openLauter('mash');
    stop();
    await settle();
    leave(session, 'plan.md');
    await returns(run);
    assert.deepStrictEqual(outcomeOf('lauter'), {
      kind: 'failed',
      retryable: true,
      reason: 'the out doc plan.md is missing',
    });
  });

  it("keeps claude's exit code as the reason of a stopped lauter that left no out doc", async () => {
    const { run, session } = await openLauter('mash');
    stop();
    await settle();
    leave(session, 'plan.md', undefined, 129);
    await returns(run);
    assert.deepStrictEqual(outcomeOf('lauter'), {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process exited with code 129',
    });
  });

  it('starts no later step after the stop, though the recorded end of the lauter makes one due', async () => {
    const { run, session } = await openLauter('review');
    stop();
    await settle();
    leave(session, 'brew.md', notes);
    await returns(run);
    assert.equal(outcomeOf('lauter')?.kind, 'succeeded', f.lines.join('\n'));
    assert.equal(attemptOf('notes')?.phase, 'scheduled', f.lines.join('\n'));
    assert.deepStrictEqual(headless, ['plan#1']);
  });

  it('holds brew for a lauter session that never ends until two minutes after the stop, then closes and lets its lock go', async () => {
    let waiting = false;
    const { wait } = time;
    time.wait = (ms, signal) => {
      waiting ||= ms === LAUTER_DEADLINE;
      return wait(ms, signal);
    };
    const { run } = await openLauter('mash');
    stop();
    // The clock jumps only once the deadline's wait has begun.
    await passUntil(() => waiting, 0);
    await time.jump(LAUTER_DEADLINE - 1000);
    assert.equal(run.returned, false, f.lines.join('\n'));
    assert.equal(f.lock.held, true);
    // Past the deadline, and past one tick of a wait that looks at the clock each tick.
    await time.jump(1000 + INTERVAL_MS);
    await passUntil(() => run.returned, 2);
    assert.equal(run.thrown, undefined);
    assert.equal(f.lock.held, false);
    assert.equal(attemptOf('lauter')?.phase, 'started');
  });

  it('closes at once on a stop with a headless attempt running: regression test', async () => {
    ordered('stout');
    const hang = behave.hang({ lastProgressAt: new Date(t0), turnsWithoutProgress: 0 });
    const run = brew(shellOf({ brew: [hang] }));
    await passUntil(() => headless.length === 1);
    stop();
    await passUntil(() => run.returned, 0);
    assert.equal(f.lock.held, false);
    assert.equal(attemptOf('brew')?.phase, 'started');
  });

  it("closes at once on a stop with a pilot's panel open, and records no answer of it: regression test", async () => {
    ordered('panel');
    const run = brew(shellOf({}));
    await passUntil(() => sessions.length === 1);
    const [session] = sessions as [Session];
    stop();
    await passUntil(() => run.returned, 0);
    assert.equal(f.lock.held, false);
    leave(session, 'brew.md', notes);
    await settle();
    assert.equal(attemptOf('panel')?.phase, 'started');
  });

  it('closes at once on a stop with no brewer attempt and no session open: regression test', async () => {
    ordered('stout');
    const shell = shellOf({ brew: [behave.succeed('Brewed')] });
    // GitHub takes no new comment, so brew ticks on after the brewer's end with nothing running.
    const { gh } = shell;
    const refusing: ServeShell['gh'] = async (file, args, options) =>
      flagValue(args, '--method') === 'POST' && args.some((arg) => arg.endsWith('/comments'))
        ? { exitCode: 1, stdout: '', stderr: 'gh: Server Error (HTTP 500)', output: '' }
        : gh(file, args, options);
    const run = brew({ ...shell, gh: refusing });
    await passUntil(() => outcomeOf('brew')?.kind === 'succeeded');
    await time.advance(5000);
    assert.equal(run.returned, false, f.lines.join('\n'));
    assert.deepStrictEqual([headless, sessions], [['brew#1'], []]);
    stop();
    await passUntil(() => run.returned, 0);
    assert.equal(f.lock.held, false);
  });

  /** Writes the out doc and closes the session `reopened` of `run`, which then returns. */
  const written = async (reopened: Session, run: Run): Promise<void> => {
    leave(reopened, 'brew.md', notes);
    await returns(run);
  };

  /**
   * Opens the panel session under `owner` and loses it: it wrote `left`, when given, before brew
   * was stopped. Then brews again, at most twice, until the step's session is open again, which
   * `end` ends.
   */
  const reopenAfterLoss = async (owner: string, left: string | undefined, end = written) => {
    ordered('panel');
    const first = brew(shellOf({}));
    await passUntil(() => sessions.length === 1);
    const [lost] = sessions as [Session];
    if (left !== undefined) writeFileSync(join(lost.cwd, 'brew.md'), left);
    stop();
    await returns(first);
    const stoppedAt = f.lines.length;
    // Past the lease of the lost attempt, within the deadline of its step.
    await time.advance(6 * MINUTE);
    /** The files under the lost worktree that hold what it left, as the next session opens. */
    let holding: string[] = [];
    /** What the later brews said up to then. */
    let said: string[] = [];
    opening = () => {
      said = f.lines.slice(stoppedAt);
      holding = readdirSync(lost.cwd, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((file) => readFileSync(file, 'utf8') === left);
    };
    for (let again = 0; again < 2 && sessions.length === 1; again++) {
      const run = brew(shellOf({}), { ...request, owner });
      await passUntil(() => run.returned || sessions.length === 2);
      if (!run.returned) {
        const [, reopened] = sessions as [Session, Session];
        await end(reopened, run);
      }
    }
    assert.equal(sessions.length, 2, f.lines.join('\n'));
    assert.equal(outcomeOf('panel')?.kind, 'failed', 'the first attempt was lost');
    const [, reopened] = sessions as [Session, Session];
    return { lost, reopened, holding, said };
  };

  // The same owner resumes the session in its worktree; another one starts it in a new worktree.
  for (const [owner, where] of [
    ['ann', 'the same worktree'],
    ['bob', 'a new worktree'],
  ] as const) {
    it(`names the out doc a lost attempt left when brew opens its step again in ${where}`, async () => {
      const left = outDoc({ status: 'done', summary: 'Half a plan' });
      const { lost, reopened, holding, said } = await reopenAfterLoss(owner, left);
      assert.equal(reopened.cwd === lost.cwd, owner === 'ann');
      assert.ok(
        holding.some((file) => said.some((line) => line.includes(file))),
        `${holding.join(' ')}\n${f.lines.join('\n')}`,
      );
    });
  }

  it("names no out doc when the lost attempt's worktree holds none: regression test", async () => {
    const { lost } = await reopenAfterLoss('bob', undefined);
    const file = join(lost.cwd, 'brew.md');
    assert.ok(!f.lines.some((line) => line.includes(file)), f.lines.join('\n'));
  });

  it('keeps the out doc a lost attempt left out of a session that continues it and ends without writing', async () => {
    const left = outDoc({ status: 'done', summary: 'Half a plan' });
    // The same owner continues the lost session in its worktree.
    const { holding } = await reopenAfterLoss('ann', left, async (reopened, run) => {
      leave(reopened, 'brew.md');
      await passUntil(() => outcomeOf('panel', 2) !== undefined);
      stop();
      await returns(run);
    });
    assert.deepStrictEqual(outcomeOf('panel', 2), {
      kind: 'failed',
      retryable: true,
      reason: 'the out doc brew.md is missing',
    });
    // Set aside, not thrown away: the person may still want it.
    assert.ok(holding.length > 0 && holding.every((file) => readFileSync(file, 'utf8') === left));
  });

  it('holds brew until the end of the lauter session is recorded, though reading its tip takes a while', async () => {
    ordered('mash');
    await returns(brew(shellOf(mashPlanned)));
    const shell = shellOf({});
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = false;
    const run = brew(
      {
        ...shell,
        worktrees: async (repository) => {
          const manager = await shell.worktrees(repository);
          return {
            ...manager,
            tip: async (ref) => {
              if (ref.stepId === 'lauter') {
                reading = true;
                await held;
              }
              return manager.tip(ref);
            },
          };
        },
      },
      { ...request, lauter: '12-1' },
    );
    await passUntil(() => sessions.length === 1 || run.returned);
    const [session] = sessions;
    assert.ok(session !== undefined, f.lines.join('\n'));
    stop();
    await settle();
    leave(session, 'plan.md', correctedPlan, 129);
    // The clock stays where it is, so the two minutes never pass.
    await passUntil(() => reading, 0);
    await settle();
    assert.equal(run.returned, false, f.lines.join('\n'));
    release();
    await returns(run);
    assert.equal(answerOf('lauter').summary, 'Corrected');
  });

  const eio = () => Object.assign(new Error('write EIO'), { code: 'EIO' });
  /** A terminal's output as Node's stream: once closed, each write fails later, as an 'error'. */
  const fakeTerminal = () => {
    const written: string[] = [];
    let closed = false;
    const stream = Object.assign(new EventEmitter(), {
      isTTY: true,
      columns: 200,
      cursorTo: () => true,
      moveCursor: () => true,
      clearLine: () => true,
      clearScreenDown: () => true,
      write: (text: string) => {
        written.push(text);
        if (closed) process.nextTick(() => stream.emit('error', eio()));
        return true;
      },
    });
    const close = (): void => {
      closed = true;
      stream.emit('error', eio());
    };
    return { stream, written, close };
  };

  it('writes its lines to a terminal that takes no live line, and survives its EIO', async () => {
    const { stream, written, close } = fakeTerminal();
    const { terminal, print } = brewWriter(stream, { TERM: 'dumb' });
    assert.equal(terminal, undefined);
    close();
    print('after the close');
    await settle();
    assert.ok(written.includes('after the close\n'), written.join(''));
  });

  it("records the session's end though the terminal's output emits EIO after the stop", async () => {
    const { stream, written, close } = fakeTerminal();
    const { terminal, print } = brewWriter(stream, { TERM: 'xterm-256color' });
    assert.notEqual(terminal, undefined);
    const printed = (line: string) => {
      f.lines.push(line);
      print(line);
    };
    const { run, session } = await openLauter('mash', printed);
    assert.ok(
      written.some((text) => text.includes('opening session')),
      written.join(''),
    );
    stop();
    close();
    await settle();
    leave(session, 'plan.md', correctedPlan, 129);
    await returns(run);
    print('after the stop');
    await settle();
    assert.equal(outcomeOf('lauter')?.kind, 'succeeded', f.lines.join('\n'));
  });

  /** `shell`, whose state branch runs `before` ahead of each flush, which every tick makes. */
  const flushing = (shell: ServeShell, before: () => Promise<void> | undefined): ServeShell => ({
    ...shell,
    stateBranch: (store, say) => {
      const branch = shell.stateBranch(store, say);
      return {
        ...branch,
        flush: async () => {
          await before();
          return branch.flush();
        },
      };
    },
  });

  it('records a lauter session whose claude exits while a tick is still under way at the stop', async () => {
    ordered('mash');
    await returns(brew(shellOf(mashPlanned)));
    let held: Promise<void> | undefined;
    let blocked = false;
    const shell = flushing(shellOf({}), () => {
      blocked ||= held !== undefined;
      return held;
    });
    const run = brew(shell, { ...request, lauter: '12-1' });
    await passUntil(() => sessions.length === 1 || run.returned);
    const [session] = sessions;
    assert.ok(session !== undefined, f.lines.join('\n'));
    let release = () => {};
    held = new Promise((resolve) => {
      release = resolve;
    });
    await passUntil(() => blocked);
    stop();
    leave(session, 'plan.md', correctedPlan, 129);
    await settle();
    release();
    await returns(run);
    assert.equal(answerOf('lauter').summary, 'Corrected');
  });

  it('opens no session and records no end for a lauter stopped while its plan is made', async () => {
    ordered('mash');
    await returns(brew(shellOf(mashPlanned)));
    const shell = shellOf({});
    const runner: ServeShell['runner'] = (claude, plan) =>
      shell.runner(claude, async (attempt) => {
        const made = await plan(attempt);
        stop();
        return made;
      });
    await returns(brew({ ...shell, runner }, { ...request, lauter: '12-1' }));
    assert.deepStrictEqual(sessions, []);
    assert.equal(attemptOf('lauter')?.phase, 'started', f.lines.join('\n'));
    assert.equal(f.lock.held, false);
  });

  it("opens no session for a lauter whose start was under way at the stop, though its plan is made only during brew's wait", async () => {
    ordered('mash');
    await returns(brew(shellOf(mashPlanned)));
    const shell = shellOf({});
    let release = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    await returns(
      brew(
        {
          ...shell,
          // The stop comes while the lauter's worktree is made, before there is a run to stop.
          worktrees: async (repository) => {
            const manager = await shell.worktrees(repository);
            return {
              ...manager,
              create: (ref, base) => {
                if (ref.stepId === 'lauter') stop();
                return manager.create(ref, base);
              },
              fromCommit: (ref, sha) => {
                if (ref.stepId === 'lauter') stop();
                return manager.fromCommit(ref, sha);
              },
            };
          },
          runner: (claude, plan) =>
            shell.runner(claude, async (attempt) => {
              await waiting;
              return plan(attempt);
            }),
          wait: (ms, signal) => {
            if (ms === LAUTER_DEADLINE) release();
            return time.wait(ms, signal);
          },
        },
        { ...request, lauter: '12-1' },
      ),
    );
    assert.deepStrictEqual(sessions, []);
    assert.equal(attemptOf('lauter')?.phase, 'started', f.lines.join('\n'));
    assert.equal(f.lock.held, false);
  });

  it('starts nothing more in the tick that was under way when the stop came', async () => {
    ordered('stout');
    const shell = flushing(shellOf({ brew: [behave.succeed('Brewed')] }), () => {
      stop();
      return undefined;
    });
    await returns(brew(shell));
    assert.equal(attemptOf('brew')?.phase, 'scheduled', f.lines.join('\n'));
    assert.deepStrictEqual(headless, []);
  });

  it('closes as soon as the lauter session ends, without waiting out the two minutes', async () => {
    const { run, session } = await openLauter('mash');
    stop();
    await settle();
    assert.equal(run.returned, false, f.lines.join('\n'));
    leave(session, 'plan.md', correctedPlan, 129);
    // The clock stays where it is, so only the session's end can let brew go.
    await passUntil(() => run.returned, 0);
    assert.equal(f.lock.held, false);
  });

  it('leaves no wait for the deadline pending after the lauter session ended first', async () => {
    const waits: { ms: number; ended: boolean }[] = [];
    const { wait } = time;
    time.wait = (ms, signal) => {
      const asked = { ms, ended: false };
      waits.push(asked);
      return wait(ms, signal).then(() => {
        asked.ended = true;
      });
    };
    const { run, session } = await openLauter('mash');
    stop();
    await settle();
    leave(session, 'plan.md', correctedPlan, 129);
    await returns(run);
    assert.deepStrictEqual(
      waits.filter(({ ms }) => ms === LAUTER_DEADLINE),
      [{ ms: LAUTER_DEADLINE, ended: true }],
    );
  });
});
