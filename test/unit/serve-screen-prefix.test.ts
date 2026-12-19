// Which lasting lines of `foedrum serve` carry `foedrum serve: ` (#2018), through runServe: on a
// terminal the screen drops it from every line, the day log keeps it on every line, and off a
// terminal serve prints the log's line. One run over a batch that is brewed, opened as a pull
// request and cleaned, with a checkout behind origin and a slow loop, so each kind of line is in
// it: batch lines, lines of no batch, a notice, the cleanup, the behind line, the slow loop line.
// serve's shell of serve.test.ts over an in-memory store and a clock the waits move: nothing starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { pausing, terminalShell } from '../helpers/serve-terminal.ts';

const SECOND = 1000;
const PREFIX = 'foedrum serve: ';
const BEHIND_41 =
  'this checkout is 41 commits behind origin/main: pull and restart serve to run them';

describe('runServe, which lines carry the prefix (#2018)', () => {
  const f = serveFixture();

  /** Serves a batch to its cleanup on a clock that a 61 s start of its first brew moves. */
  const served = async (terminal: boolean): Promise<void> => {
    let now = t0.getTime();
    let started = 0;
    const base = f.shell();
    const shell = f.shell({
      ...(terminal ? terminalShell() : {}),
      clock: () => new Date(now),
      wait: terminal
        ? pausing(f.controller, async () => {
            now += 5 * SECOND;
            await base.wait(5 * SECOND, f.controller.signal);
          })
        : async (ms, signal) => {
            now += 5 * SECOND;
            await base.wait(ms, signal);
          },
      behind: async () => BEHIND_41,
      worktrees: async (repository) => ({
        ...(await base.worktrees(repository)),
        clean: async () => ({ done: ['removed worktree 12-1/brew/1'], kept: [], failed: [] }),
      }),
      runner: (claude, plan) => {
        const inner = base.runner(claude, plan);
        return {
          ...inner,
          start: (attempt) => {
            started++;
            if (started === 1) now += 61 * SECOND;
            return inner.start(attempt);
          },
        };
      },
    });
    const code = await runServe(f.setup, shell);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(started >= 1, 'a brewer attempt started');
  };

  /** The lines of the run that hold the text of each kind. */
  const kinds = (lines: readonly string[]): Record<string, string | undefined> => ({
    start: lines.find((line) => line.includes('brewing for Acme/Brewery in ')),
    batch: lines.find((line) => line.includes('#12  stout  brew #1 ')),
    behind: lines.find((line) => line.includes(BEHIND_41)),
    cleanup: lines.find((line) => line.includes('cleaned its')),
    slow: lines.find((line) => line.includes('a loop took ')),
    stop: lines.find((line) => line.endsWith('stopped')),
  });

  it('prints every line on a terminal without the prefix, those of a batch, of no batch, the cleanup, the behind line and the slow loop line', async () => {
    await served(true);
    const shown = kinds(f.lines);
    for (const [kind, line] of Object.entries(shown)) {
      assert.ok(line !== undefined, `no ${kind} line in\n${f.lines.join('\n')}`);
    }
    assert.equal(shown.behind, BEHIND_41);
    assert.match(shown.slow ?? '', /^a loop took \d+ s; slowest: /);
    assert.match(shown.batch ?? '', /^#12 {2}stout {2}brew #1 /);
    assert.equal(shown.stop, 'stopped');
    assert.deepStrictEqual(
      f.lines.filter((line) => line.includes(PREFIX)),
      [],
      f.lines.join('\n'),
    );
  });

  it('keeps the prefix on every logged line of a run that a terminal shows without it: regression test', async () => {
    await served(true);
    const logged = kinds(f.logged);
    for (const [kind, line] of Object.entries(logged)) {
      assert.ok(line !== undefined, `no ${kind} line in\n${f.logged.join('\n')}`);
    }
    assert.equal(logged.behind, `${PREFIX}${BEHIND_41}`);
    assert.match(logged.batch ?? '', /^foedrum serve: #12 {2}stout {2}brew #1 /);
    assert.equal(logged.stop, `${PREFIX}stopped`);
    assert.deepStrictEqual(
      f.logged.filter((line) => !line.startsWith(PREFIX)),
      [],
      f.logged.join('\n'),
    );
  });

  it('prints off a terminal each line as the log keeps it, the prefix on every line and the lead on every line of a batch', async () => {
    await served(false);
    assert.deepStrictEqual(f.lines, f.logged);
    const printed = kinds(f.lines);
    for (const [kind, line] of Object.entries(printed)) {
      assert.ok(line !== undefined, `no ${kind} line in\n${f.lines.join('\n')}`);
    }
    assert.equal(printed.behind, `${PREFIX}${BEHIND_41}`);
    assert.match(printed.cleanup ?? '', /^foedrum serve: #12 {2}stout {2}opened pull request /);
    assert.deepStrictEqual(
      f.lines.filter((line) => !line.startsWith(PREFIX)),
      [],
      f.lines.join('\n'),
    );
  });
});
