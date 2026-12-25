// The screen of scripts/tasting-compare/harness.ts: the live line a run the harness
// brews shows as `foedrum brew` does, given by the same live terminal and the same rule, and the
// lines of the harness that go over it. A fake stream records the calls: no terminal is touched.
// The harness's runs brew whole through runBrew on the fakes: fake worktrees, a fake check exec, a
// git that answers every command, and the Nip fixture's scripted brewers.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock, type TestContext } from 'node:test';
import {
  compare,
  type HarnessScreen,
  type HarnessTools,
  harnessScreen,
  liveShellOf,
  type Mode,
} from '../../scripts/tasting-compare/harness.ts';
import type { TerminalStream } from '../../src/cli/live-terminal.ts';
import type { ServeShell } from '../../src/cli/serve.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { hangGuardMs } from '../helpers/load.ts';
import { brewer, porter } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

/** A stream that records each call, in order. */
const fakeStream = (more: Partial<TerminalStream> = {}) => {
  const calls: string[] = [];
  const stream: TerminalStream = {
    isTTY: true,
    columns: 100,
    rows: 30,
    on: () => {},
    off: () => {},
    cursorTo: (x) => {
      calls.push(`cursorTo(${x})`);
      return true;
    },
    moveCursor: (dx, dy) => {
      calls.push(`moveCursor(${dx}, ${dy})`);
      return true;
    },
    clearLine: (direction) => {
      calls.push(`clearLine(${direction})`);
      return true;
    },
    clearScreenDown: () => {
      calls.push('clearScreenDown()');
      return true;
    },
    write: (text) => {
      calls.push(`write(${JSON.stringify(text)})`);
      return true;
    },
    ...more,
  };
  return { stream, calls };
};

const START = 'tasting-compare: diff-1';
const END = 'tasting-compare: diff-1 ended merged in 42 s';

describe('harnessScreen: the live line of a run on a terminal (ADR 0174)', () => {
  const onTerminal = () => {
    const fake = fakeStream();
    const screen = harnessScreen(fake.stream, { TERM: 'xterm-256color' });
    assert.ok(screen.terminal, 'a live terminal is given');
    return { ...fake, screen, terminal: screen.terminal };
  };

  it('gives the live terminal of the stream, whose live line is drawn there', () => {
    const { terminal, calls } = onTerminal();
    terminal.rewrite('| brew started 3s ago / implement #1');
    assert.deepEqual(calls, [
      'cursorTo(0)',
      'write("| brew started 3s ago / implement #1")',
      'clearLine(1)',
    ]);
  });

  it('reads the width of the stream for the live line', () => {
    const fake = fakeStream({ columns: 77 });
    const screen = harnessScreen(fake.stream, {});
    assert.equal(screen.terminal?.columns(), 77);
  });

  it('prints a lasting line as a plain line while no live line is on screen', () => {
    const { screen, calls } = onTerminal();
    screen.say(START);
    assert.deepEqual(calls, [`write(${JSON.stringify(`${START}\n`)})`]);
  });

  it('prints a lasting line over the live line: clears it, writes the line, draws the live line again', () => {
    const { screen, terminal, calls } = onTerminal();
    terminal.rewrite('| ordered 5s ago / gauge #1');
    calls.length = 0;
    screen.say(END);
    assert.deepEqual(calls, [
      'cursorTo(0)',
      'clearLine(0)',
      `write(${JSON.stringify(`${END}\n`)})`,
      'cursorTo(0)',
      'write("| ordered 5s ago / gauge #1")',
      'clearLine(1)',
    ]);
  });

  it('draws again the live line the run drew last, not an older one', () => {
    const { screen, terminal, calls } = onTerminal();
    terminal.rewrite('| ordered 5s ago / implement #1');
    terminal.rewrite('/ ordered 6s ago / gauge #1');
    calls.length = 0;
    screen.say(START);
    assert.equal(calls[calls.length - 2], 'write("/ ordered 6s ago / gauge #1")');
  });

  it('takes the live line off the screen with clear, and no lasting line draws it again', () => {
    const { screen, terminal, calls } = onTerminal();
    terminal.rewrite('| ordered 5s ago / gauge #1');
    calls.length = 0;
    screen.clear();
    assert.deepEqual(calls, ['cursorTo(0)', 'clearLine(0)']);
    calls.length = 0;
    screen.say(END);
    assert.deepEqual(calls, [`write(${JSON.stringify(`${END}\n`)})`]);
  });
});

