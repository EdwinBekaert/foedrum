// Which Taught kinds are a sign of a wrong recipe (ADR 0908e): each kind has its own answer.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Taught } from '../../src/engine/fold.ts';
import { isSign } from '../../src/engine/learnings.ts';

const taughtOf: Record<Taught['kind'], Taught> = {
  'not-suggested': {
    kind: 'not-suggested',
    stepId: 'pick',
    recipe: 'stout',
    suggested: 'porter',
    questions: [],
  },
  'recipe-command': { kind: 'recipe-command', recipe: 'stout', was: 'porter' },
  'rounds-out': { kind: 'rounds-out', stepId: 'taste', open: [] },
  list: { kind: 'list', stepId: 'crop', proposals: [], lessons: [], accepted: [], answeredAt: 1 },
};

describe('isSign: the kinds of what a batch was taught', () => {
  it('is a sign for a recipe a person chose against the suggestion, a recipe command and a findings route out of rounds', () => {
    assert.equal(isSign(taughtOf['not-suggested']), true);
    assert.equal(isSign(taughtOf['recipe-command']), true);
    assert.equal(isSign(taughtOf['rounds-out']), true);
  });

  it('is no sign for an answered list', () => {
    assert.equal(isSign(taughtOf.list), false);
  });
});
