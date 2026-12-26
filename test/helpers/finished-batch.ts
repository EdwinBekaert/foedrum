// A batch whose plan step ran one attempt and ended as a test says, through the command layer and a
// store in memory: the events it recorded and the batch they fold to.

import assert from 'node:assert/strict';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command, Ending } from '../../src/engine/decide.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';

const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 2 }),
});

export interface FinishedBatch {
  /** The `step.finished` the end recorded. */
  finished: Extract<Event, { type: 'step.finished' }>;
  /** Every event of the batch, in order. */
  events: Event[];
  batch: Batch;
}

/**
 * Batch `b1` of issue 1, its plan step started in a session and a worktree and finished with
 * `ending`; `session` is what the runner reported of it, which the finish carries as the driver's.
 */
export const finishedBatch = (ending: Ending, session?: AttemptEnd['session']): FinishedBatch => {
  const store = openSqliteEventStore(':memory:');
  try {
    const log = createCommandLog({ store, recipes });
    const now = new Date('2026-10-26T12:00:00.000Z');
    const accept = (command: Command): void => {
      const decision = log.issue(command, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    accept({ kind: 'order', batchId: 'b1', order: { issue: 1 } });
    accept({ kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' });
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: now.toISOString(),
        batchId: 'b1',
        stepId: 'plan',
        attempt: 1,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-708677289500',
          agent: 'claude_sub',
          worktree: 'work/b1/plan/1',
        },
        worktree: {
          repo: 'acme/api',
          path: 'work/b1/plan/1',
          branch: 'foedrum/1/plan/1',
          commit: 'c'.repeat(40),
        },
      }),
    });
    const claude = session && { version: session.claudeVersion, model: session.model };
    accept({
      kind: 'finish',
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      ending,
      ...(claude === undefined ? {} : { claude }),
    });
    const events = store.eventsAfter(0).map(({ event }) => event);
    const finished = events.find(
      (event): event is Extract<Event, { type: 'step.finished' }> => event.type === 'step.finished',
    );
    const batch = log.state().batches.get('b1');
    assert.ok(finished !== undefined && batch !== undefined);
    return { finished, events, batch };
  } finally {
    store.close();
  }
};
