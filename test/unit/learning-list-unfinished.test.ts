// The count of `and <k> more sources` in an option of a learning list: <k> is the distinct
// sources the proposal cites minus the sources the option shows, so a source with no finished
// attempt (one that never ended, or that the store does not hold) is counted, not dropped; one more
// reads `and 1 more source`. The sources shown are the first five that have evidence. Folded events;
// no process starts. The expected options are written out from the fixtures.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import {
  cite,
  numberedRuns,
  numberedSources,
  proposalOf,
  RULE_PLACE_SHOWN,
  storeOf,
  WHY_SHOWN,
} from '../helpers/learning-store.ts';

const HEAD = `1. rule: A stub throws not implemented (${RULE_PLACE_SHOWN}) ${WHY_SHOWN}`;

/** The one option of a list of the one proposal that cites `sources`, with the evidence of `store`. */
const optionOf = (
  sources: ReturnType<typeof numberedSources>,
  store?: ReturnType<typeof storeOf>,
): string => {
  const { options } = learningQuestion(
    [proposalOf('one', 'A stub throws not implemented', sources)],
    [],
    store,
  );
  assert.equal(options.length, 2, options.join('\n'));
  return options[0] ?? '';
};

const part = (n: number) => `evidence ${n}-1 gauge#1: "line ${n}"`;

describe('learningQuestion: the sources an option counts as more (ADR 1688)', () => {
  it('counts the sources of fifty cited that never finished, with forty finished', () => {
    const runs = [
      ...numberedRuns(40),
      ...numberedRuns(50)
        .slice(40)
        .map((run) => ({ ...run, unfinished: true })),
    ];
    assert.equal(
      optionOf(numberedSources(50), storeOf(runs)),
      `${HEAD} ${[1, 2, 3, 4, 5].map(part).join(' ')} and 45 more sources`,
    );
  });

  it('counts a source before the five shown that never finished, and shows the next five', () => {
    const runs = numberedRuns(7).map((run) => ({ ...run, unfinished: run.batch === '1-1' }));
    assert.equal(
      optionOf(numberedSources(7), storeOf(runs)),
      `${HEAD} ${[2, 3, 4, 5, 6].map(part).join(' ')} and 2 more sources`,
    );
  });

  it('counts a source the store does not hold', () => {
    assert.equal(
      optionOf([...numberedSources(6), cite('9-9')], storeOf(numberedRuns(6))),
      `${HEAD} ${[1, 2, 3, 4, 5].map(part).join(' ')} and 2 more sources`,
    );
  });

  it('says one more source in the singular', () => {
    assert.equal(
      optionOf(numberedSources(6), storeOf(numberedRuns(6))),
      `${HEAD} ${[1, 2, 3, 4, 5].map(part).join(' ')} and 1 more source`,
    );
  });

  it('counts a source that a proposal cites twice, and never finished, once', () => {
    assert.equal(
      optionOf([cite('1-1'), cite('9-9'), cite('9-9')], storeOf(numberedRuns(1))),
      `${HEAD} ${part(1)} and 1 more source`,
    );
  });

  it('says one more source for a proposal whose only source never finished', () => {
    const runs = numberedRuns(1).map((run) => ({ ...run, unfinished: true }));
    assert.equal(optionOf([cite('1-1')], storeOf(runs)), `${HEAD} and 1 more source`);
  });

  it('says how many more of sources that all never finished', () => {
    const runs = numberedRuns(3).map((run) => ({ ...run, unfinished: true }));
    assert.equal(optionOf(numberedSources(3), storeOf(runs)), `${HEAD} and 3 more sources`);
  });
});

describe('learningQuestion: an option of a list given no store (ADR 1688)', () => {
  it('shows no evidence and counts no more sources, however many the proposal cites', () => {
    assert.equal(optionOf(numberedSources(50)), HEAD);
  });
});
