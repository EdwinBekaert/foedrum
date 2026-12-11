// The timer of the real serve shell (#1753): it pauses like the wait between ticks, and ends once its
// signal aborts, which is how serve stops the heartbeat beside its loop.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';

describe('serveShell: the timer beside the loop (#1753)', () => {
  const result = serveSetup(serveInputs());
  const setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  const shell = serveShell(setup, {
    root: 'brewery',
    git: fakeGit().git,
    out: () => {},
    listen: () => {},
  });

  it('has a timer, which ends at once when its signal is aborted already', async () => {
    assert.ok(shell.timer !== undefined, 'the shell gives serve a timer');
    const aborted = AbortSignal.abort();
    const from = Date.now();
    await shell.timer(60_000, aborted);
    assert.ok(Date.now() - from < 5_000);
  });

  it('ends when its signal aborts during the pause', async () => {
    const stop = new AbortController();
    const pause = shell.timer?.(60_000, stop.signal) ?? assert.fail('no timer');
    stop.abort();
    await pause;
  });
});
