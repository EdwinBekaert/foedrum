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
import type { ExecProcess } from '../../src/platform/processes.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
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

const hostOf = (
  tty: boolean,
  env: Record<string, string | undefined> = {},
): { host: ServeHost; written: string[] } => {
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
    env,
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

  it('writes no separator of the live lines to the day log', async () => {
    const checkout = checkoutOf('separator');
    const { host, written } = hostOf(true);
    await serveReady(
      setup,
      checkout,
      undefined,
      host,
      async (_setup, shell) => {
        shell.liveLines?.redraw(['brewing 1 batch, live']);
        shell.out('foedrum serve: a batch moved to review');
        return 0;
      },
      { clock, version: '1.2.3' },
    );
    assert.ok(
      written.some((text) => text.includes('-'.repeat(79))),
      'the screen has it',
    );
    assert.deepStrictEqual(logLines(checkout), [
      '2026-12-08T10:15:30Z foedrum serve: started, version 1.2.3',
      '2026-12-08T10:15:30Z foedrum serve: a batch moved to review',
    ]);
  });

  it('writes no tmux hint of the separator to the day log', async () => {
    const checkout = checkoutOf('tmux-hint');
    const { host, written } = hostOf(true, { TMUX: '/tmp/tmux-1000/default,4242,0' });
    const exec: ExecProcess = async () => ({
      exitCode: 0,
      stdout: 'C-b\n',
      stderr: '',
      output: 'C-b\n',
    });
    await serveReady(
      setup,
      checkout,
      { exec },
      host,
      async (_setup, shell) => {
        shell.liveLines?.redraw(['brewing 1 batch, live']);
        shell.out('foedrum serve: a batch moved to review');
        return 0;
      },
      { clock, version: '1.2.3' },
    );
    assert.ok(
      written.some((text) => text.includes('Ctrl+C stops serve')),
      'the screen has the hint',
    );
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

    /** Serves the batch for real behind serve's wiring, on a terminal or not, and says what came out. */
    const groupOf = async (name: string, tty: boolean) => {
      const checkout = checkoutOf(name);
      const { host, written } = hostOf(tty);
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
              ...(shell.liveLines === undefined ? {} : { liveLines: shell.liveLines }),
              clock: timeline.clock,
              wait: timeline.wait,
              signal: timeline.controller.signal,
              runner: () => brewed,
            }),
          ),
        { clock, version: '1.2.3' },
      );
      const [pull] = f.api.pulls;
      assert.ok(pull !== undefined, 'a pull request is opened');
      const texts = [
        'brew #1 succeeded',
        'open-pull-request #1 succeeded',
        `opened pull request https://github.com/acme/web/pull/${pull.number}`,
      ];
      const stamped = texts.map(
        (text) => `2026-12-08T10:15:30Z foedrum serve: #12  stout  ${text}`,
      );
      return { checkout, written, texts, stamped };
    };

    it('keeps the whole prefix on every line of a group in the log file, while a terminal blanks the lead and drops the prefix (#2018)', async () => {
      const { checkout, written, texts, stamped } = await groupOf('grouped', true);
      assert.deepStrictEqual(
        logLines(checkout).filter((line) => stamped.includes(line)),
        stamped,
        logLines(checkout).join('\n'),
      );
      const blank = ' '.repeat('#12  stout  '.length);
      const shown = [`#12  stout  ${texts[0]}\n`, `${blank}${texts[1]}\n`, `${blank}${texts[2]}\n`];
      const at = shown.map((line) => written.indexOf(line));
      assert.ok(
        at.every((place) => place >= 0),
        written.join(''),
      );
      assert.deepStrictEqual(
        at,
        [...at].sort((a, b) => a - b),
        written.join(''),
      );
      assert.ok(!written.some((text) => text.includes('foedrum serve: ')), written.join(''));
    });

    it('prints to a pipe the line the log file keeps, prefix and lead on every line of a group, with no blank padding (#2018)', async () => {
      const { checkout, written, texts, stamped } = await groupOf('piped', false);
      assert.deepStrictEqual(
        logLines(checkout).filter((line) => stamped.includes(line)),
        stamped,
        logLines(checkout).join('\n'),
      );
      const printed = texts.map((text) => `foedrum serve: #12  stout  ${text}\n`);
      assert.deepStrictEqual(
        written.filter((text) => printed.includes(text)),
        printed,
        written.join(''),
      );
      assert.ok(!written.some((text) => /^ +\S/.test(text)), written.join(''));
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

// An intake read that fails, through the real serveReady: serve's shell is the fixture's (a fake
// GitHub whose issue listing answers 500, a virtual clock, a runner that never ends), except that
// its `out` and live lines are the ones serveReady wires, so the log file holds what serve logs.
describe('serveReady with its log, an intake read that fails', () => {
  const f = serveFixture();
  const hanging: BrewerRunner = {
    start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
    progress: () => undefined,
  };

  const served = async (tty: boolean): Promise<string[]> => {
    const checkout = checkoutOf(tty ? 'read-terminal' : 'read-plain');
    const { host } = hostOf(tty);
    const ready = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({ concurrency: 2 }),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    f.setup = ready.kind === 'ready' ? ready.setup : assert.fail(JSON.stringify(ready));
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {},
      instead: (_method, url) =>
        url.pathname.endsWith('/issues')
          ? { status: 500, body: { message: 'a flaky wire' } }
          : undefined,
    });
    const timeline = virtualTimeline(t0, 30_000);
    await serveReady(
      f.setup,
      checkout,
      undefined,
      host,
      async (given, shell) => {
        const { out: _screen, ...fixture } = f.shell({
          fetch: github.fetch,
          clock: timeline.clock,
          wait: timeline.wait,
          signal: timeline.controller.signal,
          runner: () => hanging,
        });
        // The real shell's own `out` and live lines stay; every other part is the fixture's. Its
        // `behind` would start git to fetch the checkout's origin, so a fake says nothing is behind,
        // and its `awake` would start a keep-awake helper when a batch is driven, so it is left out.
        const { awake: _awake, ...real } = shell;
        return runServe(given, { ...real, ...fixture, behind: async () => undefined });
      },
      { clock, version: '1.2.3' },
    );
    return logLines(checkout).filter((line) => line.includes('listing Acme/Brewery'));
  };

  it('keeps the reason gh gave in the log line, where a live line is drawn', async () => {
    const told = await served(true);
    assert.ok(told.length > 0, 'the failed read is logged');
    for (const line of told) {
      assert.match(
        line,
        /^2026-12-08T10:15:30Z foedrum serve: the intake failed listing Acme\/Brewery: .*a flaky wire/,
      );
    }
  });

  it('keeps the reason in the log line where no live line is drawn: regression test', async () => {
    const told = await served(false);
    assert.ok(told.length > 0, 'the failed read is logged');
    for (const line of told) {
      assert.match(
        line,
        /^2026-12-08T10:15:30Z foedrum serve: the intake failed listing Acme\/Brewery: .*a flaky wire/,
      );
    }
  });
});
