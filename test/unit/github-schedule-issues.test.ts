// The Brewery's issues a schedule reads and opens on GitHub: those labelled recipe:<recipe>, open or
// closed, read page by page, and the opening of the next one with its label, over the fake GitHub
// API through a fake `gh`; no network and no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubRefusal } from '../../src/github/answers.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubScheduleIssues } from '../../src/github/schedule-issues.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import {
  type FakeApiIssue,
  type FakeGitHubApiOptions,
  fakeGitHubApi,
} from '../helpers/fake-github-api.ts';

const brewery = 'acme/brewery';
const STOCKTAKE = 'recipe:stocktake';

const issue = (number: number, extra: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number,
  labels: [STOCKTAKE],
  author: 'ann',
  title: `Scheduled stocktake ${number}`,
  ...extra,
});

const over = (issues: FakeApiIssue[], instead?: FakeGitHubApiOptions['instead']) => {
  const github = fakeGitHubApi({
    login: 'ann',
    issues: { [brewery]: issues },
    ...(instead === undefined ? {} : { instead }),
  });
  const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
  return { github, schedule: githubScheduleIssues(createGitHubReads(client), client, brewery) };
};

describe('githubScheduleIssues', () => {
  it('refuses a Brewery that is not owner/name, before any request', () => {
    const { github } = over([]);
    const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
    assert.throws(() => githubScheduleIssues(createGitHubReads(client), client, 'brewery'), {
      message: 'The repository must be owner/name, got brewery',
    });
    assert.deepEqual(github.requests, []);
  });

  describe('list', () => {
    it('reads the issues of the label it is given, open and closed, with number, title, state and time', async () => {
      const { github, schedule } = over([
        issue(1, { state: 'closed', created: '2026-08-01T00:00:00.000Z' }),
        issue(2, { created: '2026-09-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(await schedule.list(STOCKTAKE), [
        {
          number: 1,
          title: 'Scheduled stocktake 1',
          state: 'closed',
          created: '2026-08-01T00:00:00.000Z',
        },
        {
          number: 2,
          title: 'Scheduled stocktake 2',
          state: 'open',
          created: '2026-09-01T00:00:00.000Z',
        },
      ]);
      assert.deepEqual(github.requests, [
        'GET /repos/acme/brewery/issues?labels=recipe%3Astocktake&state=all&per_page=10',
      ]);
    });

    it('reads another label when it is given another', async () => {
      const { github, schedule } = over([
        issue(1, { labels: ['recipe:repitch'], created: '2026-08-01T00:00:00.000Z' }),
        issue(2, { created: '2026-09-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(
        (await schedule.list('recipe:repitch')).map(({ number }) => number),
        [1],
      );
      assert.deepEqual(github.requests, [
        'GET /repos/acme/brewery/issues?labels=recipe%3Arepitch&state=all&per_page=10',
      ]);
    });

    it('leaves out the other labels and the pull requests that carry the label', async () => {
      const { schedule } = over([
        issue(1, { labels: ['bug'], created: '2026-07-01T00:00:00.000Z' }),
        issue(2, { labels: [STOCKTAKE, 'bug'], created: '2026-08-01T00:00:00.000Z' }),
        issue(3, { pullRequest: true, created: '2026-09-01T00:00:00.000Z' }),
        issue(4, { labels: ['recipe:other'], created: '2026-10-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(
        (await schedule.list(STOCKTAKE)).map(({ number }) => number),
        [2],
      );
    });

    it('follows the pages: 25 issues are three requests of 10', async () => {
      const { github, schedule } = over(Array.from({ length: 25 }, (_, i) => issue(i + 1)));
      assert.equal((await schedule.list(STOCKTAKE)).length, 25);
      assert.equal(github.requests.length, 3);
      assert.match(github.requests[1] ?? '', /[?&]page=2$/);
      assert.match(github.requests[2] ?? '', /[?&]page=3$/);
    });

    it('refuses a Brewery GitHub cannot find, naming the status and GitHub’s message', async () => {
      const { schedule } = over([], (method, url) =>
        method === 'GET' && url.pathname === '/repos/acme/brewery/issues'
          ? { status: 404, body: { message: 'Not Found' } }
          : undefined,
      );
      await assert.rejects(schedule.list(STOCKTAKE), (error) => {
        assert.ok(error instanceof GitHubRefusal);
        assert.equal(
          error.message,
          'GitHub answered 404 to the issues labelled recipe:stocktake in acme/brewery: Not Found',
        );
        return true;
      });
    });

    it('refuses an issue whose creation time is not a date', async () => {
      const listed = {
        number: 1,
        state: 'open',
        title: 'Scheduled stocktake',
        user: { login: 'ann' },
        labels: [{ name: STOCKTAKE }],
        created_at: 'yesterday',
        issue_dependencies_summary: { blocked_by: 0 },
      };
      const { schedule } = over([], (method) =>
        method === 'GET' ? { status: 200, body: [listed] } : undefined,
      );
      await assert.rejects(schedule.list(STOCKTAKE), /is not what it should be/);
    });

    it('stops when its signal aborts, with the signal’s reason', async () => {
      const { schedule } = over([issue(1)]);
      const stop = new Error('stop');
      await assert.rejects(schedule.list(STOCKTAKE, AbortSignal.abort(stop)), stop);
    });
  });

  describe('open', () => {
    it('opens an issue with the title, the text and the label it is given alone, and gives its number', async () => {
      const { github, schedule } = over([issue(3, { state: 'closed' })]);
      const number = await schedule.open(STOCKTAKE, 'Scheduled stocktake', 'acme/web\nlenses: x');
      assert.equal(number, 4);
      assert.deepEqual(github.requests, ['POST /repos/acme/brewery/issues']);
      const made = github.issue(brewery, 4);
      assert.equal(made?.title, 'Scheduled stocktake');
      assert.equal(made?.body, 'acme/web\nlenses: x');
      assert.deepEqual(made?.labels, [STOCKTAKE]);
      assert.equal(made?.state, 'open');
    });

    it('is found open by the next list, with the title it was given', async () => {
      const { schedule } = over([]);
      const number = await schedule.open(STOCKTAKE, 'Scheduled stocktake', '');
      assert.deepEqual(
        (await schedule.list(STOCKTAKE)).map(({ number: listed, title, state }) => ({
          number: listed,
          title,
          state,
        })),
        [{ number, title: 'Scheduled stocktake', state: 'open' }],
      );
    });

    it('refuses an answer that is not 201, naming the status and GitHub’s message', async () => {
      const { schedule } = over([], (method) =>
        method === 'POST' ? { status: 422, body: { message: 'Validation Failed' } } : undefined,
      );
      await assert.rejects(schedule.open(STOCKTAKE, 'Scheduled stocktake', ''), (error) => {
        assert.ok(error instanceof GitHubRefusal);
        assert.equal(
          error.message,
          'GitHub answered 422 to opening the recipe:stocktake issue in acme/brewery: Validation Failed',
        );
        return true;
      });
    });

    it('refuses a 201 whose body is not an issue', async () => {
      const { schedule } = over([], (method) =>
        method === 'POST' ? { status: 201, body: { number: 'four' } } : undefined,
      );
      await assert.rejects(schedule.open(STOCKTAKE, 'Scheduled stocktake', ''), {
        message:
          "GitHub's answer to opening the recipe:stocktake issue in acme/brewery is not what it should be",
      });
    });

    it('stops when its signal aborts, before any request lands', async () => {
      const { github, schedule } = over([]);
      const stop = new Error('stop');
      await assert.rejects(
        schedule.open(STOCKTAKE, 'Scheduled stocktake', '', AbortSignal.abort(stop)),
        stop,
      );
      assert.deepEqual(github.requests, []);
    });
  });
});
