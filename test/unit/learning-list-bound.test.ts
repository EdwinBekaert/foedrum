// How much of a proposal's evidence an option of a learning list shows (ADR 0908f): the proposal
// whole, then the first five distinct sources it cites, one evidence part each, then `and <k> more
// sources`; a part is cut at 200 characters, ending in `…`, as the lines of a finding are. A source
// cited twice is one source. Folded events; no process starts. The expected options are written
// out here, from the fixtures, never read back from the code under test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import {
  cite,
  numberedRuns,
  numberedSources,
  proposalOf,
  storeOf,
} from '../helpers/learning-store.ts';

const HEAD = '1. rule: A stub throws not implemented (src/engine)';

/** The one option of a list of the one proposal `proposal`, with the evidence of `store`. */
const optionOf = (
  proposal: ReturnType<typeof proposalOf>,
  store: ReturnType<typeof storeOf>,
): string => {
  const { options } = learningQuestion([proposal], [], store);
  assert.equal(options.length, 2, options.join('\n'));
  assert.equal(options[1], 'none');
  return options[0] ?? '';
};

describe('learningQuestion: how much evidence an option shows (ADR 0908f)', () => {
  const store = storeOf(numberedRuns(50));

  it('shows the first five sources of a proposal that cites fifty, then how many more', () => {
    const option = optionOf(
      proposalOf('wide', 'A stub throws not implemented', numberedSources(50)),
      store,
    );
    assert.equal(
      option,
      `${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5" and 45 more sources`,
    );
  });

  it('shows the first five sources of one that cites seven, and says two more', () => {
    const option = optionOf(
      proposalOf('wide', 'A stub throws not implemented', numberedSources(7)),
      store,
    );
    assert.equal(
      option,
      `${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5" and 2 more sources`,
    );
  });

  it('shows the sources in the order the proposal cites them, not the order of the store', () => {
    const option = optionOf(
      proposalOf('wide', 'A stub throws not implemented', [
        cite('9-1'),
        cite('8-1'),
        cite('7-1'),
        cite('6-1'),
        cite('5-1'),
        cite('4-1'),
        cite('3-1'),
      ]),
      store,
    );
    assert.equal(
      option,
      `${HEAD} evidence 9-1 gauge#1: "line 9" evidence 8-1 gauge#1: "line 8" evidence 7-1 gauge#1: "line 7" evidence 6-1 gauge#1: "line 6" evidence 5-1 gauge#1: "line 5" and 2 more sources`,
    );
  });

  it('keeps the text and the scope of a proposal whole, before its five sources', () => {
    const text = 'T'.repeat(300);
    const scope = 'S'.repeat(300);
    const option = optionOf(proposalOf('wide', text, numberedSources(50), { scope }), store);
    assert.equal(
      option,
      `1. rule: ${text} (${scope}) evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5" and 45 more sources`,
    );
  });

  it('bounds the option of each proposal of a list on its own', () => {
    const { options } = learningQuestion(
      [
        proposalOf('first', 'A stub throws not implemented', numberedSources(50)),
        proposalOf('second', 'A poll names its deadline', numberedSources(6).slice(1), {
          kind: 'guidance',
          scope: 'recipes',
        }),
      ],
      [],
      store,
    );
    assert.equal(options.length, 3);
    assert.ok(
      options[0]?.endsWith('evidence 5-1 gauge#1: "line 5" and 45 more sources'),
      options[0],
    );
    assert.equal(
      options[1],
      '2. guidance: A poll names its deadline (recipes) evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5" evidence 6-1 gauge#1: "line 6"',
    );
    assert.equal(options[2], 'none');
  });

  it('shows all five sources of a proposal that cites five, and no count of more', () => {
    const option = optionOf(
      proposalOf('wide', 'A stub throws not implemented', numberedSources(5)),
      store,
    );
    assert.equal(
      option,
      `${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5"`,
    );
  });
});

