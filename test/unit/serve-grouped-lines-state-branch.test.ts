// What the screen's groups of `foedrum serve` count as a line printed before: the state branch's
// own lines go through serve's one print point, and a group keeps the width of its first lead while
// other batches change the columns, on a terminal; its lines have no prefix there, and have it off
// a terminal (#2018). runServe over an in-memory store, and serveShell's state branch
// over a fake git: nothing starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { pausing as pausingOn, terminalShell } from '../helpers/serve-terminal.ts';

// A batch that brews for good: serve ends by the test's own stop.
const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

describe('what ends a group on the screen (#2005)', () => {
  const f = serveFixture();

  const type = (command: Command): void => {
    const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    const decision = person.issue(command, t0);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };

  // The shell's wait on a terminal: `step` runs at each pause between two passes.
  const pausing = (step: (nth: number) => void) => pausingOn(f.controller, step);
  const terminal = terminalShell;

  it("prints the lead again after a line of the state branch's own, which has no prefix on a terminal", async () => {
    let say: ((line: string) => void) | undefined;
    let waits = 0;
    const shell = f.shell({
      ...terminal(),
      runner: () => hanging,
      stateBranch: (_store, said) => {
        say = said;
        return {
          start: async () => ({ decision: 'ready' }),
          flush: async () => ({ kind: 'unchanged' }),
        };
      },
      wait: pausing((nth) => {
        waits = nth;
        if (waits === 1) type(pauseCommand(12));
        if (waits === 3) {
          say?.('removed a stale index.lock');
          type(continueCommand(12));
        }
        if (waits >= 5) f.controller.abort();
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.deepStrictEqual(f.lines.slice(1, -1), [
      '#12  stout  paused',
      'removed a stale index.lock',
      '#12  stout  continued',
    ]);
    assert.deepStrictEqual(f.logged.slice(1, -1), [
      'foedrum serve: #12  stout  paused',
      'foedrum serve: removed a stale index.lock',
      'foedrum serve: #12  stout  continued',
    ]);
  });

  it("prints the prefix again after a line of the state branch's own", async () => {
    let say: ((line: string) => void) | undefined;
    let waits = 0;
    const shell = f.shell({
      runner: () => hanging,
      stateBranch: (_store, said) => {
        say = said;
        return {
          start: async () => ({ decision: 'ready' }),
          flush: async () => ({ kind: 'unchanged' }),
        };
      },
      wait: async () => {
        waits += 1;
        if (waits === 1) type(pauseCommand(12));
        if (waits === 3) {
          say?.('removed a stale index.lock');
          type(continueCommand(12));
        }
        if (waits >= 5) f.controller.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.deepStrictEqual(f.lines.slice(1, -1), [
      'foedrum serve: #12  stout  paused',
      'foedrum serve: removed a stale index.lock',
      'foedrum serve: #12  stout  continued',
    ]);
  });

  it("blanks the width of the group's first lead when another batch widens the columns", async () => {
    let waits = 0;
    const shell = f.shell({
      ...terminal(),
      runner: () => hanging,
      wait: pausing((nth) => {
        waits = nth;
        if (waits === 1) type(pauseCommand(12));
        if (waits === 3) {
          const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
          log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
          log.issue(
            { kind: 'route', batchId: '13-1', recipe: 'porter', reason: 'label', source: 'label' },
            t0,
          );
          type(continueCommand(12));
        }
        if (waits >= 5) f.controller.abort();
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    const blank = ' '.repeat('#12  stout  '.length);
    assert.deepStrictEqual(f.lines.slice(1, -1), ['#12  stout  paused', `${blank}continued`]);
    assert.equal(f.logged.at(-2), 'foedrum serve: #12  stout   continued');
  });

  it("keeps the width of the group's first lead on a third line, past a wider second one", async () => {
    let waits = 0;
    const shell = f.shell({
      ...terminal(),
      runner: () => hanging,
      wait: pausing((nth) => {
        waits = nth;
        if (waits === 1) type(pauseCommand(12));
        if (waits === 3) {
          const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
          log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
          log.issue(
            { kind: 'route', batchId: '13-1', recipe: 'porter', reason: 'label', source: 'label' },
            t0,
          );
          type(continueCommand(12));
          type(pauseCommand(12));
        }
        if (waits >= 5) f.controller.abort();
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    const blank = ' '.repeat('#12  stout  '.length);
    assert.deepStrictEqual(f.lines.slice(1, -1), [
      '#12  stout  paused',
      `${blank}continued`,
      `${blank}paused`,
    ]);
  });

  it("gives the state branch of serveShell the print point serve passes, not serve's output", async () => {
    const workRoot = f.dir.path;
    const gitDir = join(workRoot, 'brewery-git', 'worktrees', 'state');
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, 'index.lock'), '');
    const { git } = fakeGit((_cwd, args) => {
      const [command, first] = args;
      if (command === 'ls-remote') return { code: 2, stdout: '', stderr: '' };
      if (command === 'rev-parse' && first === '--absolute-git-dir') {
        return { code: 0, stdout: `${gitDir}\n`, stderr: '' };
      }
      if (command === 'rev-parse' && first === '--path-format=absolute') {
        return { code: 0, stdout: `${join(workRoot, 'brewery-git')}\n`, stderr: '' };
      }
      if (command === 'rev-parse' || command === 'config') {
        return { code: 1, stdout: '', stderr: '' };
      }
      if (command === 'write-tree' || command === 'commit-tree') {
        return { code: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
      }
      return undefined;
    });
    const printed: string[] = [];
    const said: string[] = [];
    const shell = serveShell(f.setup, {
      root: 'brewery',
      git,
      out: (line) => printed.push(line),
      listen: () => {},
    });
    const store = openSqliteEventStore(':memory:');
    try {
      await shell.stateBranch(store, (line) => said.push(line)).start();
    } finally {
      store.close();
    }
    assert.deepStrictEqual(said, [
      `removed a stale index.lock from the state worktree: ${join(gitDir, 'index.lock')}`,
    ]);
    assert.deepStrictEqual(printed, []);
  });
});
