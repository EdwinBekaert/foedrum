// `foedrum serve`'s wiring of the terminal: a live line where standard output is a
// terminal that takes it, every lasting line over it, and plain lines elsewhere. A fake host and a
// fake `run` stand for the process and the Cellar: nothing starts.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { type ServeHost, serveReady } from '../../src/cli/serve-main.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import { waitUntil } from '../helpers/load.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

// The checkout serve writes its log in: a folder of the test's own, not the repository's.
const checkout = makeTempDir('serve-main-terminal');
after(checkout.remove);

const setup: ServeSetup = (() => {
  const result = serveSetup(serveInputs());
  return result.kind === 'ready' ? result.setup : assert.fail();
})();

/** A cursor move or a clear in a frame's one write, and its carriage return. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escapes are what it removes.
const CURSOR_ESCAPES = /\u001b\[\d*[A-Z]|\r/g;

// A standard output that records what is done to it, and signals that count their listeners.
const hostOf = (tty: boolean, env: Record<string, string | undefined> = {}) => {
  const events: string[] = [];
  const listening = new Set<() => void>();
  const host: ServeHost = {
    stdout: {
      isTTY: tty,
      columns: 80,
      on: () => undefined,
      off: () => undefined,
      cursorTo: () => events.push('cursorTo') > 0,
      moveCursor: () => true,
      clearLine: () => events.push('clearLine') > 0,
      clearScreenDown: () => true,
      write: (text) => events.push(`write ${text}`) > 0,
    },
    env,
    on: (_name, handler) => listening.add(handler),
    off: (_name, handler) => listening.delete(handler),
  };
  return { host, events, listening };
};

// A tmux window's environment: the socket, the server's process and the session, as tmux sets it.
const TMUX = { TMUX: '/tmp/tmux-1000/default,4242,0' };

/** The writes of a standard output, each without its cursor moves. */
const writesOf = (events: readonly string[]): string[] =>
  events
    .filter((event) => event.startsWith('write '))
    .map((event) => event.replace(CURSOR_ESCAPES, ''));

const answer = (stdout: string, exitCode: number | null = 0, stderr = ''): ExecResult => ({
  exitCode,
  stdout,
  stderr,
  output: `${stdout}${stderr}`,
});

/** A process runner that records its calls and answers each with `result`: tmux is never started. */
const tmuxRunner = (result: ExecResult) => {
  const calls: { file: string; args: readonly string[]; options: ExecOptions }[] = [];
  const exec: ExecProcess = async (file, args, options) => {
    calls.push({ file, args, options });
    return result;
  };
  return { exec, calls };
};

/** The separator of 80 columns with ASCII marks, carrying the hint for the prefix `key`. */
const ruled = (key: string): string => {
  const hint = `Ctrl+C stops serve - ${key} D leaves it running`;
  const rest = 79 - hint.length - 2;
  const left = Math.floor(rest / 2);
  return `${'-'.repeat(left)} ${hint} ${'-'.repeat(rest - left)}`;
};