describe('learningQuestion: a source cited twice is shown once (ADR 0908f)', () => {
  const store = storeOf(numberedRuns(9));

  it('shows the evidence of a source once, where the proposal first cites it', () => {
    const option = optionOf(
      proposalOf('twice', 'A stub throws not implemented', [cite('1-1'), cite('2-1'), cite('1-1')]),
      store,
    );
    assert.equal(option, `${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2"`);
  });

  it('shows the evidence of a proposal that cites one source twice in a row once', () => {
    const option = optionOf(
      proposalOf('twice', 'A stub throws not implemented', [cite('1-1'), cite('1-1')]),
      store,
    );
    assert.equal(option, `${HEAD} evidence 1-1 gauge#1: "line 1"`);
  });

  it('counts a source cited twice once toward the five it shows and the sources it says more of', () => {
    const option = optionOf(
      proposalOf('twice', 'A stub throws not implemented', [
        cite('1-1'),
        cite('1-1'),
        cite('2-1'),
        cite('3-1'),
        cite('2-1'),
        cite('4-1'),
        cite('5-1'),
        cite('6-1'),
        cite('7-1'),
        cite('7-1'),
      ]),
      store,
    );
    assert.equal(
      option,
      `${HEAD} evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5" and 2 more sources`,
    );
  });

  it('shows sources that differ only in their attempt, their step or their batch each as its own', () => {
    const runs = storeOf([
      { batch: '1-1', step: 'gauge', attempt: 1, handover: ['gauge one'] },
      { batch: '1-1', step: 'gauge', attempt: 2, handover: ['gauge two'] },
      { batch: '1-1', step: 'tidy', attempt: 1, handover: ['tidy one'] },
      { batch: '2-1', step: 'gauge', attempt: 1, handover: ['other batch'] },
    ]);
    const option = optionOf(
      proposalOf('four', 'A stub throws not implemented', [
        cite('1-1', 'gauge', 1),
        cite('1-1', 'gauge', 2),
        cite('1-1', 'tidy', 1),
        cite('2-1', 'gauge', 1),
      ]),
      runs,
    );
    assert.equal(
      option,
      `${HEAD} evidence 1-1 gauge#1: "gauge one" evidence 1-1 gauge#2: "gauge two" evidence 1-1 tidy#1: "tidy one" evidence 2-1 gauge#1: "other batch"`,
    );
  });
});

describe('learningQuestion: a part of the evidence is cut at 200 characters (ADR 0908f)', () => {
  // The part of source 1-1 is `evidence 1-1 gauge#1: "`, the line and a closing quote: 23 characters
  // before the line, so a line of 176 characters ends the part at the 200th and one of 177 is cut.
  const prefix = 'evidence 1-1 gauge#1: "';

  it('cuts a part of 201 characters to 199 and an ellipsis, with no closing quote', () => {
    const store = storeOf([{ batch: '1-1', handover: ['y'.repeat(177)] }]);
    const option = optionOf(
      proposalOf('cut', 'A stub throws not implemented', [cite('1-1')]),
      store,
    );
    assert.equal(option, `${HEAD} ${prefix}${'y'.repeat(176)}…`);
  });

  it('cuts each of the five parts of a proposal of fifty sources, and still says how many more', () => {
    const store = storeOf(numberedRuns(50, 'x'.repeat(400)));
    const option = optionOf(
      proposalOf('cut', 'A stub throws not implemented', numberedSources(50)),
      store,
    );
    const part = (n: number) => `evidence ${n}-1 gauge#1: "${'x'.repeat(176)}…`;
    assert.equal(option, `${HEAD} ${[1, 2, 3, 4, 5].map(part).join(' ')} and 45 more sources`);
    assert.doesNotMatch(option, /[\r\n]/);
  });

  it('keeps a part of exactly 200 characters whole, with its closing quote', () => {
    const store = storeOf([{ batch: '1-1', handover: ['y'.repeat(176)] }]);
    const option = optionOf(
      proposalOf('whole', 'A stub throws not implemented', [cite('1-1')]),
      store,
    );
    assert.equal(option, `${HEAD} ${prefix}${'y'.repeat(176)}"`);
  });

  it('cuts the part of a source of several handover lines as one, not each line', () => {
    const store = storeOf([
      { batch: '1-1', handover: ['a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100)] },
    ]);
    const option = optionOf(
      proposalOf('cut', 'A stub throws not implemented', [cite('1-1')]),
      store,
    );
    // 23 characters of prefix, 100 of `a`, the closing quote, a space and the opening quote: 126;
    // 73 of `b` make 199, and the ellipsis the 200th.
    assert.equal(option, `${HEAD} ${prefix}${'a'.repeat(100)}" "${'b'.repeat(73)}…`);
  });
});
