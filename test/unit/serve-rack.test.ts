// The Brewery issues serve opens: the issue of each schedule of foedrum.jsonc when it is due (#1893),
// among them the default entry of the repitch recipe every 28 days, the learning issue (ADR 0387);
// and, once that learning batch is Stuck with its list, the rack issue, labelled recipe:rack. Serve
// reads the issues of each, open or closed, at its start and then at most once an hour. An
// in-memory store, fake worktrees and a fake GitHub.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type Schedule, scheduleText } from '../../src/engine/schedules.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeApiIssue, fakeGitHubApi, type Instead } from '../helpers/fake-github-api.ts';
import { config, local, recipe, serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const DAY = 86_400_000;

describe('runServe', () => {
  const f = serveFixture();
  const { shell } = f;

  describe('the rack issue every 4 weeks (ADR 0387)', () => {
    // The Brewery's own rack.jsonc: Foedrum's default with other ages, so the issue's text can only
    // have them from the Brewery's own steps.
    const rack = readFileSync(
      join(import.meta.dirname, '..', '..', 'defaults', 'recipes', 'rack.jsonc'),
      'utf8',
    )
      .replace('"180d"', '"90d"')
      .replace('"2d"', '"36h"');
    // The Brewery's repitch recipe: the one-step recipe of the other tests, under its name, whose
    // brewer step can end with a question.
    const repitch = JSON.stringify({ ...JSON.parse(recipe), name: 'repitch' });
    /** The setup of a Brewery with the rack and repitch recipes, `fields` on top of its foedrum.jsonc. */
    const setupWith = (fields: Record<string, unknown>) => {
      const files = serveInputs().files;
      const result = serveSetup(
        serveInputs({
          files: {
            ...files,
            config: config({ concurrency: 1, ...fields }, {}),
            local: local({ workRoot: f.dir.path }),
            brewery: {
              ...files.brewery,
              recipes: [
                ...files.brewery.recipes,
                { path: 'recipes/rack.jsonc', text: rack },
                { path: 'recipes/repitch.jsonc', text: repitch },
              ],
            },
          },
        }),
      );
      f.setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
    };
    beforeEach(() => {
      setupWith({});
      // The Brewery's oldest batch, ordered 30 days ago.
      ordered(f.store, '9-1', 9, 30);
    });
    /** The Brewery's foedrum.jsonc with `schedules` (#1893): the entry that opens the learning issue is one. */
    const scheduled = (...schedules: Schedule[]) => setupWith({ schedules });
    const defaultEntry: Schedule = { recipe: 'repitch', every: '28d' };
    /** Orders the Brewery issue `issue` as `batchId`, `daysAgo` days before t0. */
    const ordered = (store: EventStore, batchId: string, issue: number, daysAgo: number) => {
      const log = createCommandLog({ store, recipes: f.setup.recipes });
      const at = new Date(t0.getTime() - daysAgo * DAY);
      assert.equal(log.issue({ kind: 'order', batchId, order: { issue } }, at).kind, 'accepted');
    };
    const hanging: BrewerRunner = {
      start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
      progress: () => undefined,
    };
    /** Whether `request` is serve's read of the Brewery's rack issues. */
    const rackRead = (request: string): boolean => {
      const [method, path = ''] = request.split(' ');
      const url = new URL(path, 'https://api.github.com');
      return (
        method === 'GET' &&
        url.pathname.toLowerCase() === '/repos/acme/brewery/issues' &&
        url.searchParams.get('labels') === 'recipe:rack' &&
        url.searchParams.get('state') === 'all'
      );
    };
    /** Runs serve on a Brewery with `issues`, `waits` waits of `stepMs` each. */
    const serve = async (
      issues: FakeApiIssue[],
      options: {
        waits?: number;
        stepMs?: number;
        /** The answer instead of the fake's own, given the minute of serve's clock. */
        instead?: (method: string, url: URL, minute: number) => Instead | undefined;
      } = {},
    ) => {
      const { waits = 4, stepMs = 5000, instead } = options;
      let now = t0.getTime();
      const minute = () => (now - t0.getTime()) / 60_000;
      const github = fakeGitHubApi({
        login: 'ann',
        issues: { 'acme/brewery': issues },
        ...(instead === undefined
          ? {}
          : { instead: (method: string, url: URL) => instead(method, url, minute()) }),
      });
      // The minute of serve's clock at which each rack read went out.
      const readAt: number[] = [];
      let waited = 0;
      const ran = await runServe(
        f.setup,
        shell({
          fetch: (input, init) => {
            const url = new URL(String(input));
            if (rackRead(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)) {
              readAt.push(minute());
            }
            return github.fetch(input, init);
          },
          runner: () => hanging,
          clock: () => new Date(now),
          wait: async () => {
            now += stepMs;
            // Lets the reads underway go on between ticks, as the real wait does.
            await new Promise((resolve) => setTimeout(resolve, 1));
            if (++waited >= waits) f.controller.abort();
          },
        }),
      );
      assert.equal(ran, 0, f.lines.join('\n'));
      const opened = github.requests.filter(
        (request) => request.toLowerCase() === 'post /repos/acme/brewery/issues',
      );
      const rackIssues = github.issues['acme/brewery'] ?? [];
      const reads = github.requests.filter(rackRead).length;
      return { github, reads, readAt, opened, rackIssues };
    };
    const rackIssue = (
      number: number,
      daysAgo: number,
      state: 'open' | 'closed',
    ): FakeApiIssue => ({
      number,
      labels: ['recipe:rack'],
      author: 'ann',
      title: 'Rack: clean up the Brewery',
      body: 'An older one.',
      state,
      created: new Date(t0.getTime() - daysAgo * DAY).toISOString(),
    });

    const learningIssue = (
      number: number,
      daysAgo: number,
      state: 'open' | 'closed',
    ): FakeApiIssue => ({
      ...rackIssue(number, daysAgo, state),
      labels: ['recipe:repitch'],
      title: 'Learn from the batches',
      body: 'An older learning issue.',
    });
    /** The issue a schedule `entry` opened `daysAgo` days before t0, as serve finds it. */
    const entryIssue = (
      entry: Schedule,
      number: number,
      daysAgo: number,
      state: 'open' | 'closed',
    ): FakeApiIssue => ({
      ...rackIssue(number, daysAgo, state),
      labels: [`recipe:${entry.recipe}`],
      ...scheduleText(entry),
    });
    /** A store whose only batch is the repitch batch of issue 8, ordered 2 days ago and Stuck with its list. */
    const stuckOnItsList = () => {
      f.store = openSqliteEventStore(':memory:');
      const log = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      const at = new Date(t0.getTime() - 2 * DAY);
      const accepted = (command: Parameters<typeof log.issue>[0]) => {
        const decision = log.issue(command, at);
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      };
      accepted({ kind: 'order', batchId: '8-1', order: { issue: 8 } });
      accepted({
        kind: 'route',
        batchId: '8-1',
        recipe: 'repitch',
        reason: 'label',
        source: 'label',
      });
      const ref = { batchId: '8-1', stepId: 'brew', attempt: 1 };
      accepted({
        kind: 'record',
        event: eventBuilders['step.started']({ ...ref, at: at.toISOString() }),
      });
      accepted({
        kind: 'finish',
        ...ref,
        ending: {
          kind: 'needs_input',
          questions: [
            {
              q: 'Which proposals do you accept?',
              options: ['1', 'none'],
              recommended: 'none',
              whyBlocking: 'A person accepts what the Brewery learns',
            },
          ],
        },
      });
    };

    it("serve opens the repitch issue of the Brewery's default schedule, and no rack issue, when it has none", async () => {
      scheduled(defaultEntry);
      const { opened, rackIssues } = await serve([
        // An issue with another recipe, which is no repitch issue.
        { number: 7, labels: ['recipe:stout'], author: 'ann', state: 'closed', body: 'It.' },
      ]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      const made = rackIssues.find((issue) => issue.number === 8);
      assert.ok(made !== undefined);
      assert.deepStrictEqual(made.labels, ['recipe:repitch']);
      assert.match(made.title ?? '', /repitch/i);
      // The entry has no repository and no body: the issue carries no text.
      assert.equal(made.body ?? '', '');
      assert.ok(
        f.lines.includes('foedrum serve: opened the repitch issue Acme/Brewery#8'),
        f.lines.join('\n'),
      );
      assert.deepStrictEqual(
        f.lines.filter((line) => line.includes('opened the rack issue')),
        [],
      );
    });

    it('serve opens no repitch issue without a schedule for it: the built-in 4-weekly timer is gone', async () => {
      // No schedules in foedrum.jsonc, and the oldest batch 30 days old, which the timer opened for.
      const { reads, opened } = await serve([]);
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens the rack issue once the learning batch is Stuck with its list', async () => {
      stuckOnItsList();
      const { opened, rackIssues } = await serve([learningIssue(8, 2, 'open')]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      const made = rackIssues.find((issue) => issue.number === 9);
      assert.ok(made !== undefined);
      assert.deepStrictEqual(made.labels, ['recipe:rack']);
      assert.equal(made.title, 'Rack: clean up the Brewery');
      // The ages of the Brewery's own rack steps, in words.
      assert.match(
        made.body ?? '',
        /archives the finished batches whose newest attempt is 30 days old on the state branch/,
      );
      assert.match(made.body ?? '', /archive folders older than 90 days/);
      assert.match(made.body ?? '', /older than 36 hours/);
      assert.match(made.body ?? '', /foedrum approve <n>/);
      assert.match(made.body ?? '', /close the issue/);
      assert.ok(
        f.lines.includes('foedrum serve: opened the rack issue Acme/Brewery#9'),
        f.lines.join('\n'),
      );
    });

    it('serve opens no rack issue while the learning batch has not asked its list', async () => {
      // The Brewery's oldest batch, ordered 30 days ago, is not the learning batch of issue 8.
      const { reads, opened } = await serve([learningIssue(8, 2, 'open')]);
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens no second rack issue beside the one it opened for the learning batch', async () => {
      stuckOnItsList();
      const { opened } = await serve([learningIssue(8, 2, 'open'), rackIssue(9, 1, 'open')]);
      assert.deepStrictEqual(opened, []);
    });

    it("serve opens the first repitch issue of a schedule at its start, whatever the age of the Brewery's oldest batch", async () => {
      scheduled(defaultEntry);
      // Its only batch was ordered 27 days ago.
      f.store = openSqliteEventStore(':memory:');
      ordered(f.store, '9-1', 9, 27);
      const { opened, rackIssues } = await serve([]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(rackIssues.find((issue) => issue.number === 1)?.labels, [
        'recipe:repitch',
      ]);
    });

    it('serve opens the next repitch issue when the last is 28 days old and closed', async () => {
      scheduled(defaultEntry);
      const { opened, rackIssues } = await serve([
        entryIssue(defaultEntry, 3, 60, 'closed'),
        entryIssue(defaultEntry, 5, 28, 'closed'),
        // A rack issue newer than the learning ones: the rack rule has no cycle under way.
        rackIssue(4, 1, 'closed'),
      ]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(rackIssues.find((issue) => issue.number === 6)?.labels, [
        'recipe:repitch',
      ]);
    });

    it('serve opens no repitch issue when the last is younger than 28 days', async () => {
      scheduled(defaultEntry);
      const { reads, opened } = await serve([
        entryIssue(defaultEntry, 3, 60, 'closed'),
        entryIssue(defaultEntry, 5, 28 - 1 / (24 * 60), 'closed'),
        // A rack issue newer than the learning ones: the rack rule has no cycle under way.
        rackIssue(4, 1 / 24, 'closed'),
      ]);
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens no repitch issue while the last is open, however old', async () => {
      scheduled(defaultEntry);
      const { reads, opened } = await serve([
        entryIssue(defaultEntry, 5, 90, 'open'),
        // A rack issue newer than the learning one: the rack rule has no cycle under way.
        rackIssue(4, 1, 'closed'),
      ]);
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens one issue for the times missed while it was stopped, and none on its later reads', async () => {
      // Closed 40 days ago, a daily entry has missed 39 times.
      const daily: Schedule = { recipe: 'repitch', every: '1d' };
      scheduled(daily);
      const { opened } = await serve(
        [
          entryIssue(daily, 5, 40, 'closed'),
          // A rack issue newer than the learning one: the rack rule has no cycle under way.
          rackIssue(4, 1, 'closed'),
        ],
        { waits: 7, stepMs: 20 * 60_000 },
      );
      assert.equal(opened.length, 1, f.lines.join('\n'));
    });

    it("serve opens the rack issue of the default schedule's learning batch once it asked its list, and no second repitch issue", async () => {
      scheduled(defaultEntry);
      stuckOnItsList();
      const { opened, rackIssues } = await serve([entryIssue(defaultEntry, 8, 2, 'open')]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(rackIssues.find((issue) => issue.number === 9)?.labels, [
        'recipe:rack',
      ]);
      assert.ok(
        f.lines.includes('foedrum serve: opened the rack issue Acme/Brewery#9'),
        f.lines.join('\n'),
      );
    });

    it('serve opens the issue of an entry for a repository with the repository on its first line and the body after it', async () => {
      const entry: Schedule = {
        recipe: 'stout',
        every: '7d',
        repository: 'acme/web',
        body: 'lenses: design-conformance',
      };
      scheduled(entry);
      const { opened, rackIssues } = await serve([]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      const made = rackIssues.find((issue) => issue.number === 1);
      assert.deepStrictEqual(made?.labels, ['recipe:stout']);
      const [first, ...rest] = (made?.body ?? '').split('\n');
      assert.equal(first, 'acme/web');
      assert.equal(rest.join('\n').trim(), 'lenses: design-conformance');
      assert.ok(
        f.lines.includes('foedrum serve: opened the stout issue Acme/Brewery#1'),
        f.lines.join('\n'),
      );
    });

    it('serve reads the issues of a schedule at its start and then at most once an hour', async () => {
      scheduled({ recipe: 'stout', every: '7d' });
      // 20 minutes a wait, 7 waits: the reads come at 0, 60 and 120 minutes.
      const { github } = await serve(
        [entryIssue({ recipe: 'stout', every: '7d' }, 5, 1, 'closed')],
        {
          waits: 7,
          stepMs: 20 * 60_000,
        },
      );
      const reads = github.requests.filter((request) => request.includes('labels=recipe%3Astout'));
      assert.equal(reads.length, 3, f.lines.join('\n'));
    });

    it('serve opens no rack issue while one is open', async () => {
      // Opened 40 days ago and still open: only its being open holds the next one off.
      const { reads, opened } = await serve([rackIssue(5, 40, 'open')]);
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens no rack issue when the newest is younger than 28 days', async () => {
      const { reads, opened } = await serve([
        rackIssue(3, 60, 'closed'),
        rackIssue(5, 28 - 1 / (24 * 60), 'closed'),
      ]);
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
    });

    it("serve opens no rack issue when it cannot read the Brewery's issues", async () => {
      const { reads, opened } = await serve([], {
        instead: (method, url) =>
          rackRead(`${method} ${url.pathname}${url.search}`)
            ? { status: 500, body: { message: 'Server Error' } }
            : undefined,
      });
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
      assert.ok(
        f.lines.some((line) => line.startsWith('foedrum serve: the rack check failed: ')),
        f.lines.join('\n'),
      );
    });

    it('serve says the schedule check failed when GitHub refuses the open, and goes on', async () => {
      scheduled(defaultEntry);
      const { opened } = await serve([], {
        instead: (method, url) =>
          method === 'POST' && url.pathname.toLowerCase() === '/repos/acme/brewery/issues'
            ? { status: 403, body: { message: 'Resource not accessible by integration' } }
            : undefined,
      });
      assert.equal(opened.length, 1);
      assert.ok(
        f.lines.some((line) =>
          line.startsWith(
            'foedrum serve: the schedule check failed: GitHub answered 403 to opening the recipe:repitch issue in Acme/Brewery',
          ),
        ),
        f.lines.join('\n'),
      );
      assert.ok(f.lines.includes('foedrum serve: stopped'), f.lines.join('\n'));
    });

    it('serve opens a repitch issue beside a pull request labelled recipe:repitch', async () => {
      scheduled(defaultEntry);
      const { opened, rackIssues } = await serve([
        { ...entryIssue(defaultEntry, 5, 1, 'open'), pullRequest: true },
      ]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(rackIssues.find((issue) => issue.number === 6)?.labels, [
        'recipe:repitch',
      ]);
    });

    it('serve neither reads nor opens a rack issue in a Brewery without a rack recipe', async () => {
      const files = serveInputs().files;
      const result = serveSetup(
        serveInputs({
          files: {
            ...files,
            config: config({ concurrency: 1 }, {}),
            local: local({ workRoot: f.dir.path }),
          },
        }),
      );
      f.setup = result.kind === 'ready' ? result.setup : assert.fail(JSON.stringify(result));
      const { github, reads, opened } = await serve([]);
      // Serve ran: it read its login and stopped.
      assert.ok(github.requests.includes('GET /user'), github.requests.join('\n'));
      assert.ok(f.lines.includes('foedrum serve: stopped'), f.lines.join('\n'));
      assert.equal(reads, 0);
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens the issue of a schedule in a Brewery without a rack recipe, and reads no rack issue', async () => {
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
      const { reads, opened, rackIssues } = await serve([]);
      assert.equal(reads, 0);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(rackIssues.find((issue) => issue.number === 1)?.labels, [
        'recipe:stout',
      ]);
    });

    it('serve says no rack check failed when it stops during the read', async () => {
      // The read answers only once serve's stop aborts it.
      const { reads, opened } = await serve([], {
        waits: 2,
        instead: (method, url) =>
          rackRead(`${method} ${url.pathname}${url.search}`) ? 'hang' : undefined,
      });
      assert.ok(reads > 0, 'serve read the rack issues');
      assert.deepStrictEqual(opened, []);
      assert.ok(f.lines.includes('foedrum serve: stopped'), f.lines.join('\n'));
      assert.deepStrictEqual(
        f.lines.filter((line) => line.includes('rack check failed')),
        [],
      );
    });

    it("serve's rate-limited rack read holds the intake off, and a pause holds the next read off", async () => {
      // The rack read at 0 is refused until 30 minutes in; the intake's listing at 55 minutes until
      // 80, so the hourly read at 60 waits until then.
      const limited = (minute: number) => ({
        status: 403,
        body: { message: 'API rate limit exceeded' },
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Math.floor((t0.getTime() + minute * 60_000) / 1000)),
        },
      });
      // No batch brews: the fake clock lets every lease lapse at each tick, and a lost attempt of a
      // live driver is retried without a count, so a brewing batch would hold the
      // intake's capacity for good and its listing at 55 minutes would never go out.
      f.store = openSqliteEventStore(':memory:');
      let rackRefused = false;
      let listingRefused = false;
      const { readAt } = await serve([rackIssue(5, 1, 'closed')], {
        waits: 20,
        stepMs: 5 * 60_000,
        instead: (method, url, minute) => {
          if (rackRead(`${method} ${url.pathname}${url.search}`)) {
            if (rackRefused) return undefined;
            rackRefused = true;
            return limited(30);
          }
          const listing = url.pathname.toLowerCase() === '/repos/acme/brewery/issues';
          if (!listing || listingRefused || minute < 55) return undefined;
          listingRefused = true;
          return limited(80);
        },
      });
      assert.deepStrictEqual(readAt, [0, 80], f.lines.join('\n'));
      assert.equal(f.lines.filter((line) => line.includes('rack check failed')).length, 1);
      // Only the listing refused at 55 minutes: no pass started while the rack read's pause held.
      assert.equal(
        f.lines.filter((line) => line.includes('the intake failed')).length,
        1,
        f.lines.join('\n'),
      );
    });

    it('serve waits for the rack read underway before it returns from a stop', async () => {
      const github = fakeGitHubApi({ login: 'ann', issues: { 'acme/brewery': [] } });
      const events: string[] = [];
      let release = (): void => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The rack read answers only once serve said it stopped, whatever the stop's signal says.
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (!rackRead(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)) {
          return github.fetch(input, init);
        }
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

    it('serve reads the rack issues at its start and then at most once an hour', async () => {
      // 20 minutes a wait, 7 waits: the reads come at 0, 60 and 120 minutes.
      const { reads, opened } = await serve([rackIssue(5, 1, 'closed')], {
        waits: 7,
        stepMs: 20 * 60_000,
      });
      assert.equal(reads, 3, f.lines.join('\n'));
      assert.deepStrictEqual(opened, []);
    });
  });
});
