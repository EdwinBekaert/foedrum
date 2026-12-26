// The Brewery issues serve opens: the issue of each schedule of foedrum.jsonc when it is due (#1893),
// among them the entry of the repitch recipe every 28 days, the learning issue, and the entry of the
// rack recipe that runs after it. Serve reads the issues of each entry, open or closed, at its start
// and then at most once an hour. An in-memory store, fake worktrees and a fake GitHub.

import assert from 'node:assert/strict';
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
import { defaultInputs, ownCopy, readySetup } from '../helpers/turned-off.ts';

const DAY = 86_400_000;

describe('runServe', () => {
  const f = serveFixture();
  const { shell } = f;

  describe('the issues of the schedules, the rack entry after the repitch entry (ADR 0387)', () => {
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
                ownCopy('recipes', 'rack', 'rack'),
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
    const rackEntry: Schedule = { recipe: 'rack', every: '28d', after: 'repitch' };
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
    /** Whether `request` is a read of the Brewery's issues of `recipeName`, open or closed. */
    const readOf = (recipeName: string, request: string): boolean => {
      const [method, path = ''] = request.split(' ');
      const url = new URL(path, 'https://api.github.com');
      return (
        method === 'GET' &&
        url.pathname.toLowerCase() === '/repos/acme/brewery/issues' &&
        url.searchParams.get('labels') === `recipe:${recipeName}` &&
        url.searchParams.get('state') === 'all'
      );
    };
    /** Runs serve on a Brewery with `issues`, `waits` waits of `stepMs` each. */
    const serve = async (
      issues: FakeApiIssue[],
      options: {
        waits?: number;
        stepMs?: number;
        /** The answer instead of the fake's own. */
        instead?: (method: string, url: URL) => Instead | undefined;
      } = {},
    ) => {
      const { waits = 4, stepMs = 5000, instead } = options;
      let now = t0.getTime();
      const github = fakeGitHubApi({
        login: 'ann',
        issues: { 'acme/brewery': issues },
        ...(instead === undefined ? {} : { instead }),
      });
      let waited = 0;
      const ran = await runServe(
        f.setup,
        shell({
          fetch: github.fetch,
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
      const made = github.issues['acme/brewery'] ?? [];
      /** How often serve read the issues of `recipeName`. */
      const reads = (recipeName: string): number =>
        github.requests.filter((request) => readOf(recipeName, request)).length;
      return { github, reads, opened, issues: made };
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
      const { opened, issues } = await serve([
        // An issue with another recipe, which is no repitch issue.
        { number: 7, labels: ['recipe:stout'], author: 'ann', state: 'closed', body: 'It.' },
      ]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      const made = issues.find((issue) => issue.number === 8);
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
      const { github, opened } = await serve([]);
      // Serve ran: it read its login and stopped.
      assert.ok(github.requests.includes('GET /user'), github.requests.join('\n'));
      assert.ok(f.lines.includes('foedrum serve: stopped'), f.lines.join('\n'));
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens the rack issue once the learning batch is Stuck with its list', async () => {
      scheduled(defaultEntry, rackEntry);
      stuckOnItsList();
      const { opened, issues } = await serve([entryIssue(defaultEntry, 8, 2, 'open')]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      const made = issues.find((issue) => issue.number === 9);
      assert.ok(made !== undefined);
      assert.deepStrictEqual(made.labels, ['recipe:rack']);
      assert.equal(made.title, 'Scheduled rack');
      assert.equal(made.body ?? '', '');
      assert.ok(
        f.lines.includes('foedrum serve: opened the rack issue Acme/Brewery#9'),
        f.lines.join('\n'),
      );
    });

    it('serve opens no rack issue while the learning batch has not asked its list', async () => {
      scheduled(defaultEntry, rackEntry);
      // The Brewery's oldest batch, ordered 30 days ago, is not the learning batch of issue 8.
      const { opened } = await serve([entryIssue(defaultEntry, 8, 2, 'open')]);
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens no rack issue without a rack entry', async () => {
      scheduled(defaultEntry);
      stuckOnItsList();
      const { opened } = await serve([entryIssue(defaultEntry, 8, 2, 'open')]);
      assert.deepStrictEqual(opened, [], f.lines.join('\n'));
    });

    it('serve opens no second rack issue beside the one it opened for the learning batch', async () => {
      scheduled(defaultEntry, rackEntry);
      stuckOnItsList();
      const { opened } = await serve([
        entryIssue(defaultEntry, 8, 2, 'open'),
        entryIssue(rackEntry, 9, 1, 'open'),
      ]);
      assert.deepStrictEqual(opened, []);
    });

    it("serve opens the first repitch issue of a schedule at its start, whatever the age of the Brewery's oldest batch", async () => {
      scheduled(defaultEntry);
      // Its only batch was ordered 27 days ago.
      f.store = openSqliteEventStore(':memory:');
      ordered(f.store, '9-1', 9, 27);
      const { opened, issues } = await serve([]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(issues.find((issue) => issue.number === 1)?.labels, [
        'recipe:repitch',
      ]);
    });

    it('serve opens the next repitch issue when the last is 28 days old and closed', async () => {
      scheduled(defaultEntry);
      const { opened, issues } = await serve([
        entryIssue(defaultEntry, 3, 60, 'closed'),
        entryIssue(defaultEntry, 5, 28, 'closed'),
        // A rack issue, which has no part in the repitch entry.
        rackIssue(4, 1, 'closed'),
      ]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(issues.find((issue) => issue.number === 6)?.labels, [
        'recipe:repitch',
      ]);
    });

    it('serve opens no repitch issue when the last is younger than 28 days', async () => {
      scheduled(defaultEntry);
      const { reads, opened } = await serve([
        entryIssue(defaultEntry, 3, 60, 'closed'),
        entryIssue(defaultEntry, 5, 28 - 1 / (24 * 60), 'closed'),
        // A rack issue, which has no part in the repitch entry.
        rackIssue(4, 1 / 24, 'closed'),
      ]);
      assert.ok(reads('repitch') > 0, 'serve read the repitch issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens no repitch issue while the last is open, however old', async () => {
      scheduled(defaultEntry);
      const { reads, opened } = await serve([
        entryIssue(defaultEntry, 5, 90, 'open'),
        // A rack issue, which has no part in the repitch entry.
        rackIssue(4, 1, 'closed'),
      ]);
      assert.ok(reads('repitch') > 0, 'serve read the repitch issues');
      assert.deepStrictEqual(opened, []);
    });

    it('serve opens one issue for the times missed while it was stopped, and none on its later reads', async () => {
      // Closed 40 days ago, a daily entry has missed 39 times.
      const daily: Schedule = { recipe: 'repitch', every: '1d' };
      scheduled(daily);
      const { opened } = await serve(
        [
          entryIssue(daily, 5, 40, 'closed'),
          // A rack issue, which has no part in the repitch entry.
          rackIssue(4, 1, 'closed'),
        ],
        { waits: 7, stepMs: 20 * 60_000 },
      );
      assert.equal(opened.length, 1, f.lines.join('\n'));
    });

    it('serve opens the issue of an entry for a repository with the repository on its first line and the body after it', async () => {
      const entry: Schedule = {
        recipe: 'stout',
        every: '7d',
        repository: 'acme/web',
        body: 'lenses: design-conformance',
      };
      scheduled(entry);
      const { opened, issues } = await serve([]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      const made = issues.find((issue) => issue.number === 1);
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
      const { reads } = await serve(
        [entryIssue({ recipe: 'stout', every: '7d' }, 5, 1, 'closed')],
        {
          waits: 7,
          stepMs: 20 * 60_000,
        },
      );
      assert.equal(reads('stout'), 3, f.lines.join('\n'));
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
      const { opened, issues } = await serve([
        { ...entryIssue(defaultEntry, 5, 1, 'open'), pullRequest: true },
      ]);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(issues.find((issue) => issue.number === 6)?.labels, [
        'recipe:repitch',
      ]);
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
      const { reads, opened, issues } = await serve([]);
      assert.equal(reads('rack'), 0);
      assert.equal(opened.length, 1, f.lines.join('\n'));
      assert.deepStrictEqual(issues.find((issue) => issue.number === 1)?.labels, ['recipe:stout']);
    });

    // Foedrum's default rack and repitch recipes, and only the repitch entry: what a Brewery made
    // before the rack entry has.
    const withoutRackEntry = (fields: Record<string, unknown> = {}) => {
      const inputs = defaultInputs({ concurrency: 1, schedules: [defaultEntry], ...fields });
      f.setup = readySetup({
        ...inputs,
        files: { ...inputs.files, local: local({ workRoot: f.dir.path }) },
      });
    };
    const rackEntryText = '{ "recipe": "rack", "every": "28d", "after": "repitch" }';

    it('serve says once, at its start, which schedule entry a Brewery with only repitch lacks', async () => {
      withoutRackEntry();
      // Three reads of the schedules, an hour apart.
      const { opened } = await serve([], { waits: 7, stepMs: 20 * 60_000 });
      assert.equal(
        f.lines.filter((line) => line.includes(rackEntryText)).length,
        1,
        f.lines.join('\n'),
      );
      // It stops nothing: the entry the Brewery has opens its issue.
      assert.equal(opened.length, 1, f.lines.join('\n'));
    });

    it('serve says nothing of the missing schedule of a recipe turned off', async () => {
      withoutRackEntry({ turnedOff: { recipes: ['rack'] } });
      await serve([]);
      assert.ok(f.lines.includes('foedrum serve: stopped'), f.lines.join('\n'));
      assert.deepStrictEqual(
        f.lines.filter((line) => line.includes('"recipe": "rack"')),
        [],
      );
    });
  });
});
