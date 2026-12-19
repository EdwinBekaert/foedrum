// Red reads the dismissals of every round of the chain the mutant step's findings route started, as
// the next Brett attempt does: a round red sent back after refusing one that dismissed need not
// repeat the dismissal. A survivor is dismissed one dismissal each, not every survivor at its line
// by one (#1965).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dismissedSurvivorsSentBack } from '../../src/checks/step-commits.ts';
import {
  answering,
  dismissalAt,
  dismissalRounds,
  survivorAt,
} from '../helpers/dismissal-rounds.ts';
import { batchOf } from '../helpers/rewind-events.ts';

const dismissed = (
  survivors: ReturnType<typeof survivorAt>[],
  first: ReturnType<typeof dismissalAt>[],
  second?: ReturnType<typeof dismissalAt>[],
) =>
  dismissedSurvivorsSentBack(
    batchOf(dismissalRounds(survivors, answering(...first), second && answering(...second))),
    'gauge',
    'red',
  );

describe('dismissedSurvivorsSentBack over the rounds red refused', () => {
  it('holds when the round red refused dismissed every survivor and the round red sent back repeats none', () => {
    assert.equal(
      dismissed([survivorAt(1), survivorAt(7)], [dismissalAt(1), dismissalAt(7)], []),
      true,
    );
  });

  it('holds when the two rounds of the chain dismiss one survivor each', () => {
    assert.equal(
      dismissed([survivorAt(1), survivorAt(7)], [dismissalAt(1)], [dismissalAt(7)]),
      true,
    );
  });

  it('does not hold when the chain leaves a survivor undismissed', () => {
    assert.equal(dismissed([survivorAt(1), survivorAt(7)], [dismissalAt(1)], []), false);
  });

  it('holds for a round no refusal came before, as before', () => {
    assert.equal(dismissed([survivorAt(1)], [dismissalAt(1)]), true);
  });
});

describe('dismissedSurvivorsSentBack for survivors on one line', () => {
  const two = [survivorAt(1, 'a - b'), survivorAt(1, 'a * b')];

  it('does not hold when one dismissal is all the line has for two survivors', () => {
    assert.equal(dismissed(two, [dismissalAt(1)]), false);
  });

  it('holds when each of the two survivors has a dismissal', () => {
    assert.equal(dismissed(two, [dismissalAt(1), dismissalAt(1)]), true);
  });

  // The round red sent back repeats the one dismissal the round it refused made: no round said the
  // second survivor is equivalent, so red refuses it again (#1992).
  it('does not hold when the round red sent back repeats the one dismissal of the round it refused', () => {
    assert.equal(dismissed(two, [dismissalAt(1)], [dismissalAt(1)]), false);
  });
});
