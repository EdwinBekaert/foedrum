// `foedrum serve` hands the guest brief the GitHub login gh uses, so the brief names it for a skip
// and never the name a terminal recorded: dropping the login from serve's wiring fails here. Serve's
// loop over an in-memory store and a fake GitHub; no process and no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { dependabotServe } from '../helpers/serve-dependabot.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';
import { skippedRun } from '../helpers/skipped-system-run.ts';

describe('serve and who skipped a step in the guest brief', () => {
  const d = dependabotServe(serveFixture());

  it('names the login gh uses', async () => {
    const github = d.fresh();
    d.open(github, 12);
    await d.serve(github, {
      before: (store) => d.seed(store, skippedRun('ada', '', PULL_REQUEST_RECIPE)),
      until: () => d.commentsOn(github, 12).length > 0,
    });
    const body = d.commentsOn(github, 12)[0]?.body ?? '';
    // The fake GitHub answers `GET /user` with ann.
    assert.match(body, /the system run was skipped by ann\./);
    assert.doesNotMatch(body, /\bada\b/);
  });
});