describe('harnessScreen: where a run shows no live line, as before', () => {
  const plain = (stream: TerminalStream, env: Record<string, string | undefined>) => {
    const screen = harnessScreen(stream, env);
    assert.equal(screen.terminal, undefined);
    return screen;
  };

  const cases: [string, Partial<TerminalStream>, Record<string, string | undefined>][] = [
    ['standard output is not a TTY: a pipe or a log', { isTTY: false }, { TERM: 'xterm' }],
    ['standard output has no isTTY', { isTTY: undefined }, { TERM: 'xterm' }],
    ['TERM is dumb', {}, { TERM: 'dumb' }],
    ['CI is set', {}, { TERM: 'xterm', CI: 'true' }],
  ];
  for (const [name, more, env] of cases) {
    it(`gives no live terminal when ${name}`, () => {
      const { stream } = fakeStream(more);
      assert.equal(harnessScreen(stream, env).terminal, undefined);
    });

    it(`prints each line as a plain line, touching nothing else of the stream, when ${name}`, () => {
      const { stream, calls } = fakeStream(more);
      const screen = plain(stream, env);
      screen.say(START);
      screen.say(END);
      assert.deepEqual(calls, [
        `write(${JSON.stringify(`${START}\n`)})`,
        `write(${JSON.stringify(`${END}\n`)})`,
      ]);
    });

    it(`clears nothing when ${name}`, () => {
      const { stream, calls } = fakeStream(more);
      plain(stream, env).clear();
      assert.deepEqual(calls, []);
    });
  }
});

describe('liveShellOf: the shell a run brews with', () => {
  const api = fakeGitHubApi({ login: 'ann', issues: {} });
  const t0 = new Date('2026-11-17T10:00:00Z');
  const shell: ServeShell = {
    out: () => assert.fail('no line is printed here'),
    signal: new AbortController().signal,
    clock: () => t0,
    wait: async () => assert.fail('nothing waits here'),
    lock: () => assert.fail('no lock is taken here'),
    openStore: () => assert.fail('no store is opened here'),
    stateBranch: () => assert.fail('no state branch is used here'),
    worktrees: () => Promise.reject(new Error('no worktree is made here')),
    merge: () => assert.fail('no merge is made here'),
    push: () => assert.fail('no push is made here'),
    runner: () => assert.fail('no brewer runs here'),
    exec: () => Promise.reject(new Error('no check runs here')),
    setup: () => Promise.reject(new Error('no setup runs here')),
    gh: ghOver(api.fetch).exec,
    git: () => Promise.reject(new Error('no git runs here')),
    intervalMs: 1234,
  };

  it('sets the terminal of the screen on the shell and keeps the rest of it', () => {
    const { terminal } = fakeScreen(80);
    const live = liveShellOf(shell, { say: () => {}, terminal, clear: () => {} });
    assert.equal(live.terminal, terminal);
    assert.equal(live.out, shell.out);
    assert.equal(live.clock, shell.clock);
    assert.equal(live.gh, shell.gh);
    assert.equal(live.intervalMs, 1234);
  });

  it('leaves the shell without a terminal where the screen has none', () => {
    const live = liveShellOf(shell, { say: () => {}, terminal: undefined, clear: () => {} });
    assert.equal('terminal' in live, false);
    assert.equal(live.out, shell.out);
    assert.equal(live.intervalMs, 1234);
  });
});

/**
 * A comparison of one setup, brewed with serve-brewery's porter: the Cellarman's scripted commit,
 * the repository's test check, and the pull request. Nip's red proof and guard would need a git of
 * real commits, and no line of the harness depends on them.
 */
const porterMode = (orderFile: string, more: Partial<Mode<'porter'>> = {}): Mode<'porter'> => ({
  folders: ['porter'],
  setups: ['porter'],
  order: () => orderFile,
  recipeOf: () => 'porter',
  breweryFiles: () => ({ 'recipes/porter.jsonc': porter, 'brewers/cellarman.md': brewer }),
  target: async () => {},
  script: async () => ({
    brew: [
      {
        files: { 'greet.mjs': 'export const greet = () => "Hi";\n' },
        message: 'Greet',
        summary: 'Greets.',
      },
    ],
  }),
  scriptedStep: 'brew',
  next: (records, runs) =>
    records.length < runs ? { setup: 'porter', run: records.length + 1, retry: false } : undefined,
  recordOf: async (events) => ({
    ended: events.some(({ event }) => event.type === 'batch.on_tap') ? 'on_tap' : 'not on tap',
    attempts: [],
  }),
  table: (records) => `table of ${records.length} runs\n`,
  ...more,
});

