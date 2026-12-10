// The Brewery's rack issues on GitHub: those labelled recipe:rack, open or closed, read
// page by page, and the opening of the next one with its label, over the fake GitHub API through a
// fake `gh`; no network and no process. The fake answers any repository it was never
// given with an empty list, which GitHub does not, so a missing Brewery is answered by `instead`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GitHubRefusal } from '../../src/github/answers.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubLearningIssues, githubRackIssues } from '../../src/github/rack-issues.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import {
  type FakeApiIssue,
  type FakeGitHubApiOptions,
  fakeGitHubApi,
} from '../helpers/fake-github-api.ts';

const brewery = 'acme/brewery';
const RACK = 'recipe:rack';

const issue = (number: number, extra: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number,
  labels: [RACK],
  author: 'ann',
  ...extra,
});

const rackOver = (issues: FakeApiIssue[], instead?: FakeGitHubApiOptions['instead']) => {
  const github = fakeGitHubApi({
    login: 'ann',
    issues: { [brewery]: issues },
    ...(instead === undefined ? {} : { instead }),
  });
  const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
  return { github, rack: githubRackIssues(createGitHubReads(client), client, brewery) };
};

const LEARNING = 'recipe:repitch';

const learningOver = (issues: FakeApiIssue[], instead?: FakeGitHubApiOptions['instead']) => {
  const github = fakeGitHubApi({
    login: 'ann',
    issues: { [brewery]: issues },
    ...(instead === undefined ? {} : { instead }),
  });
  const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
  return { github, learning: githubLearningIssues(createGitHubReads(client), client, brewery) };
};

