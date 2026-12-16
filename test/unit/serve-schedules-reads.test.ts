// How serve holds the schedules' read (#1893) against what else it does: GitHub's rate-limit pause
// holds the next read off, and a stop waits for a read underway. The
// entry is `stout` every 7 days, so each read is of the `recipe:stout` issues. An in-memory store,
// fake worktrees and a fake GitHub.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config, local, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

/** Whether the request is serve's read of the Brewery's `recipe:stout` issues. */
const scheduleRead = (method: string, url: URL): boolean =>
  method === 'GET' &&
  url.pathname.toLowerCase() === '/repos/acme/brewery/issues' &&
  url.searchParams.get('labels') === 'recipe:stout' &&
  url.searchParams.get('state') === 'all';

describe('runServe and the reads of the schedules (#1893)', () => {
  const f = serveFixture();
  const { shell } = f;
  beforeEach(() => {
    const files = serveInputs().files;
    const result = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: config({ concurrency: 1, schedules: [{ recipe: 'stout', every: '7d' }] }, {}),
          local: local({ workRoot: f.dir.path }),
        },
      }),
    );
    f.setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
  });

  it("holds the next read off while GitHub's pause lasts", async () => {
    const limited = (minute: number) => ({
      status: 403,
      body: { message: 'API rate limit exceeded' },
      headers: {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(Math.floor((t0.getTime() + minute * 60_000) / 1000)),
      },
    });
    // No batch brews, so the intake has room for its listing at each pass.
    f.store = openSqliteEventStore(':memory:');
    let now = t0.getTime();
    const minute = () => (now - t0.getTime()) / 60_000;
    // The schedules' read at 0 is refused until 30 minutes in; the intake's listing at 55 minutes
    // until 80, so the hourly read at 60 waits until then.
    let readRefused = false;
    let listingRefused = false;
    const readAt: number[] = [];
    const github = fakeGitHubApi({
      login: 'ann',
      issues: { 'acme/brewery': [] },
      instead: (method, url) => {
        if (scheduleRead(method, url)) {
          readAt.push(minute());
          if (readRefused) return undefined;
          readRefused = true;
          return limited(30);
        }
        if (method !== 'GET' || url.pathname.toLowerCase() !== '/repos/acme/brewery/issues') {
          return undefined;
        }
        if (listingRefused || minute() < 55) return undefined;
        listingRefused = true;
        return limited(80);
      },
    });
    let waited = 0;
    const ran = await runServe(
      f.setup,
      shell({
        fetch: github.fetch,
        runner: () => hanging,
        clock: () => new Date(now),
        wait: async () => {
          now += 5 * 60_000;
          // Lets the reads underway go on between ticks, as the real wait does.
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (++waited >= 20) f.controller.abort();
        },
      }),
    );
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.deepStrictEqual(readAt, [0, 80], f.lines.join('\n'));
    // The read at 60 minutes never started, so it failed no second time.
    assert.equal(f.lines.filter((line) => line.includes('the schedule check failed')).length, 1);
  });

  it('waits for the read underway before it returns from a stop', async () => {
    const github = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [] } });
    const events: string[] = [];
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The read answers only once serve said it stopped, whatever the stop's signal says.
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (!scheduleRead(init?.method ?? 'GET', url)) return github.fetch(input, init);
      await held;
      const { signal: _stop, ...rest } = init ?? {};
      const answer = await github.fetch(input, rest);
      events.push('answered');
      return answer;
    };
    let waited = 0;
    const ran = await runServe(
      f.setup,
      shell({
        fetch,
        runner: () => hanging,
        out: (line) => {
          f.lines.push(line);
          if (line === 'foedrum serve: stopped') setTimeout(release, 0);
        },
        wait: async () => {
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (++waited >= 2) f.controller.abort();
        },
      }),
    );
    events.push('returned');
    assert.equal(ran, 0, f.lines.join('\n'));
    assert.deepStrictEqual(events, ['answered', 'returned']);
  });
});
