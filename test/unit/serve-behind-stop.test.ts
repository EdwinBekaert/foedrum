// A stop of serve reaches the fetch it makes at its start (ADR 1376): runServe gives its stop signal
// to the shell's `behind`, the shell to git, and a fetch the stop ended says nothing. A fake git and
// a fake shell answer; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { fetchBehind, readBehind } from '../../src/workspace/checkout-behind.ts';
import { failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

const CHECKOUT = '/work/brewery';

describe('the stop signal and the fetch of serve at its start (ADR 1376)', () => {
  describe('runServe', () => {
    const f = serveFixture();

    it("gives its own stop signal to the shell's behind", async () => {
      let given: AbortSignal | undefined;
      const shell = f.shell({
        behind: async (signal) => {
          given = signal;
          return undefined;
        },
      });
      assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
      assert.equal(given, f.controller.signal);
    });
  });

  describe('serveShell', () => {
    const nextFolder = suiteFolders('serve-behind-stop');
    let setup: ServeSetup;
    beforeEach(() => {
      const workRoot = nextFolder();
      const result = serveSetup(
        serveInputs({ files: { ...serveInputs().files, local: local({ workRoot }) } }),
      );
      setup = result.kind === 'ready' ? result.setup : assert.fail();
    });

    it('gives the stop signal to the git of the fetch and of the count in the checkout of the code', async () => {
      const { git, options } = fakeGit((_cwd, args) =>
        args.includes('rev-list') ? ok('2\n') : undefined,
      );
      const shell = serveShell(setup, {
        root: 'brewery',
        git,
        out: () => {},
        listen: () => {},
        checkout: () => CHECKOUT,
      });
      const stop = new AbortController();
      assert.ok(shell.behind, 'the shell of serve can tell');
      assert.match((await shell.behind(stop.signal)) ?? '', /^this checkout is 2 commits behind/);
      assert.equal(options.length, 2);
      assert.ok(
        options.every((given) => given?.signal === stop.signal),
        'each git call stops with serve',
      );
    });
  });

  describe('fetchBehind and readBehind', () => {
    it('give the signal to the fetch and to the count', async () => {
      const stop = new AbortController();
      const { git, calls, options } = fakeGit((_cwd, args) =>
        args.includes('rev-list') ? ok('5\n') : undefined,
      );
      await fetchBehind(git, CHECKOUT, stop.signal);
      assert.equal(calls.length, 2);
      assert.ok(
        options.every((given) => given?.signal === stop.signal),
        'each git call stops with the signal',
      );
    });

    it('give the signal to the count of the last fetch', async () => {
      const stop = new AbortController();
      const { git, options } = fakeGit((_cwd, args) =>
        args.includes('rev-list') ? ok('5\n') : undefined,
      );
      await readBehind(git, CHECKOUT, stop.signal);
      assert.equal(options[0]?.signal, stop.signal);
    });

    it('say nothing, not that the fetch failed, when the stop ended the fetch', async () => {
      const stop = new AbortController();
      const { git, calls } = fakeGit((_cwd, args) => {
        if (!args.includes('fetch')) return ok('5\n');
        stop.abort();
        return { code: null, stdout: '', stderr: '', killed: 'stopped' };
      });
      assert.equal(await fetchBehind(git, CHECKOUT, stop.signal), undefined);
      // The count of a checkout nobody waits for is not made either.
      assert.equal(calls.length, 1);
    });

    it('say that the fetch failed when it failed and nothing stopped it', async () => {
      const stop = new AbortController();
      const { git } = fakeGit(() => failed('fatal: could not read from remote repository\n'));
      assert.match(
        (await fetchBehind(git, CHECKOUT, stop.signal)) ?? '',
        /^could not fetch origin's main: fatal: could not read/,
      );
    });
  });
});
