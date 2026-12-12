// What the mark of a rule's proof does with a store that leaves out what it compares (ADR 1192h):
// a proof that handed nothing over, and a source that recorded no digests.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion, withProofMarks } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import {
  listEvents,
  proofEvents,
  RULE,
  roundProofs,
  SOURCE,
  sourceEvents,
} from '../helpers/proof-store.ts';

const optionOf = (events: Event[]): string => {
  const state = fold(events);
  const question = learningQuestion(
    [proposalOf(RULE, 'A poll needs a deadline', [SOURCE])],
    [],
    state,
  );
  return withProofMarks(question, state, roundProofs(state), 2).options[0] ?? '';
};

describe('learningQuestion: the mark of a proof beside a store that is not whole (ADR 1192h)', () => {
  it('marks the rule mistake gone by a proof that handed nothing over', () => {
    const option = optionOf([
      ...sourceEvents(),
      ...listEvents(),
      ...proofEvents(1, { handover: undefined }),
    ]);
    assert.match(option, /proof: mistake gone$/);
  });

  it('names no input of a proof whose source recorded no digests, and still marks it', () => {
    const option = optionOf([
      ...sourceEvents(),
      ...sourceEvents({ read: false }, { batch: '2-1', issue: 2 }),
      ...listEvents(),
      ...proofEvents(1, { source: cite('2-1', 'taste') }),
    ]);
    assert.match(option, /proof: mistake gone$/);
  });
});
