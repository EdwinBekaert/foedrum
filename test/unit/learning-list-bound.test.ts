// How much of a proposal's evidence an option of a learning list shows: the proposal
// whole, then the first five distinct sources it cites, one evidence part each, then `and <k> more
// sources`; each handover line of a part is cut at 160 characters before it is quoted, ending in
// `…`, as the lines of a finding are. A source cited twice is one source. Folded events; no process
// starts. The expected options are written out here, from the fixtures, never read back from the
// code under test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Receipt } from '../../src/schemas/events.ts';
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

describe('learningQuestion: how much evidence an option shows (ADR 1688)', () => {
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
    const option = optionOf(
      proposalOf('wide', text, numberedSources(50), { kind: 'guidance', scope }),
      store,
    );
    assert.equal(
      option,
      `1. guidance: ${text} (${scope}) evidence 1-1 gauge#1: "line 1" evidence 2-1 gauge#1: "line 2" evidence 3-1 gauge#1: "line 3" evidence 4-1 gauge#1: "line 4" evidence 5-1 gauge#1: "line 5" and 45 more sources`,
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

describe('learningQuestion: a source cited twice is shown once (ADR 1688)', () => {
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

describe('learningQuestion: a handover line of the evidence is cut at 160 characters (ADR 1688)', () => {
  // A line is cut before it is quoted, so every part still closes its quotes and no escape is split:
  // the line of 161 characters or more keeps its first 159 and an ellipsis, inside its quotes.
  const prefix = 'evidence 1-1 gauge#1:';

  const optionOfLines = (handover: string[], more: { receipt?: Receipt } = {}): string =>
    optionOf(
      proposalOf('cut', 'A stub throws not implemented', [cite('1-1')]),
      storeOf([{ batch: '1-1', handover, ...more }]),
    );

  it('cuts a line of 161 characters to 159 and an ellipsis, with its closing quote', () => {
    assert.equal(optionOfLines(['y'.repeat(161)]), `${HEAD} ${prefix} "${'y'.repeat(159)}…"`);
  });

  it('keeps a line of exactly 160 characters whole', () => {
    assert.equal(optionOfLines(['y'.repeat(160)]), `${HEAD} ${prefix} "${'y'.repeat(160)}"`);
  });

  it('cuts a line before its quotes are escaped, so no escape is cut in two', () => {
    // 175 `y` then a quote: quoted first, the cut would fall inside the escape `\"`.
    assert.equal(
      optionOfLines([`${'y'.repeat(175)}"z`]),
      `${HEAD} ${prefix} "${'y'.repeat(159)}…"`,
    );
  });

  it('escapes a quote that the cut keeps as the last character of the line, and closes the quotes', () => {
    assert.equal(
      optionOfLines([`${'y'.repeat(158)}"zzzz`]),
      `${HEAD} ${prefix} "${'y'.repeat(158)}\\"…"`,
    );
  });

  it('cuts each handover line of a source on its own', () => {
    const cut = (letter: string) => `"${letter.repeat(159)}…"`;
    assert.equal(
      optionOfLines(['a'.repeat(300), 'b'.repeat(300), 'c'.repeat(300)]),
      `${HEAD} ${prefix} ${cut('a')} ${cut('b')} ${cut('c')}`,
    );
  });

  it('cuts a line by characters, so an emoji is never split', () => {
    assert.equal(optionOfLines(['😀'.repeat(161)]), `${HEAD} ${prefix} "${'😀'.repeat(159)}…"`);
  });

  it('keeps the receipt counts of a source whole after its cut line', () => {
    const receipt: Receipt = {
      complete: true,
      turns: 2,
      edits: 0,
      toolErrors: [{ tool: 'Read', count: 1, prefixes: [] }],
      denied: [],
    };
    assert.equal(
      optionOfLines(['y'.repeat(300)], { receipt }),
      `${HEAD} ${prefix} "${'y'.repeat(159)}…" (2 turns, 1 tool error)`,
    );
  });

  it('cuts each of the five parts of a proposal of fifty sources, and still says how many more', () => {
    const store = storeOf(numberedRuns(50, 'x'.repeat(400)));
    const option = optionOf(
      proposalOf('cut', 'A stub throws not implemented', numberedSources(50)),
      store,
    );
    const part = (n: number) => `evidence ${n}-1 gauge#1: "${'x'.repeat(159)}…"`;
    assert.equal(option, `${HEAD} ${[1, 2, 3, 4, 5].map(part).join(' ')} and 45 more sources`);
    assert.doesNotMatch(option, /[\r\n]/);
  });
});