/**
 * The fakes a run brews on: a git that answers every command, as the test check's look for a test
 * map and the scripted brewer's commit need, and serve's machine over fake worktrees, a test check
 * that passes, a fake push and an in-memory store. It records each git command with its folder,
 * and the options serve's machine was made with. The state branch takes `startTurns` turns of the
 * event loop to start, as many as a slow machine needs for it. The brew stops with the test's own signal, so one
 * that hangs ends at the test's timeout and leaves nothing running.
 */
const fakeTools = (
  { signal }: Pick<TestContext, 'signal'>,
  startTurns = 0,
): HarnessTools & {
  checks: string[];
  gits: [string, string][];
  machines: Parameters<HarnessTools['machine']>[1][];
} => {
  const checks: string[] = [];
  const gits: [string, string][] = [];
  const machines: Parameters<HarnessTools['machine']>[1][] = [];
  return {
    checks,
    gits,
    machines,
    git: async (cwd, args) => {
      gits.push([cwd, args.join(' ')]);
      return { code: 0, stdout: '', stderr: '' };
    },
    machine: (serve, options) => {
      machines.push(options);
      const { git, out } = options;
      const store = openSqliteEventStore(':memory:');
      return {
        out,
        signal,
        clock: () => new Date('2026-12-05T12:00:00.000Z'),
        // Between brew's ticks and the live line's beats: a turn of the event loop, so the beat
        // lets the brew run. How many there are says how slow the machine is, so nothing counts them.
        wait: async () => {
          await new Promise((resolve) => setImmediate(resolve));
        },
        lock: () => fakeLock('ann'),
        // runBrew closes its store when it ends, and the harness reads the run's events after.
        openStore: () => ({ ...store, close: () => {} }),
        stateBranch: () => ({
          start: async () => {
            for (let turn = 0; turn < startTurns; turn++) {
              await new Promise((resolve) => setImmediate(resolve));
            }
            return { decision: 'ready' };
          },
          flush: async () => ({ kind: 'unchanged' }),
        }),
        worktrees: async () => fakeWorktrees({ root: join(serve.workRoot, 'attempts') }),
        merge: () => fakeWorktreeMerge(),
        push: () => fakeBranchPush(),
        runner: () => fakeBrewerRunner(() => assert.fail('every brewer is scripted')),
        exec: async (file) => {
          checks.push(file);
          return { exitCode: 0, stdout: 'ok\n', stderr: '', output: 'ok\n' };
        },
        setup: () => Promise.reject(new Error('the target has no setup line')),
        gh: () => Promise.reject(new Error('the harness gives the fake code host')),
        git,
      };
    },
  };
};

