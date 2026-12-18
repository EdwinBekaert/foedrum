// What the stop of a guest brief says in the status comment, and that it is no verdict on the work
// of the step it ended at: the fold leaves an earlier stop's resolution unjudged.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = 'web-12';
const at = '2026-11-17T12:00:00.000Z';
const remindAt = '2026-11-19T12:00:00.000Z';

const start: Event[] = [
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: 12, repo: 'acme/web' },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId, recipe: 'guest', reason: 'label' }),
];
const briefStop = eventBuilders['batch.stuck']({
  batchId,
  reason: { kind: 'guest_brief', stepId: 'taste' },
  options: ['answer', 'cancel'],
  remindAt,
  at,
});

describe('the stop of a guest brief', () => {
  it('names post and stop in the Next: line of the status comment', () => {
    const batch = fold([...start, briefStop]).batches.get(batchId);
    assert.ok(batch);
    const next = renderStatus(batch)
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.equal(
      next,
      'Next: answer with `foedrum answer 12 post` to comment the brief on the pull request, or `foedrum answer 12 stop` to end the batch and post nothing.',
    );
  });

  it('leaves the resolution of an earlier stop at the same step unjudged', () => {
    const blocked = eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'blocked', stepId: 'taste', blockerKind: 'divergence', summary: 'a' },
      options: ['retry', 'cancel'],
      remindAt,
      at,
    });
    const retried = eventBuilders['batch.resumed']({
      batchId,
      by: 'ada',
      via: 'terminal',
      action: 'retry',
    });
    const batch = fold([...start, blocked, retried, briefStop]).batches.get(batchId);
    const [first, second] = batch?.stops ?? [];
    assert.equal(first?.resolution?.command, 'retry');
    assert.equal(first?.resolution?.worked, undefined);
    assert.equal(second?.fingerprint, 'guest_brief:taste');
  });
});
