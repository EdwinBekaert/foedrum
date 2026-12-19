// A dismissal answers one survivor: a place holding two survivors that has fewer dismissals than
// survivors does not say which one is equivalent, so the next Brett attempt tests both (#1965).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { dismissedSurvivorsBefore } from '../../src/engine/mutant-rounds.ts';
import {
  answering,
  dismissalAt,
  dismissalRounds,
  survivorAt,
} from '../helpers/dismissal-rounds.ts';
import { eventBuilders } from '../helpers/events.ts';
import { deadlineAt, orderedEvents } from '../helpers/rewind-events.ts';

const next = { batchId: '12-1', stepId: 'mutants', attempt: 2 };

/** The replacements of the survivors the attempt after the round that dismissed `given` keeps. */
const kept = (given: ReturnType<typeof dismissalAt>[]) => {
  const state = fold([
    ...orderedEvents,
    ...dismissalRounds(
      [survivorAt(1, 'a - b'), survivorAt(1, 'a * b'), survivorAt(7)],
      answering(...given),
    ),
    eventBuilders['step.scheduled']({ ...next, deadlineAt }),
    eventBuilders['step.started'](next),
  ]);
  return dismissedSurvivorsBefore(state, next).map(({ replacement, why }) => [replacement, why]);
};

describe('dismissedSurvivorsBefore for survivors on one line', () => {
  it('keeps none of the two on a line that has one dismissal, and the one alone on its line', () => {
    assert.deepStrictEqual(kept([dismissalAt(1), dismissalAt(7)]), [
      ['replacement at 7', 'line 7 gives the same sum'],
    ]);
  });

  it('keeps both of the two on a line that has a dismissal each, with the dismissals in turn', () => {
    const second = { ...dismissalAt(1), why: 'the second gives the same product' };
    assert.deepStrictEqual(kept([dismissalAt(1), second, dismissalAt(7)]), [
      ['a - b', 'line 1 gives the same sum'],
      ['a * b', 'the second gives the same product'],
      ['replacement at 7', 'line 7 gives the same sum'],
    ]);
  });
});
