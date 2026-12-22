// The layer named for a rule that a resumed session dismissed a finding on. Folded events; no
// process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import {
  failedBrewerAttempt,
  retriedAttempt,
  scheduledAttempt,
  startedInSession,
  succeededWithOutput,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';

describe('a learnings input: the layer of a rule a resumed attempt dismissed', () => {
  it("names the repository of the session's worktree, over the Brewery", () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'stout', reason: 'label' }),
      scheduledAttempt('gauge', 1),
      startedInSession('gauge', 1, 's1', 'c0ffee0'.padEnd(40, '0')),
      failedBrewerAttempt('gauge', 1),
      retriedAttempt('gauge', 2),
      startedInSession('gauge', 2, 's1'),
      succeededWithOutput('gauge', 2, 'd00d'.padEnd(40, '0'), {
        status: 'done',
        summary: 'Done',
        assumptions: [],
        dispositions: [{ disposition: 'dismissed', why: 'poll-rule does not apply' }],
      }),
    ]);
    const rules = ['brewery', 'acme/api'].map((layer) => ({
      layer,
      rule: { id: 'poll-rule' },
      body: 'Poll with a clock.',
    })) as unknown as Parameters<typeof learningsInput>[1];

    const { text } = learningsInput(state, rules);

    assert.ok(text.includes('dismissed a finding on rule poll-rule of acme/api:'), text);
  });
});
