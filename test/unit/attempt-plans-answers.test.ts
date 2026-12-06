// The limits createAttemptPlans gives the runner for a round sent back from the open pull request
// (#1177, ADR 0432): the dispositions that answer one of its findings with no commit, which the
// runner reads to settle a `done`. A failing-check round gets `not-this-changes` alone, a review's
// round `dismissed` and `pre-existing`, and a round with no findings route none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  answeredRound,
  checksRoute,
  doneWith,
  reviewRoundEvents,
} from '../helpers/answered-round.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { claudeModels } from '../helpers/models.ts';
import { checksFinished, firstHead, openedOnTap } from '../helpers/open-pull-request.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/ale.jsonc',
      text: recipeText(
        'ale',
        [brewerStep('plan', 'brewmaster'), { action: 'openPullRequest' }],
        { testFirst: false },
      ),
    },
  ],
  brewers: [{ path: 'brewers/brewmaster.md', text: brewerText('brewmaster') }],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

/** The limits of attempt 2 of `plan` in the batch `events` fold to. */
const limitsOf = (events: readonly Event[]) =>
  createAttemptPlans({
    state: () => fold([...events]),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => repo,
    sandbox: false,
    workRoot: '/root',
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => 'Add a --json flag.',
    orderComments: async () => [],
    files: { read: () => ({ kind: 'text', text: '' }), makeFolder: () => undefined },
    random: () => Buffer.alloc(32),
  }).limits({ batchId: 'b1', stepId: 'plan', attempt: 2 });

describe('createAttemptPlans: the answers of a round sent back from the pull request (ADR 0432)', () => {
  it('gives a round sent back for its failing checks not-this-changes alone', () => {
    const limits = limitsOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), doneWith([]), firstHead, 2, false),
    ]);
    assert.deepEqual(limits.findingsRoute, { from: 'open-pull-request', findings: [{}] });
    assert.deepEqual(limits.answers, ['not-this-changes']);
  });

  it('gives a round sent back for a review dismissed and pre-existing', () => {
    const limits = limitsOf(reviewRoundEvents([], false));
    assert.equal(limits.findingsRoute?.findings.length, 3);
    assert.deepEqual(limits.answers, ['dismissed', 'pre-existing']);
  });

  it('gives a round with no findings route no answers', () => {
    const limits = limitsOf(openedOnTap());
    assert.equal(limits.findingsRoute, undefined);
    assert.equal('answers' in limits, false);
  });
});