// Each test inherits the timeout: a run that hangs fails by its test's name.
describe('compare: the lines of the runs the harness brews', { timeout: hangGuardMs }, () => {
  let dir: TempDir;
  let orderFile: string;
  let folder: string;
  /** What the harness wrote to standard output and standard error, in order. */
  let output: string[];
  /** The environment as the test found it: the harness sets git's variables in it. */
  const env = { ...process.env };
  beforeEach(() => {
    dir = makeTempDir('tasting-compare-harness');
    orderFile = join(dir.path, 'order.md');
    writeFileSync(orderFile, 'Greet a stranger\nGreet a stranger when no name is given.\n');
    folder = join(dir.path, 'porter');
    output = [];
    // Only the harness's own text: the test runner's reports are bytes, and go on their way.
    for (const [stream, prefix] of [
      [process.stdout, ''],
      [process.stderr, 'stderr: '],
    ] as const) {
      const through = stream.write.bind(stream) as (chunk: unknown) => boolean;
      mock.method(stream, 'write', (chunk: unknown) =>
        typeof chunk === 'string' ? output.push(`${prefix}${chunk}`) > 0 : through(chunk),
      );
    }
  });
  afterEach(async () => {
    mock.restoreAll();
    for (const name of Object.keys(process.env)) {
      if (!(name in env)) delete process.env[name];
    }
    Object.assign(process.env, env);
    await removeTree(dir.path);
  });

  const settings = { runs: 1, dryRun: true, claude: 'never started' };

  it('prints the start and end lines of a run, and the table, as plain lines where CI is set', async (t) => {
    // The default screen is standard output's, and the live line's rule fails there whatever it is.
    process.env.CI = 'true';
    const tools = fakeTools(t);
    await compare(porterMode(orderFile), { ...settings, folder, tools });

    assert.equal(
      output[0],
      `tasting-compare: 1 runs of porter in ${folder}, the brewers scripted\n`,
      output.join(''),
    );
    assert.equal(output[1], 'tasting-compare: porter-1\n');
    assert.match(output.at(-3) ?? '', /^tasting-compare: porter-1 ended on_tap in \d+ s\n$/);
    assert.deepEqual(output.slice(-2), ['\n', 'table of 1 runs\n']);
    assert.equal(
      output.filter((text) => text.includes('\u001b')).length,
      0,
      'no control sequence of a live line',
    );
    assert.equal(readFileSync(join(folder, 'table.md'), 'utf8'), 'table of 1 runs\n');
    assert.equal(tools.checks.length, 1, 'the run brewed through its test check');
  });

  it("brews a run in a scratch Brewery of its own, pushed to its remote, with serve's machine made for brew there", async (t) => {
    process.env.CI = 'true';
    const tools = fakeTools(t);
    await compare(porterMode(orderFile), { ...settings, folder, tools });

    const scratch = join(folder, 'porter-1');
    const brewery = join(scratch, 'brewery');
    assert.deepEqual(
      tools.gits.filter(([cwd, args]) => cwd === brewery || args.includes('brewery')),
      [
        [scratch, 'init -q --bare --initial-branch=main brewery.git'],
        [scratch, 'clone -q brewery.git brewery'],
        [brewery, 'add --all'],
        [brewery, 'commit -q -m Start the Brewery'],
        [brewery, 'push -q origin main'],
      ],
    );
    assert.deepEqual(
      tools.machines.map(({ root, command, listen }) => [root, command, typeof listen]),
      [[brewery, 'brew', 'function']],
    );
  });

  it('keeps a live line on the terminal while a run brews, with the start and end lines over it', async (t) => {
    const { stream, calls } = fakeStream();
    const screen: HarnessScreen = harnessScreen(stream, {});
    await compare(porterMode(orderFile), { ...settings, folder, screen, tools: fakeTools(t) });

    // A live line is drawn in place: the cursor to the first column, the line without a line
    // break, and the rest of the row cleared. A lasting line ends with its line break.
    const live = calls.flatMap((call, i) =>
      calls[i - 1] === 'cursorTo(0)' && calls[i + 1] === 'clearLine(1)' ? [call] : [],
    );
    assert.ok(live.length > 0, calls.join('\n'));
    assert.ok(
      live.every((call) => !call.endsWith('\\n")')),
      live.join('\n'),
    );
    const lasting = calls.filter((call) => call.startsWith('write(') && call.endsWith('\\n")'));
    assert.ok(lasting.includes('write("tasting-compare: porter-1\\n")'), lasting.join('\n'));
    assert.ok(
      lasting.some((call) =>
        /^write\("tasting-compare: porter-1 ended on_tap in \d+ s\\n"\)$/.test(call),
      ),
      lasting.join('\n'),
    );
    // The live line is off the screen after the last run's end line, before the table, which
    // standard output gets.
    assert.deepEqual(calls.slice(-3), ['cursorTo(0)', 'clearLine(0)', 'write("\\n")']);
    assert.equal(output.at(-1), 'table of 1 runs\n');
  });

  it('brews a run to its end on a terminal however many turns of the event loop its start takes', async (t) => {
    const { stream, calls } = fakeStream();
    const screen = harnessScreen(stream, {});
    const tools = fakeTools(t, 12_000);
    await compare(porterMode(orderFile), { ...settings, folder, screen, tools });

    assert.equal(tools.checks.length, 1);
    assert.ok(
      calls.some((call) => call.includes('porter-1 ended on_tap in ')),
      calls.slice(-10).join('\n'),
    );
  });

  it('a run that could not run rejects with its reason and does not end the process', async (t) => {
    const broken = porterMode(orderFile, {
      target: async () => {
        throw new Error('no target');
      },
    });
    const exits: unknown[] = [];
    mock.method(process, 'exit', (code: number) => {
      exits.push(code);
      throw new Error(`exit ${code}`);
    });

    await assert.rejects(compare(broken, { ...settings, folder, tools: fakeTools(t) }), {
      message: 'tasting-compare: porter-1 could not run: no target',
      cause: new Error('no target'),
    });
    assert.deepEqual(exits, []);
  });

  it('clears the live line when a run could not run, and writes nothing after it', async (t) => {
    const { stream, calls } = fakeStream();
    const screen = harnessScreen(stream, {});
    const broken = porterMode(orderFile, {
      target: async () => {
        throw new Error('no target');
      },
    });

    await assert.rejects(
      compare(broken, { ...settings, folder, screen, tools: fakeTools(t) }),
      /could not run: no target$/,
    );

    // The test runner's own report may be in the output too.
    const said = output.filter((text) => text.startsWith('stderr: '));
    assert.deepEqual(said, []);
    assert.deepEqual(calls.slice(-2), ['cursorTo(0)', 'clearLine(0)']);
  });
});