describe('serveReady', () => {
  it('gives serve a terminal on a TTY, and prints every lasting line over its live line', async () => {
    const { host, events } = hostOf(true);
    let seen: ServeShell | undefined;
    const result = await serveReady(
      setup,
      checkout.path,
      undefined,
      host,
      async (_setup, shell) => {
        seen = shell;
        shell.liveLines?.redraw(['live one', 'live two']);
        shell.out('lasting');
        return 3;
      },
    );
    assert.ok(seen?.liveLines !== undefined);
    assert.equal(result.exitCode, 3);
    // The lines in one write, then the lasting line, then the lines again once its burst is over.
    const writes = () =>
      events
        .filter((event) => event.startsWith('write '))
        .map((event) => event.replace(CURSOR_ESCAPES, ''));
    await waitUntil('the lines drawn again', () => writes().length >= 3);
    const separator = '-'.repeat(79);
    assert.deepStrictEqual(writes(), [
      `write ${separator}\nlive one\nlive two`,
      'write lasting\n',
      `write ${separator}\nlive one\nlive two`,
    ]);
  });

  it('gives serve its live lines, not the one line of brew, on a TTY (#1667)', async () => {
    const { host } = hostOf(true);
    let seen: ServeShell | undefined;
    await serveReady(setup, checkout.path, undefined, host, async (_setup, shell) => {
      seen = shell;
      return 0;
    });
    assert.equal(seen?.terminal, undefined);
  });

  it('gives serve no live lines where the rule of ADR 0174 fails, and prints plain lines: regression test', async () => {
    const cases: [string, boolean, Record<string, string | undefined>][] = [
      ['no TTY', false, {}],
      ['TERM dumb', true, { TERM: 'dumb' }],
      ['CI set', true, { CI: 'true' }],
    ];
    for (const [name, tty, env] of cases) {
      const { host, events } = hostOf(tty, env);
      let seen: ServeShell | undefined;
      await serveReady(setup, checkout.path, undefined, host, async (_setup, shell) => {
        seen = shell;
        shell.out('lasting');
        return 0;
      });
      assert.ok(seen !== undefined && seen.liveLines === undefined, name);
      assert.deepStrictEqual(events, ['write lasting\n'], name);
    }
  });

  it('prints no separator where standard output is not a TTY', async () => {
    const { host, events } = hostOf(false);
    await serveReady(setup, checkout.path, undefined, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      shell.out('lasting');
      return 0;
    });
    assert.deepStrictEqual(events, ['write lasting\n']);
  });

  it('gives serve no terminal where the rule of ADR 0174 fails, and prints plain lines', async () => {
    const cases: [string, boolean, Record<string, string | undefined>][] = [
      ['no TTY', false, {}],
      ['TERM dumb', true, { TERM: 'dumb' }],
      ['CI set', true, { CI: 'true' }],
    ];
    for (const [name, tty, env] of cases) {
      const { host, events } = hostOf(tty, env);
      let seen: ServeShell | undefined;
      await serveReady(setup, checkout.path, undefined, host, async (_setup, shell) => {
        seen = shell;
        shell.out('lasting');
        return 0;
      });
      assert.ok(seen !== undefined && seen.terminal === undefined, name);
      assert.deepStrictEqual(events, ['write lasting\n'], name);
    }
  });

  it('prints the separator without a hint, and starts no tmux read, outside tmux: regression test', async () => {
    const { host, events } = hostOf(true);
    const { exec, calls } = tmuxRunner(answer('C-a\n'));
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      return 0;
    });
    assert.deepStrictEqual(writesOf(events), [`write ${'-'.repeat(79)}\nlive one`]);
    assert.deepStrictEqual(calls, []);
  });

  it('prints no hint where standard output is not a TTY, inside tmux: regression test', async () => {
    const { host, events } = hostOf(false, TMUX);
    const { exec } = tmuxRunner(answer('C-b\n'));
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      shell.out('lasting');
      return 0;
    });
    assert.deepStrictEqual(events, ['write lasting\n']);
  });

  it('puts the hint in the separator of the live lines inside tmux, and in every frame of them', async () => {
    const { host, events } = hostOf(true, TMUX);
    const { exec } = tmuxRunner(answer('C-b\n'));
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one', 'live two']);
      shell.out('lasting');
      return 0;
    });
    await waitUntil('the lines drawn again', () => writesOf(events).length >= 3);
    const separator = ruled('Ctrl+B');
    assert.deepStrictEqual(writesOf(events), [
      `write ${separator}\nlive one\nlive two`,
      'write lasting\n',
      `write ${separator}\nlive one\nlive two`,
    ]);
  });

  it('names the prefix tmux reports in the hint, reads it once, and runs tmux without a shell', async () => {
    const { host, events } = hostOf(true, TMUX);
    const { exec, calls } = tmuxRunner(answer('C-a\n'));
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      shell.out('first lasting');
      shell.out('second lasting');
      shell.liveLines?.redraw(['live two']);
      return 0;
    });
    await waitUntil('the lines drawn again', () => writesOf(events).length >= 4);
    const separator = ruled('Ctrl+A');
    assert.deepStrictEqual(writesOf(events), [
      `write ${separator}\nlive one`,
      'write first lasting\n',
      'write second lasting\n',
      `write ${separator}\nlive two`,
    ]);
    assert.equal(calls.length, 1, 'the prefix is read once while serve runs');
    assert.equal(calls[0]?.file, 'tmux');
    assert.deepStrictEqual(calls[0]?.args, ['show', '-gv', 'prefix']);
    assert.notEqual(calls[0]?.options.shell, true);
  });

  it('gives the tmux read a short deadline', async () => {
    const { host } = hostOf(true, TMUX);
    const { exec, calls } = tmuxRunner(answer('C-b\n'));
    await serveReady(setup, checkout.path, { exec }, host, async () => 0);
    const timeoutMs = calls[0]?.options.timeoutMs;
    assert.ok(
      typeof timeoutMs === 'number' && timeoutMs > 0 && timeoutMs <= 5000,
      `a deadline of at most 5 s, got ${timeoutMs}`,
    );
  });

  it('falls back to Ctrl+B in the hint when the prefix read fails', async () => {
    const { host, events } = hostOf(true, TMUX);
    const { exec } = tmuxRunner(answer('', 1, 'no server running on /tmp/tmux-1000/default\n'));
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      return 0;
    });
    assert.deepStrictEqual(writesOf(events), [`write ${ruled('Ctrl+B')}\nlive one`]);
  });

  it('falls back to Ctrl+B in the hint when the prefix read times out', async () => {
    const { host, events } = hostOf(true, TMUX);
    const { exec } = tmuxRunner({
      exitCode: null,
      stdout: 'C-a\n',
      stderr: '',
      output: 'C-a\n',
      killed: 'timed-out',
    });
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      return 0;
    });
    assert.deepStrictEqual(writesOf(events), [`write ${ruled('Ctrl+B')}\nlive one`]);
  });

  it('falls back to Ctrl+B in the hint when tmux gives anything but a C-<letter> key', async () => {
    const { host, events } = hostOf(true, TMUX);
    const { exec } = tmuxRunner(answer('None\n'));
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      return 0;
    });
    assert.deepStrictEqual(writesOf(events), [`write ${ruled('Ctrl+B')}\nlive one`]);
  });

  it('falls back to Ctrl+B in the hint when the runner itself throws', async () => {
    const { host, events } = hostOf(true, TMUX);
    const exec: ExecProcess = async () => {
      throw new Error('spawn tmux ENOENT');
    };
    await serveReady(setup, checkout.path, { exec }, host, async (_setup, shell) => {
      shell.liveLines?.redraw(['live one']);
      return 0;
    });
    assert.deepStrictEqual(writesOf(events), [`write ${ruled('Ctrl+B')}\nlive one`]);
  });

  it('stops listening for signals once serve returns, or fails', async () => {
    const { host, listening } = hostOf(false);
    await serveReady(setup, checkout.path, undefined, host, async () => {
      assert.ok(listening.size > 0);
      return 0;
    });
    assert.equal(listening.size, 0);
    await assert.rejects(
      serveReady(setup, checkout.path, undefined, host, async () => {
        throw new Error('serve failed');
      }),
      /serve failed/,
    );
    assert.equal(listening.size, 0);
  });
});
