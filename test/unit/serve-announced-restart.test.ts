// A pull request serve said opened is not said again by the serve that follows it (#1753): the
// batch is sent back to brew, serve restarts, and the batch goes on tap again with the pull request it
// had. serve's shell of serve.test.ts over a fake GitHub, run twice on one store, as a restart is.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

describe('runServe: a pull request the last serve said opened', () => {
  const f = serveFixture();

  const batch = () =>
    createCommandLog({ store: f.store, recipes: f.setup.recipes }).state().batches.get('12-1');
  const pullRequests = (): readonly string[] => {
    const lane = batch()?.lane;
    return lane?.kind === 'on_tap' ? lane.pullRequests : [];
  };
  const openedLines = () => f.lines.filter((line) => line.includes('opened pull request'));
  const append = (event: Event) => f.store.withTransaction((tx) => tx.append(event));

  /**
   * A serve that starts afresh on the store, whose brewer hangs: the batch goes on tap when `tap`
   * is appended between two ticks, and serve stops a tick after.
   */
  const restarted = async (tap: Event) => {
    const stop = new AbortController();
    let waits = 0;
    const shell = f.shell({
      signal: stop.signal,
      // The first serve let its lock go.
      lock: () => fakeLock('cellar'),
      runner: () => hanging,
      wait: async () => {
        waits++;
        if (waits === 2) append(tap);
        if (waits >= 4) stop.abort();
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
  };

  it('is not said opened again when the batch goes on tap again with it after a restart', async () => {
    assert.equal(await runServe(f.setup, f.shell()), 0, f.lines.join('\n'));
    const [first] = pullRequests();
    assert.ok(first !== undefined, 'the first serve put the batch on tap with its pull request');
    assert.equal(openedLines().length, 1, f.lines.join('\n'));
    // A review sent the batch back to brew: it brews again, under a serve that starts afresh.
    f.lines.length = 0;
    append(
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'brew',
        attempt: 2,
        deadlineAt: new Date(t0.getTime() + 3_600_000).toISOString(),
      }),
    );
    assert.equal(batch()?.lane.kind, 'brewing');
    await restarted(eventBuilders['batch.on_tap']({ batchId: '12-1', pullRequests: [first] }));
    assert.deepStrictEqual(pullRequests(), [first], f.lines.join('\n'));
    assert.deepStrictEqual(openedLines(), [], f.lines.join('\n'));
  });
});
