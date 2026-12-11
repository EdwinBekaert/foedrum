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
    const file = { text: config({ concurrency: 1 }) };
    const broken = { ...f.lock, record: () => assert.fail('disk full') };
    let now = t0.getTime();
    let waits = 0;
    const code = await runServe(
      { ...f.setup, intake: { ...f.setup.intake, pollEveryMs: 0 } },
      f.shell({
        fetch: github.fetch,
        runner: () => hanging,
        lock: () => broken,
        configText: () => file.text,
        clock: () => new Date(now),
        wait: async () => {
          waits++;
          now += 5000;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (lane('12-1') === 'brewing' && waits > 3) file.text = config({ concurrency: 2 });
          if (lane('13-1') === 'brewing' || waits > 300) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0);
    assert.equal(lane('13-1'), 'brewing');
    const said = f.lines.filter((line) => line.includes('the holder file could not record'));
    assert.equal(said.length, 1, f.lines.join('\n'));
    assert.match(said[0] ?? '', /disk full/);
  });
});