describe('githubLearningIssues', () => {
  it('refuses a Brewery that is not owner/name, before any request', () => {
    const { github } = learningOver([]);
    const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
    assert.throws(() => githubLearningIssues(createGitHubReads(client), client, 'brewery'), {
      message: 'The repository must be owner/name, got brewery',
    });
    assert.deepEqual(github.requests, []);
  });

  describe('list', () => {
    it('reads the issues labelled recipe:repitch, open and closed, with the number and the time of each', async () => {
      const { github, learning } = learningOver([
        issue(1, { labels: [LEARNING], state: 'closed', created: '2026-08-01T00:00:00.000Z' }),
        issue(2, { labels: [LEARNING], created: '2026-09-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(await learning.list(), [
        { number: 1, state: 'closed', created: '2026-08-01T00:00:00.000Z' },
        { number: 2, state: 'open', created: '2026-09-01T00:00:00.000Z' },
      ]);
      assert.deepEqual(github.requests, [
        'GET /repos/acme/brewery/issues?labels=recipe%3Arepitch&state=all&per_page=10',
      ]);
    });

    it('leaves out the rack issues, the other labels and the pull requests that carry the label', async () => {
      const { learning } = learningOver([
        issue(1, { labels: [RACK], created: '2026-07-01T00:00:00.000Z' }),
        issue(2, { labels: [LEARNING, 'bug'], created: '2026-08-01T00:00:00.000Z' }),
        issue(3, { labels: [LEARNING], pullRequest: true, created: '2026-09-01T00:00:00.000Z' }),
        issue(4, { labels: ['recipe:other'], created: '2026-10-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(await learning.list(), [
        { number: 2, state: 'open', created: '2026-08-01T00:00:00.000Z' },
      ]);
    });

    it('refuses a Brewery GitHub cannot find, naming the status and GitHub’s message', async () => {
      const { learning } = learningOver([], (method, url) =>
        method === 'GET' && url.pathname === '/repos/acme/brewery/issues'
          ? { status: 404, body: { message: 'Not Found' } }
          : undefined,
      );
      await assert.rejects(learning.list(), {
        message:
          'GitHub answered 404 to the issues labelled recipe:repitch in acme/brewery: Not Found',
      });
    });

    it('stops when its signal aborts, with the signal’s reason', async () => {
      const { learning } = learningOver([issue(1, { labels: [LEARNING] })]);
      const stop = new Error('stop');
      await assert.rejects(learning.list(AbortSignal.abort(stop)), stop);
    });
  });

  describe('open', () => {
    it('opens an issue with the title, the text and the recipe:repitch label alone, and gives its number', async () => {
      const { github, learning } = learningOver([issue(3, { state: 'closed' })]);
      const number = await learning.open('Learn from the batches', 'Every four weeks.');
      assert.equal(number, 4);
      assert.deepEqual(github.requests, ['POST /repos/acme/brewery/issues']);
      const made = github.issue(brewery, 4);
      assert.equal(made?.title, 'Learn from the batches');
      assert.equal(made?.body, 'Every four weeks.');
      assert.deepEqual(made?.labels, [LEARNING]);
      assert.equal(made?.state, 'open');
    });

    it('is found open by the next list, with its number', async () => {
      const { learning } = learningOver([]);
      const number = await learning.open('Learn', 'text');
      assert.deepEqual(
        (await learning.list()).map(({ number: listed, state }) => ({ number: listed, state })),
        [{ number, state: 'open' }],
      );
    });

    it('refuses an answer that is not 201, naming the status and GitHub’s message', async () => {
      const { learning } = learningOver([], (method) =>
        method === 'POST' ? { status: 422, body: { message: 'Validation Failed' } } : undefined,
      );
      await assert.rejects(learning.open('Learn', 'text'), {
        message:
          'GitHub answered 422 to opening the learning issue in acme/brewery: Validation Failed',
      });
    });

    it('stops when its signal aborts, before any request lands', async () => {
      const { github, learning } = learningOver([]);
      const stop = new Error('stop');
      await assert.rejects(learning.open('Learn', 'text', AbortSignal.abort(stop)), stop);
      assert.deepEqual(github.requests, []);
    });
  });
});

describe('githubRackIssues', () => {
  it('refuses a Brewery that is not owner/name, before any request', () => {
    const { github } = rackOver([]);
    const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
    assert.throws(() => githubRackIssues(createGitHubReads(client), client, 'brewery'), {
      message: 'The repository must be owner/name, got brewery',
    });
    assert.deepEqual(github.requests, []);
  });

  describe('list', () => {
    it('reads the issues labelled recipe:rack, open and closed, with the time each was opened', async () => {
      const { github, rack } = rackOver([
        issue(1, { state: 'closed', created: '2026-08-01T00:00:00.000Z' }),
        issue(2, { created: '2026-09-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(await rack.list(), [
        { state: 'closed', created: '2026-08-01T00:00:00.000Z' },
        { state: 'open', created: '2026-09-01T00:00:00.000Z' },
      ]);
      assert.deepEqual(github.requests, [
        'GET /repos/acme/brewery/issues?labels=recipe%3Arack&state=all&per_page=10',
      ]);
    });

    it('lists none when the Brewery has no rack issue', async () => {
      const { rack } = rackOver([]);
      assert.deepEqual(await rack.list(), []);
    });

    it('leaves out the issues without the label and the pull requests that carry it', async () => {
      const { rack } = rackOver([
        issue(1, { labels: ['bug'], created: '2026-07-01T00:00:00.000Z' }),
        issue(2, { labels: [RACK, 'bug'], created: '2026-08-01T00:00:00.000Z' }),
        issue(3, { pullRequest: true, created: '2026-09-01T00:00:00.000Z' }),
        issue(4, { labels: ['recipe:other'], created: '2026-10-01T00:00:00.000Z' }),
      ]);
      assert.deepEqual(await rack.list(), [{ state: 'open', created: '2026-08-01T00:00:00.000Z' }]);
    });

    it('follows the pages: 25 issues are three requests of 10', async () => {
      const { github, rack } = rackOver(Array.from({ length: 25 }, (_, i) => issue(i + 1)));
      const listed = await rack.list();
      assert.equal(listed.length, 25);
      assert.equal(github.requests.length, 3);
      assert.doesNotMatch(github.requests[0] ?? '', /[?&]page=/);
      assert.match(github.requests[1] ?? '', /[?&]page=2$/);
      assert.match(github.requests[2] ?? '', /[?&]page=3$/);
    });

    it('refuses a Brewery GitHub cannot find, naming the status and GitHub’s message', async () => {
      const { rack } = rackOver([], (method, url) =>
        method === 'GET' && url.pathname === '/repos/acme/brewery/issues'
          ? { status: 404, body: { message: 'Not Found' } }
          : undefined,
      );
      await assert.rejects(rack.list(), (error) => {
        assert.ok(error instanceof GitHubRefusal);
        assert.equal(
          error.message,
          'GitHub answered 404 to the issues labelled recipe:rack in acme/brewery: Not Found',
        );
        assert.equal(error.deleted, false);
        return true;
      });
    });

    it('refuses an answer that is not a list', async () => {
      const { rack } = rackOver([], (method) =>
        method === 'GET' ? { status: 200, body: { message: 'not a list' } } : undefined,
      );
      await assert.rejects(rack.list(), {
        message:
          "GitHub's answer to the issues labelled recipe:rack in acme/brewery is not what it should be",
      });
    });

    it('refuses a list with an issue that has no dependencies summary', async () => {
      const listed = {
        number: 1,
        state: 'open',
        user: { login: 'ann' },
        labels: [{ name: RACK }],
        created_at: '2026-09-01T00:00:00Z',
      };
      const { rack } = rackOver([], (method) =>
        method === 'GET' ? { status: 200, body: [listed] } : undefined,
      );
      await assert.rejects(rack.list(), /is not what it should be/);
    });

    it('refuses an issue whose creation time is not a date, or whose state is unknown', async () => {
      const listed = {
        number: 1,
        state: 'open',
        user: { login: 'ann' },
        labels: [],
        created_at: '2026-09-01T00:00:00Z',
        issue_dependencies_summary: { blocked_by: 0 },
      };
      for (const bad of [
        { created_at: 'yesterday' },
        { state: 'merged' },
        { created_at: undefined },
      ]) {
        const { rack } = rackOver([], (method) =>
          method === 'GET' ? { status: 200, body: [{ ...listed, ...bad }] } : undefined,
        );
        await assert.rejects(rack.list(), /is not what it should be/);
      }
    });

    it('lists a pull request the answer carries with no dependencies summary as no issue', async () => {
      const pull = {
        number: 1,
        state: 'open',
        user: { login: 'ann' },
        labels: [{ name: RACK }],
        created_at: '2026-09-01T00:00:00Z',
        pull_request: { url: 'pulls/1' },
      };
      const { rack } = rackOver([], (method) =>
        method === 'GET' ? { status: 200, body: [pull] } : undefined,
      );
      assert.deepEqual(await rack.list(), []);
    });

    it('stops when its signal aborts, with the signal’s reason', async () => {
      const { rack } = rackOver([issue(1)]);
      const stop = new Error('stop');
      await assert.rejects(rack.list(AbortSignal.abort(stop)), stop);
    });
  });

  describe('open', () => {
    it('opens an issue with the title, the text and the recipe:rack label, and gives its number', async () => {
      const { github, rack } = rackOver([issue(3, { state: 'closed' })]);
      const number = await rack.open('Rack the cellar', 'Every four weeks.');
      assert.equal(number, 4);
      assert.deepEqual(github.requests, ['POST /repos/acme/brewery/issues']);
      const made = github.issue(brewery, 4);
      assert.equal(made?.title, 'Rack the cellar');
      assert.equal(made?.body, 'Every four weeks.');
      assert.deepEqual(made?.labels, [RACK]);
      assert.equal(made?.state, 'open');
    });

    it('is found open by the next list', async () => {
      const { rack } = rackOver([]);
      await rack.open('Rack', 'text');
      assert.deepEqual(
        (await rack.list()).map(({ state }) => state),
        ['open'],
      );
    });

    it('refuses an answer that is not 201, naming the status and GitHub’s message', async () => {
      const { rack } = rackOver([], (method) =>
        method === 'POST' ? { status: 422, body: { message: 'Validation Failed' } } : undefined,
      );
      await assert.rejects(rack.open('Rack', 'text'), (error) => {
        assert.ok(error instanceof GitHubRefusal);
        assert.equal(
          error.message,
          'GitHub answered 422 to opening the rack issue in acme/brewery: Validation Failed',
        );
        return true;
      });
    });

    it('refuses a Brewery GitHub cannot find', async () => {
      const { rack } = rackOver([], (method) =>
        method === 'POST' ? { status: 404, body: { message: 'Not Found' } } : undefined,
      );
      await assert.rejects(rack.open('Rack', 'text'), {
        message: 'GitHub answered 404 to opening the rack issue in acme/brewery: Not Found',
      });
    });

    it('refuses a 200, which is no creation, even with an issue in it', async () => {
      const made = {
        number: 4,
        state: 'open',
        user: { login: 'ann' },
        labels: [{ name: RACK }],
      };
      const { rack } = rackOver([], (method) =>
        method === 'POST' ? { status: 200, body: made } : undefined,
      );
      await assert.rejects(rack.open('Rack', 'text'), {
        message: 'GitHub answered 200 to opening the rack issue in acme/brewery',
      });
    });

    it('refuses a 201 whose body is not an issue', async () => {
      const { rack } = rackOver([], (method) =>
        method === 'POST' ? { status: 201, body: { number: 'four' } } : undefined,
      );
      await assert.rejects(rack.open('Rack', 'text'), {
        message:
          "GitHub's answer to opening the rack issue in acme/brewery is not what it should be",
      });
    });

    it('stops when its signal aborts, before any request lands', async () => {
      const { github, rack } = rackOver([]);
      const stop = new Error('stop');
      await assert.rejects(rack.open('Rack', 'text', AbortSignal.abort(stop)), stop);
      assert.deepEqual(github.requests, []);
    });
  });
});
