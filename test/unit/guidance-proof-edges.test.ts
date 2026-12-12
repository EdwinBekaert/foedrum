// The edges of the proof of a guidance change (ADR 1455) that its other tests leave out: which
// attempts count as the Innkeeper's, and the proofs that tell nothing of what the Innkeeper suggests
// now. Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import {
  innkeeperSources,
  learningQuestion,
  withProofMarks,
} from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, proofChosenEvent } from '../helpers/events.ts';
import { innkeeperAsked, innkeeperEvents } from '../helpers/innkeeper-store.ts';
import { cite, proposalOf } from '../helpers/learning-store.ts';
import {
  at,
  listEvents,
  PROVE,
  roundProofs,
  SOURCE,
  sourceEvents,
} from '../helpers/proof-store.ts';

const ID = 'say-when-the-order-is-wide';
const INNKEEP = cite('7-1', 'innkeep');

describe('innkeeperSources: an attempt is the Innkeeper when its step chooses the recipe (ADR 1455)', () => {
  it('asks which step of which recipe chooses, and finds the attempt when it does', () => {
    const asked: [string, string][] = [];
    const state = fold(innkeeperEvents('7-1'));
    const found = innkeeperSources(state, [INNKEEP], (recipe, step) => {
      asked.push([recipe, step]);
      return true;
    });
    assert.deepEqual(found, [INNKEEP]);
    assert.deepEqual(asked, [['mash-in', 'innkeep']]);
  });

  it('leaves out an attempt that asked a question in a step that does not choose the recipe', () => {
    const asked: string[] = [];
    const state = fold(innkeeperEvents('7-1'));
    const found = innkeeperSources(state, [INNKEEP], (recipe) => {
      asked.push(recipe);
      return false;
    });
    assert.deepEqual(found, []);
    assert.ok(asked.length > 0 && asked.every((recipe) => recipe === 'mash-in'), asked.join());
  });

  it('leaves out an attempt of a batch that has no recipe, whatever its step', () => {
    const state = fold(innkeeperEvents('7-1', null));
    assert.deepEqual(
      innkeeperSources(state, [INNKEEP], () => true),
      [],
    );
  });
});

describe('learningQuestion: a proof that tells nothing of the Innkeeper marks nothing (ADR 1455)', () => {
  const change = proposalOf(ID, 'Say when the order is wide', [INNKEEP], {
    kind: 'guidance',
    recipe: 'deep-brew',
    field: 'bestUsed',
  });

  /** The prove attempt of `source`, which ended as the Innkeeper does (a question) or as `succeeded`. */
  const proving = (source: typeof SOURCE, asks: boolean): Event[] => [
    eventBuilders['step.scheduled']({ ...PROVE, deadlineAt: at }),
    proofChosenEvent({ ...PROVE, proposal: ID, source }),
    eventBuilders['step.started']({ ...PROVE, at }),
    eventBuilders['step.finished']({
      ...PROVE,
      at,
      ...(asks ? { outcome: { kind: 'needs_input', questions: [innkeeperAsked('nip')] } } : {}),
    }),
  ];

  const optionOf = (events: readonly Event[]): string => {
    const state = fold([...events]);
    const [option] = withProofMarks(
      learningQuestion([change], [], state),
      state,
      roundProofs(state),
      2,
    ).options;
    return option ?? '';
  };

  it('marks nothing when the proof ended with no question, so it suggests nothing', () => {
    const option = optionOf([
      ...innkeeperEvents('7-1'),
      ...listEvents(),
      ...proving(INNKEEP, false),
    ]);
    assert.match(option, /^1\. guidance: Say when the order is wide/);
    assert.doesNotMatch(option, /proof/);
  });

  it('marks nothing when the attempt the proof ran again asked no question to compare with', () => {
    const events = [
      ...innkeeperEvents('7-1'),
      ...sourceEvents(),
      ...listEvents(),
      ...proving(SOURCE, true),
    ];
    assert.doesNotMatch(optionOf(events), /proof/);
  });

  it('marks nothing when the attempt the proof ran again is not in the store', () => {
    const events = [
      ...innkeeperEvents('7-1'),
      ...listEvents(),
      ...proving(cite('9-9', 'innkeep'), true),
    ];
    assert.doesNotMatch(optionOf(events), /proof/);
  });
});
