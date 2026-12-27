// What a verdict does not override, and what happens to a pull request that waits for one when the
// setting `barkeeperDecidesReady` changes. Through runServe and runCli on a fake GitHub; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { stateWorktreePath } from '../../src/workspace/attempt-worktrees.ts';
import { append } from '../helpers/barkeeper.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  handHead,
  verdictBrewery,
  webCliConfig,
  webConfig,
  webSetup,
} from '../helpers/review-verdict.ts';
import { local, recipe, serveInputs } from '../helpers/serve-brewery.ts';

const AWAITING_MERGE = 'foedrum:awaiting-merge';

describe('a verdict on a pull request that something else holds back', () => {
  const w = verdictBrewery();
  const lines = (): string => w.f.lines.join('\n');
  const url = (): string => `https://github.com/acme/web/pull/${w.number()}`;

  /** Serve briefs the pull request, then `held` is recorded, a verdict is given and serve runs on. */
  const heldBy = async (held: () => void): Promise<void> => {
    await w.serve();
    held();
    const given = await w.ready();
    assert.equal(given.exitCode, 0, given.stderr);
    await w.serve();
    await w.serve();
  };

  const staysAsDraft = (): void => {
    assert.equal(w.draft(), true, lines());
    assert.deepEqual(w.verdicts(), [], w.comments().join('\n'));
    assert.doesNotMatch(w.status(), /is ready to merge/);
    assert.ok(!w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
  };

  it('a conflict with main keeps the pull request a draft', async () => {
    await heldBy(() =>
      append(w.f.store, [
        eventBuilders['pull_request.base_checked']({
          batchId: '12-1',
          pullRequest: url(),
          tip: 'f'.repeat(40),
          head: w.head(),
          conflicts: ['src/config.js'],
        }),
      ]),
    );
    staysAsDraft();
  });

  it('a failing check on the merged tree keeps the pull request a draft', async () => {
    await heldBy(() =>
      append(w.f.store, [
        eventBuilders['pull_request.base_checked']({
          batchId: '12-1',
          pullRequest: url(),
          tip: 'f'.repeat(40),
          head: w.head(),
          failed: { result: 'exited', durationMs: 1, command: 'make e2e', exitCode: 2, tail: '' },
        }),
      ]),
    );
    staysAsDraft();
  });

  it('a review that asks for changes keeps the pull request a draft', async () => {
    // Only a recipe with a way back from its pull request sends a review to a fix round.
    const stout = JSON.parse(recipe) as { steps: Record<string, unknown>[] };
    stout.steps[1] = {
      action: 'openPullRequest',
      onPullRequestFail: { goto: 'brew', maxRounds: 2 },
    };
    const { files } = serveInputs();
    const made = serveSetup(
      serveInputs({
        files: {
          ...files,
          config: webConfig(),
          local: local({ workRoot: w.f.dir.path }),
          brewery: {
            ...files.brewery,
            recipes: [{ path: 'recipes/stout.jsonc', text: JSON.stringify(stout) }],
          },
        },
      }),
    );
    if (made.kind !== 'ready') return assert.fail(made.problems.join('; '));
    w.f.setup = {
      ...made.setup,
      workRoot: w.f.dir.path,
      stateWorktree: stateWorktreePath(w.f.dir.path),
    };

    await heldBy(() =>
      append(w.f.store, [
        eventBuilders['pull_request.reviews_read']({
          batchId: '12-1',
          pullRequest: url(),
          reviews: [{ id: 81, by: 'ann', body: 'Name the flag.', comments: [] }],
        }),
      ]),
    );
    staysAsDraft();
  });
});

describe('the setting changes while a pull request waits for a verdict', () => {
  const w = verdictBrewery();
  const lines = (): string => w.f.lines.join('\n');

  it('turned off, the pull request is briefed again and marked ready as before', async () => {
    await w.serve();
    assert.equal(w.draft(), true, lines());

    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    await w.serve();
    await w.serve();

    assert.equal(w.draft(), false, lines());
    assert.match(w.comments().join('\n'), /\*\*Ready to merge\.\*\*/);
    assert.match(w.status(), /is ready to merge/);
    assert.ok(w.labels().includes(AWAITING_MERGE), `${w.labels()}`);
  });

  it('turned off, a head pushed by hand that still waits takes its verdict', async () => {
    await w.serve({}, { base: true });
    w.checks = 'pending';
    w.pushByHand();
    w.moveBase();
    await w.serve({}, { base: true });

    w.f.setup = webSetup(w.f.dir.path, { barkeeperDecidesReady: false });
    w.fields = { barkeeperDecidesReady: false };
    const given = await w.ready({ head: handHead, reviewed: 'the hand-made fix' });
    assert.equal(given.exitCode, 0, given.stderr);
    await w.serve({}, { base: true });
    assert.equal(w.draft(), true, lines());

    w.checks = 'passed';
    await w.serve({}, { base: true });
    assert.equal(w.draft(), false, lines());
  });

  it('turned off, a verdict is still refused on a head the batch pushed', async () => {
    await w.serve();
    w.fields = { barkeeperDecidesReady: false };
    webCliConfig(w.fields);
    const given = await w.ready();
    assert.notEqual(given.exitCode, 0);
    assert.match(given.stderr, /barkeeperDecidesReady/);
  });
});
