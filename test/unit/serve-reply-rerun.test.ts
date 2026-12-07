// The reply on a pull request after a review round and the rerun of a failed check, through
// `foedrum serve`'s driver wiring (ADR 0432): a driver whose effect list lacks either never posts
// the reply nor asks for the rerun. A fake GitHub behind a fake `fetch`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  answeredRound,
  checksRoute,
  doneWith,
  reviewRoundEvents,
} from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeApiIssue, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('foedrum serve: the effects of a pull request round (#1177, ADR 0432)', () => {
  const f = serveFixture();
  const rerunPath = '/repos/acme/api/actions/runs/1/rerun-failed-jobs';

  const issue = (number: number, pullRequest?: boolean): FakeApiIssue => ({
    number,
    labels: [],
    author: 'ann',
    title: 'Add a --json flag',
    body: 'Add a --json flag.',
    ...(pullRequest === true ? { pullRequest } : {}),
  });

  /** Batch b1 of the setup's recipe, ordered by the Brewery's issue 14, as the helpers' events have it. */
  const onRecipe = (events: readonly Event[]): Event[] =>
    events.map((event) => {
      if (event.type === 'batch.recipe_chosen') return { ...event, recipe: 'stout' };
      if (event.type === 'batch.ordered') return { ...event, order: { issue: 14 } };
      return event;
    });

  /** Serves one pass over the log with `events` appended, the answers of a fake GitHub that runs jobs. */
  const serving = async (events: readonly Event[]) => {
    const api = fakeGitHubApi({
      login: 'ann',
      issues: { 'acme/brewery': [issue(12), issue(13), issue(14)], 'acme/api': [issue(12, true)] },
      instead: (method, url) =>
        method === 'POST' && url.pathname === rerunPath ? { status: 201, body: {} } : undefined,
    });
    f.store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits > 1) f.controller.abort();
    };
    assert.equal(await runServe(f.setup, f.shell({ fetch: api.fetch, wait })), 0);
    return api;
  };

  it('posts the reply of a review round on its pull request, once', async () => {
    const api = await serving(
      onRecipe(
        reviewRoundEvents([{ disposition: 'dismissed', why: 'src/old.ts is the demo entry' }]),
      ),
    );
    const posted = api.comments.get('acme/api#12') ?? [];
    assert.equal(posted.length, 1, JSON.stringify(posted));
    assert.match(posted[0]?.body ?? '', /review 81 by ada/);
    assert.match(
      posted[0]?.body ?? '',
      /the change as a whole: dismissed: src\/old\.ts is the demo entry/,
    );
  });

  it('asks GitHub to run the failed jobs of a check judged not this change’s again, once', async () => {
    const judged = doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]);
    const api = await serving(
      onRecipe([
        ...openedOnTap(),
        checksFinished('b1', firstHead),
        ...answeredRound(checksRoute(), judged),
        eventBuilders['pull_request.checks_rerun']({
          batchId: 'b1',
          pullRequest: fixPullRequest,
          head: firstHead,
        }),
      ]),
    );
    assert.deepEqual(
      api.requests.filter((request) => request.endsWith('rerun-failed-jobs')),
      [`POST ${rerunPath}`],
    );
  });
});
