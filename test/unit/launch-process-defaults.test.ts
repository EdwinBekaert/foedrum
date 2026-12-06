// What a launch does without an environment or a pid, through a fake spawner (ADR 0021, #1419).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { launchProcessWith } from '../../src/platform/processes.ts';
import { FakeExitChild, fakeSpawner, recordedTimers } from '../helpers/fake-spawner.ts';

describe('launchProcessWith, without an environment or a pid', () => {
  it('gives the launcher our environment when none is given', async () => {
    const child = new FakeExitChild();
    const { spawned, spawner } = fakeSpawner(child);
    const done = launchProcessWith(spawner, recordedTimers())('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    child.exit(0);
    await done;
    assert.equal(spawned[0]?.env, process.env);
  });

  it('answers timed-out at its deadline without a kill when the launcher has no pid', async () => {
    const child = new FakeExitChild('none');
    const { killed, spawner } = fakeSpawner(child);
    const timers = recordedTimers();
    const done = launchProcessWith(spawner, timers)('wt', [], {
      cwd: '/work/tree',
      timeoutMs: 5000,
    });
    timers.fire();
    assert.equal((await done).killed, 'timed-out');
    assert.deepEqual(killed, []);
  });
});
