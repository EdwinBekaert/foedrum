// `foedrum serve`'s wiring of its log file: every lasting line it prints, on a terminal
// or not, is appended to the checkout's `.foedrum/serve-log/`, and the live line never is. A fake
// host and a fake `run` stand for the process and the Cellar: nothing starts.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { type ServeHost, serveReady } from '../../src/cli/serve-main.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const setup: ServeSetup = (() => {
  const result = serveSetup(serveInputs());
  return result.kind === 'ready' ? result.setup : assert.fail();
})();

const dirs: { remove: () => void }[] = [];
after(() => {
  for (const dir of dirs) dir.remove();
});

const hostOf = (tty: boolean): { host: ServeHost; written: string[] } => {
  const written: string[] = [];
  const host: ServeHost = {
    stdout: {
      isTTY: tty,
      columns: 80,
      on: () => undefined,
      off: () => undefined,
      cursorTo: () => true,
      moveCursor: () => true,
      clearLine: () => true,
      clearScreenDown: () => true,
      write: (text) => written.push(text) > 0,
    },
    env: {},
    on: () => undefined,
    off: () => undefined,
  };
  return { host, written };
};

// The lines of the day file the checkout holds, none when there is no log.
const logLines = (checkout: string): string[] => {
  const folder = join(checkout, '.foedrum', 'serve-log');
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .flatMap((file) => readFileSync(join(folder, file), 'utf8').split('\n'))
    .filter((line) => line !== '');
};

const checkoutOf = (name: string): string => {
  const dir = makeTempDir(`serve-main-log-${name}`);
  dirs.push(dir);
  return dir.path;
};

const clock = (): Date => new Date('2026-12-08T10:15:30Z');

describe('serveReady with its log', () => {
  it('appends each lasting line to the checkout`s log with its time, and still prints it', async () => {
    const checkout = checkoutOf('plain');
    const { host, written } = hostOf(false);
    await serveReady(
      setup,
      checkout,
      undefined,
      host,
      async (_setup, shell) => {
        shell.out('foedrum serve: brewing for acme in /work; Ctrl+C stops it');
        shell.out('foedrum serve: stopped');
        return 0;
      },
      { clock, version: '1.2.3' },
    );
    assert.deepStrictEqual(logLines(checkout), [
      '2026-12-08T10:15:30Z foedrum serve: started, version 1.2.3',
      '2026-12-08T10:15:30Z foedrum serve: brewing for acme in /work; Ctrl+C stops it',
      '2026-12-08T10:15:30Z foedrum serve: stopped',
    ]);
    assert.deepStrictEqual(written, [
      'foedrum serve: brewing for acme in /work; Ctrl+C stops it\n',
      'foedrum serve: stopped\n',
    ]);
  });

  it('writes the lasting lines of a terminal too, and never its live line', async () => {
    const checkout = checkoutOf('terminal');
    const { host } = hostOf(true);
    let seen = false;
    await serveReady(
      setup,
      checkout,
      undefined,
      host,
      async (_setup, shell) => {
        seen = shell.liveLines !== undefined;
        shell.liveLines?.redraw(['brewing 2 batches, live']);
        shell.out('foedrum serve: a batch moved to review');
        shell.liveLines?.redraw(['brewing 1 batch, live']);
        return 0;
      },
      { clock, version: '1.2.3' },
    );
    assert.ok(seen);
    assert.deepStrictEqual(logLines(checkout), [
      '2026-12-08T10:15:30Z foedrum serve: started, version 1.2.3',
      '2026-12-08T10:15:30Z foedrum serve: a batch moved to review',
    ]);
  });

  it('writes the start line before the first lasting line, once serve runs', async () => {
    const checkout = checkoutOf('order');
    const { host } = hostOf(false);
    let atRun: string[] = [];
    await serveReady(
      setup,
      checkout,
      undefined,
      host,
      async () => {
        atRun = logLines(checkout);
        return 0;
      },
      { clock, version: '4.5.6' },
    );
    assert.deepStrictEqual(atRun, ['2026-12-08T10:15:30Z foedrum serve: started, version 4.5.6']);
  });

  it('names Foedrum`s own version in the start line, and the real time, when it is given neither', async () => {
    const checkout = checkoutOf('defaults');
    const { host } = hostOf(false);
    await serveReady(setup, checkout, undefined, host, async (_setup, shell) => {
      shell.out('foedrum serve: stopped');
      return 0;
    });
    const version = (
      JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
        version: string;
      }
    ).version;
    const lines = logLines(checkout);
    assert.equal(lines.length, 2, lines.join('|'));
    assert.match(
      lines[0] ?? '',
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ foedrum serve: started, version /,
    );
    assert.ok((lines[0] ?? '').endsWith(` ${version}`), lines[0]);
    assert.match(lines[1] ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ foedrum serve: stopped$/);
  });

  describe('the lines of a batch served for real (#1970)', () => {
    const f = serveFixture();
    const brewed: BrewerRunner = {
      start: () => ({
        ended: Promise.resolve({
          ending: {
            kind: 'succeeded',
            output: { status: 'done', summary: 'Brewed', assumptions: [] },
          },
        }),
        stop: () => {},
      }),
      progress: () => undefined,
    };

    it("holds the recipe column of a batch's step line, as serve prints it", async () => {
      const checkout = checkoutOf('recipe-column');
      const { host, written } = hostOf(false);
      const timeline = virtualTimeline(t0, 60_000);
      await serveReady(
        f.setup,
        checkout,
        undefined,
        host,
        (serving, shell) =>
          runServe(
            serving,
            f.shell({
              out: shell.out,
              clock: timeline.clock,
              wait: timeline.wait,
              signal: timeline.controller.signal,
              runner: () => brewed,
            }),
          ),
        { clock, version: '1.2.3' },
      );
      const step = 'foedrum serve: #12  stout  brew #1 succeeded';
      assert.ok(
        logLines(checkout).includes(`2026-12-08T10:15:30Z ${step}`),
        logLines(checkout).join('\n'),
      );
      assert.ok(written.includes(`${step}\n`), written.join(''));
    });
  });

  it('still writes the lines serve printed when the run fails', async () => {
    const checkout = checkoutOf('fails');
    const { host } = hostOf(false);
    await assert.rejects(
      serveReady(
        setup,
        checkout,
        undefined,
        host,
        async (_setup, shell) => {
          shell.out('foedrum serve: a slow loop');
          throw new Error('serve failed');
        },
        { clock, version: '1.2.3' },
      ),
      /serve failed/,
    );
    assert.deepStrictEqual(logLines(checkout).slice(1), [
      '2026-12-08T10:15:30Z foedrum serve: a slow loop',
    ]);
  });
});
