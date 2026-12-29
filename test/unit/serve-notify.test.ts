// `foedrum serve` with a notify command: what it runs it for, once, and what never reaches it. A
// fake runner records each run, and a clock only serve's waits move stands for the time; no process
// starts.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe, type ServeShell } from '../../src/cli/serve.ts';
import type { AttemptEnd, AttemptStart } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { ran, recordingRunner } from '../helpers/notify.ts';
import { root } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const COMMAND = 'curl -s -d @- https://push.example/topic';
const ISSUE_URL = /https:\/\/github\.com\/acme\/brewery\/issues\/12\b/i;

const question = {
  q: 'QUESTION-MARK $(touch pwned) which flag?',
  options: ['a', 'b'],
  recommended: 'a',
  whyBlocking: 'WHY-MARK',
};
const asks: AttemptEnd = { ending: { kind: 'needs_input', questions: [question] } };
const blocked: AttemptEnd = {
  ending: { kind: 'blocked', blockerKind: 'environment', summary: 'SUMMARY-MARK `id`' },
};
const succeeded: AttemptEnd = {
  ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed', assumptions: [] } },
};

describe('runServe with a notify command (#1062)', () => {
  const f = serveFixture();
  let now = t0.getTime();
  const sinceStart = (): number => now - t0.getTime();

  beforeEach(() => {
    now = t0.getTime();
    // A pull request is one to merge by its checks alone only with the setting off.
    f.setup = { ...f.setup, notify: { command: COMMAND }, barkeeperDecidesReady: false };
    // The one issue of the batch, so the intake orders no other.
    f.api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [
          {
            number: 12,
            labels: [],
            author: 'ann',
            title: 'TITLE-MARK $(touch pwned)',
            body: 'BODY-MARK; rm -rf /',
          },
        ],
      },
    });
  });

  /** The recording runner, with when each run started in `at`, in milliseconds after `t0`. */
  const recording = (answer: () => Promise<ExecResult> = async () => ran()) => {
    const at: number[] = [];
    const recorded = recordingRunner(() => {
      at.push(sinceStart());
      return answer();
    });
    return { ...recorded, at };
  };

  /**
   * Serve's shell until `until` after `t0`, each wait ten seconds of the clock. Attempt `n` of the
   * run ends as `plays[n]` says, and the last of them for every later one. `each` runs at each wait.
   */
  const shell = (
    notify: ExecProcess,
    plays: readonly AttemptEnd[],
    until: number,
    each: () => void = () => {},
  ): ServeShell => {
    let attempts = 0;
    let waits = 0;
    return f.shell({
      notify,
      clock: () => new Date(now),
      wait: async () => {
        now += 10 * SECOND;
        // A pull request is ready to merge only on a head the batch pushed.
        f.headPushed();
        each();
        if (sinceStart() >= until || ++waits > 500) f.controller.abort();
      },
      runner: (_claude, plan) =>
        f.planningRunner(plan, async (_start: AttemptStart) => {
          const end = plays[Math.min(attempts, plays.length - 1)] ?? succeeded;
          attempts++;
          return end;
        }),
    });
  };
  const serve = async (on: ServeShell): Promise<void> => {
    assert.equal(await runServe(f.setup, on), 0, f.lines.join('\n'));
  };
  const laneOf = () =>
    createCommandLog({ store: f.store, recipes: f.setup.recipes }).state().batches.get('12-1')?.lane
      .kind;
  const stops = () => f.types().filter((type) => type === 'batch.stuck').length;
  /** Jumps the clock to `to` after `t0`, once, at the first wait past `from`. */
  const jump = (from: number, to: number) => {
    let jumped = false;
    return (): void => {
      if (jumped || sinceStart() < from) return;
      jumped = true;
      now = t0.getTime() + to;
    };
  };

  /** Answers the question the batch is Stuck on, as its issue's author does in a terminal. */
  const answer = (): void => {
    const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const decision = log.issue(
      {
        kind: 'answer',
        batchId: '12-1',
        by: 'ann',
        via: 'terminal',
        answers: [{ q: question.q, answer: 'a' }],
      },
      new Date(now),
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Ends the serve that ran: the next one has its own stop signal and its own driver lock. */
  const restart = (): void => {
    f.controller = new AbortController();
    f.lock = fakeLock('cellar');
  };
  /** Quiet hours from an hour before `t0` to an hour after, as serve reads them in this zone. */
  const quiet = (): void => {
    const local = (instant: number): string => {
      const date = new Date(instant);
      const two = (n: number): string => String(n).padStart(2, '0');
      return `${two(date.getHours())}:${two(date.getMinutes())}`;
    };
    const quietHours = { from: local(t0.getTime() - HOUR), to: local(t0.getTime() + HOUR) };
    f.setup = { ...f.setup, notify: { command: COMMAND, quietHours } };
  };

  it('a stop that waits on the engineer runs the command once', async () => {
    const { runs, exec } = recording();
    await serve(shell(exec, [blocked], 5 * MINUTE));
    assert.equal(laneOf(), 'stuck', f.lines.join('\n'));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    const [{ file, args, options } = assert.fail('the command did not run')] = runs;
    assert.equal(file, COMMAND);
    assert.deepStrictEqual(args, []);
    assert.equal(options.shell, true);
    assert.equal(options.cwd, root);
    assert.equal(options.timeoutMs, 30 * SECOND);
    assert.match(options.stdin ?? '', /^brewery#12 waits for you: \S/i);
    assert.match(options.stdin ?? '', ISSUE_URL);
    assert.doesNotMatch(options.stdin ?? '', /SUMMARY-MARK/);
  });

  it('text of an issue reaches neither the command line nor the message', async () => {
    const { runs, exec } = recording();
    await serve(shell(exec, [asks], 5 * MINUTE));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    const [{ file, args, options } = assert.fail('the command did not run')] = runs;
    assert.equal(file, COMMAND);
    assert.deepStrictEqual(args, []);
    assert.match(options.stdin ?? '', /brewery#12 waits for you: [^\n]*question/i);
    assert.doesNotMatch(options.stdin ?? '', /TITLE-MARK|BODY-MARK|QUESTION-MARK|WHY-MARK|pwned/);
  });

  it('tells of a pull request that is ready to merge, with its address', async () => {
    const { runs, exec } = recording();
    await serve(shell(exec, [succeeded], 5 * MINUTE));
    assert.equal(laneOf(), 'on_tap', f.lines.join('\n'));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    const message = runs[0]?.options.stdin ?? '';
    assert.match(message, /brewery#12 waits for you: [^\n]*merge/i);
    assert.match(message, /https:\/\/github\.com\/acme\/web\/pull\/[1-9][0-9]*/i);
    assert.doesNotMatch(message, /TITLE-MARK|BODY-MARK/);
  });

  it('tells a stop again at its reminder after two days', async () => {
    const { runs, exec } = recording();
    const threeDays = 3 * DAY;
    await serve(shell(exec, [blocked], threeDays + 5 * MINUTE, jump(5 * MINUTE, threeDays)));
    assert.equal(stops(), 2, f.lines.join('\n'));
    assert.equal(runs.length, 2, f.lines.join('\n'));
    assert.match(runs[1]?.options.stdin ?? '', /brewery#12 waits for you/i);
  });

  it('tells a second question of the same batch', async () => {
    const { runs, exec } = recording();
    let answered = false;
    const each = (): void => {
      if (answered || runs.length !== 1 || laneOf() !== 'stuck') return;
      answered = true;
      answer();
    };
    await serve(shell(exec, [asks], 10 * MINUTE, each));
    assert.equal(runs.length, 2, f.lines.join('\n'));
    assert.equal(stops(), 2, f.lines.join('\n'));
    assert.match(runs[1]?.options.stdin ?? '', /brewery#12 waits for you: [^\n]*question/i);
  });

  it('does not tell a stop again when serve is started again', async () => {
    const { runs, exec } = recording();
    await serve(shell(exec, [blocked], 5 * MINUTE));
    restart();
    await serve(shell(exec, [blocked], 10 * MINUTE));
    assert.equal(laneOf(), 'stuck', f.lines.join('\n'));
    assert.equal(runs.length, 1, f.lines.join('\n'));
  });

  it('does not tell a ready pull request again when serve is started again', async () => {
    const { runs, exec } = recording();
    await serve(shell(exec, [succeeded], 5 * MINUTE));
    restart();
    await serve(shell(exec, [succeeded], 10 * MINUTE));
    assert.equal(laneOf(), 'on_tap', f.lines.join('\n'));
    assert.equal(runs.length, 1, f.lines.join('\n'));
  });

  it('sends after a restart what was still held when serve stopped', async () => {
    quiet();
    const { runs, exec } = recording();
    await serve(shell(exec, [blocked], 5 * MINUTE));
    assert.equal(laneOf(), 'stuck', f.lines.join('\n'));
    assert.equal(runs.length, 0, f.lines.join('\n'));
    restart();
    await serve(shell(exec, [blocked], 2 * HOUR + 5 * MINUTE, jump(10 * MINUTE, 2 * HOUR)));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    assert.match(runs[0]?.options.stdin ?? '', /brewery#12 waits for you/i);
  });

  it('tells of a stop recorded while no serve ran', async () => {
    const stop = eventBuilders['batch.stuck']({
      batchId: '12-1',
      reason: { kind: 'blocked', stepId: 'brew', blockerKind: 'environment', summary: 'No disk' },
      at: t0.toISOString(),
      remindAt: new Date(t0.getTime() + 2 * DAY).toISOString(),
    });
    f.store.withTransaction((tx) => tx.append(stop));
    const { runs, exec } = recording();
    await serve(shell(exec, [blocked], 5 * MINUTE));
    assert.equal(stops(), 1, f.lines.join('\n'));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    assert.match(runs[0]?.options.stdin ?? '', /brewery#12 waits for you/i);
  });

  it('holds a message back in the quiet hours of its setup, and sends it after them', async () => {
    quiet();
    const { runs, at, exec } = recording();
    await serve(shell(exec, [blocked], 2 * HOUR + 5 * MINUTE, jump(5 * MINUTE, 2 * HOUR)));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    assert.ok((at[0] ?? 0) >= HOUR, `sent after ${at[0]} ms`);
  });

  it('does not tell of a question answered while quiet hours held its message', async () => {
    quiet();
    const { runs, exec } = recording();
    let answered = false;
    const past = jump(10 * MINUTE, 2 * HOUR);
    const each = (): void => {
      // By now many ticks have passed since the stop, so its message is held.
      if (!answered && sinceStart() >= 5 * MINUTE && laneOf() === 'stuck') {
        answered = true;
        answer();
      }
      past();
    };
    await serve(shell(exec, [asks, succeeded], 2 * HOUR + 5 * MINUTE, each));
    assert.equal(answered, true, f.lines.join('\n'));
    assert.equal(runs.length, 1, f.lines.join('\n'));
    const message = runs[0]?.options.stdin ?? '';
    assert.match(message, /brewery#12 waits for you: [^\n]*merge/i);
    assert.doesNotMatch(message, /question/i);
  });

  it('a command that hangs is stopped and the batch goes on', async () => {
    let release = (_end: ExecResult): void => {};
    let hanging = false;
    const { runs, exec } = recording(() => {
      if (hanging) return Promise.resolve(ran());
      hanging = true;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    let answered = false;
    let released = false;
    const each = (): void => {
      if (!answered && runs.length === 1 && laneOf() === 'stuck') {
        answered = true;
        answer();
      }
      // The first run still hangs here: the batch went on without it.
      if (!released && laneOf() === 'on_tap') {
        released = true;
        release(ran(null, { killed: 'timed-out' }));
      }
    };
    await serve(shell(exec, [asks, succeeded], 10 * MINUTE, each));
    assert.equal(released, true, f.lines.join('\n'));
    const { timeoutMs = Number.POSITIVE_INFINITY } = runs[0]?.options ?? {};
    assert.ok(timeoutMs > 0 && timeoutMs <= MINUTE, `timeoutMs ${timeoutMs}`);
    assert.ok(
      f.lines.some((line) => /notify/i.test(line) && /timed out/i.test(line)),
      f.lines.join('\n'),
    );
  });

  it('runs no command without the setting: regression test', async () => {
    const { notify: _, ...without } = f.setup;
    f.setup = without;
    const { runs, exec } = recording();
    await serve(shell(exec, [blocked], 5 * MINUTE));
    assert.equal(laneOf(), 'stuck', f.lines.join('\n'));
    assert.deepStrictEqual(runs, []);
  });
});
