// The holder file only tells `foedrum status` the counts serve runs with (#1758): a write of it that
// fails when a count changes says one line and stops no run, and the new count still takes effect.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeSettings } from '../helpers/fake-settings.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

describe('runServe: a holder file that cannot be written (#1758)', () => {
  const f = serveFixture();

  const hanging: BrewerRunner = {
    start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
    progress: () => undefined,
  };

  it('says one line and goes on, so the raised count still starts the held batch', async () => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({ concurrency: 1 }),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    assert.equal(result.kind, 'ready');
    f.setup = result.kind === 'ready' ? result.setup : assert.fail();
    f.store = { ...openSqliteEventStore(':memory:'), close: () => void f.closed++ };
    const github = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [12, 13].map((number) => ({
          number,
          labels: ['recipe:stout'],
          author: 'ann',
          body: 'Add it.',
        })),
      },
    });
    const lane = (batchId: string) =>
      createCommandLog({ store: f.store, recipes: f.setup.recipes }).state().batches.get(batchId)
        ?.lane.kind;
    const file = fakeSettings({
      ...serveInputs().files,
      config: config({ concurrency: 1 }),
      local: local({ workRoot: f.dir.path }),
    });
    let raised = false;
    let tries = 0;
    const broken = {
      ...f.lock,
      record: () => {
        tries++;
        assert.fail('disk full');
      },
    };
    let now = t0.getTime();
    let waits = 0;
    const code = await runServe(
      { ...f.setup, intake: { ...f.setup.intake, pollEveryMs: 0 } },
      f.shell({
        fetch: github.fetch,
        runner: () => hanging,
        lock: () => broken,
        settings: file.settings,
        clock: () => new Date(now),
        wait: async () => {
          waits++;
          now += 5000;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (!raised && lane('12-1') === 'brewing' && waits > 3) {
            raised = true;
            file.write({ config: config({ concurrency: 2 }) });
          }
          if (lane('13-1') === 'brewing' || waits > 300) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    assert.equal(lane('13-1'), 'brewing');
    const said = f.lines.filter((line) => line.includes('the holder file could not record'));
    assert.equal(said.length, 1, f.lines.join('\n'));
    assert.match(said[0] ?? '', /disk full/);
    // The same count is written again at every tick it is not recorded, in silence.
    assert.ok(tries > 1, `tries: ${tries}`);
  });

  it('writes the count again at the next tick when a write failed, so status names it', async () => {
    const result = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({ concurrency: 1 }),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    assert.equal(result.kind, 'ready');
    f.setup = result.kind === 'ready' ? result.setup : assert.fail();
    f.store = { ...openSqliteEventStore(':memory:'), close: () => void f.closed++ };
    const file = fakeSettings({
      ...serveInputs().files,
      config: config({ concurrency: 1 }),
      local: local({ workRoot: f.dir.path }),
    });
    const written: number[] = [];
    let failures = 1;
    const flaky = {
      ...f.lock,
      record: (counts: { concurrency: number }) => {
        if (failures-- > 0) assert.fail('disk full');
        written.push(counts.concurrency);
      },
    };
    let now = t0.getTime();
    let waits = 0;
    await runServe(
      { ...f.setup, intake: { ...f.setup.intake, pollEveryMs: 0 } },
      f.shell({
        fetch: fakeGitHubApi({ login: 'ann', issues: {} }).fetch,
        runner: () => hanging,
        lock: () => flaky,
        settings: file.settings,
        clock: () => new Date(now),
        wait: async () => {
          waits++;
          now += 5000;
          if (waits === 2) file.write({ config: config({ concurrency: 2 }) });
          if (written.length > 0 || waits > 50) f.controller.abort();
        },
      }),
    );
    assert.deepStrictEqual(written, [2]);
  });
});
