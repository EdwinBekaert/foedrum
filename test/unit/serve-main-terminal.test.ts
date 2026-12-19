// `foedrum serve`'s wiring of the terminal: a live line where standard output is a
// terminal that takes it, every lasting line over it, and plain lines elsewhere. A fake host and a
// fake `run` stand for the process and the Cellar: nothing starts.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { ServeShell } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { type ServeHost, serveReady } from '../../src/cli/serve-main.ts';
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
