// The stop of a mixed change reads the answers recorded on the step the action is asked about
// (ADR 1896): a step the batch has no record of has no answers, so the batch asks again.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { CORRECTNESS } from '../helpers/text-comparison.ts';

describe('the openPullRequest action: the answers of a step', () => {
  it('finds no answer on a step the batch never ran, and asks the questions again', async () => {
    const actions = pullRequestActions({
      brewery: 'acme/brewery',
      repositories: [
        {
          repo: 'acme/api',
          base: 'main',
          push: fakeBranchPush({ touchedFiles: async () => [CORRECTNESS, 'src/engine/route.ts'] }),
        },
      ],
      host: {
        find: async () => [],
        open: async () => 'https://github.com/acme/api/pull/9',
        body: async () => '',
        update: async () => {},
      },
      orderTitle: async () => 'Improve the lenses and the router',
      visibility: () => 'public',
      evaluation: { run: async () => ({ issue: 31 }), open: async () => true },
    });
    const [scan] = actions.due(brewingToOpen(), OPENING_ACTION);
    assert.ok(scan !== undefined, 'the change is scanned first');
    const encoded = effectKey.encode(scan);
    const scanned = eventBuilders['effect.applied']({
      key: encoded,
      result: await actions.target.apply(encoded),
    });
    const stopped = actions.ending(brewingToOpen(scanned), OPENING_ACTION);
    assert.ok(stopped.kind === 'needs_input', JSON.stringify(stopped));
    const answered = eventBuilders['input.received']({
      batchId: OPENING_ACTION.batchId,
      stepId: OPENING_ACTION.stepId,
      answers: stopped.questions.map(({ q }) => ({ q, answer: 'no' })),
    });
    const state = brewingToOpen(scanned, answered);
    // On its own step the answer is read: nothing is asked, the push is what is left.
    assert.notEqual(actions.ending(state, OPENING_ACTION).kind, 'needs_input');
    const unknown = { ...OPENING_ACTION, stepId: 'no-such-step' };
    assert.deepEqual(actions.ending(state, unknown), stopped);
  });
});
