// The question of a step that chooses proposals, and a person's answer to it: the engine
// numbers the proposals once, and reads the answer as the numbers accepted. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningQuestion, readAccepted } from '../../src/engine/learning-list.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { Question } from '../../src/schemas/step-outcome.ts';
import { proposalOf, WHY_SHOWN } from '../helpers/learning-store.ts';

const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proposals: LearningProposal[] = [
  proposalOf('poll-needs-a-deadline', 'A poll names its deadline', [source], { recipe: 'nip' }),
  proposalOf(
    'say-when-the-order-is-wide',
    'Choose deep-brew for an order that changes a public interface',
    [source, { ...source, attempt: 2 }],
    { kind: 'guidance', recipe: 'deep-brew' },
  ),
  proposalOf('name-the-stub', 'A stub throws not implemented', [source], {
    recipe: 'nip',
    scope: { globs: ['test/**'] },
  }),
];

describe('learningQuestion: the numbered question of a list of proposals (ADR 0908a)', () => {
  it('is a question a step may end with, for one proposal as for several', () => {
    for (const count of [1, 2, 3]) {
      const read = Question.safeParse(learningQuestion(proposals.slice(0, count)));
      assert.ok(read.success, `${count} proposals: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  it('gives each proposal an option of one line, numbered from 1 in the order of the list, then none', () => {
    const { options } = learningQuestion(proposals);
    assert.equal(options.length, proposals.length + 1);
    for (const [at, proposal] of proposals.entries()) {
      const line = options[at] ?? '';
      assert.ok(line.startsWith(`${at + 1}. `), `option ${at + 1}: ${line}`);
      assert.doesNotMatch(line, /[\r\n]/);
      for (const shown of [proposal.kind, proposal.text]) {
        assert.ok(line.includes(shown), `option ${at + 1} shows "${shown}": ${line}`);
      }
    }
    assert.equal(options.at(-1), 'none');
  });

  it('shows the scope of a guidance change as the line it was written, in parentheses (regression test)', () => {
    const { options } = learningQuestion(proposals);
    assert.equal(
      options[1],
      '2. guidance: Choose deep-brew for an order that changes a public interface (recipes)',
    );
  });

  it('shows the repository and the globs of a rule in parentheses after its text', () => {
    const { options } = learningQuestion(proposals);
    assert.equal(
      options[0],
      `1. rule: A poll names its deadline (brewery: globs src/engine/**) ${WHY_SHOWN}`,
    );
    assert.equal(
      options[2],
      `3. rule: A stub throws not implemented (brewery: globs test/**) ${WHY_SHOWN}`,
    );
  });

  it('shows each glob of a rule, in order, separated by commas', () => {
    const rule = proposalOf('wide', 'A poll names its deadline', [source], {
      scope: { globs: ['src/engine/**', 'src/brewers/**'] },
    });
    assert.equal(
      learningQuestion([rule]).options[0],
      `1. rule: A poll names its deadline (brewery: globs src/engine/**, src/brewers/**) ${WHY_SHOWN}`,
    );
  });

  it('shows the language and the lens of a rule after its globs, each as one part of its scope', () => {
    const full = proposalOf('wide', 'A poll names its deadline', [source], {
      repo: 'EdwinBekaert/foedrum',
      scope: { globs: ['src/**'], language: 'typescript', lens: 'diff/security' },
    });
    assert.equal(
      learningQuestion([full]).options[0],
      `1. rule: A poll names its deadline (EdwinBekaert/foedrum: globs src/**; language typescript; lens diff/security) ${WHY_SHOWN}`,
    );
  });

  it('shows a rule that has only a language or only a lens by that part alone', () => {
    const scoped = (scope: Record<string, string>) =>
      proposalOf('wide', 'A poll names its deadline', [source], { scope });
    const { options } = learningQuestion([
      scoped({ language: 'python' }),
      scoped({ lens: 'security' }),
    ]);
    assert.equal(
      options[0],
      `1. rule: A poll names its deadline (brewery: language python) ${WHY_SHOWN}`,
    );
    assert.equal(
      options[1],
      `2. rule: A poll names its deadline (brewery: lens security) ${WHY_SHOWN}`,
    );
  });

  it('numbers the proposals by their place in the list, whatever their ids', () => {
    const [first = '', second = '', third = ''] = learningQuestion(
      [...proposals].reverse(),
    ).options;
    assert.ok(first.startsWith('1. ') && first.includes('A stub throws'), first);
    assert.ok(second.startsWith('2. ') && second.includes('deep-brew'), second);
    assert.ok(third.startsWith('3. ') && third.includes('A poll names'), third);
  });
});

describe('readAccepted: the numbers a person accepts (ADR 0908a)', () => {
  it('reads numbers separated by commas as the accepted numbers', () => {
    assert.deepEqual(readAccepted('1,3', 3), { accepted: [1, 3] });
  });

  it('reads one number', () => {
    assert.deepEqual(readAccepted('2', 3), { accepted: [2] });
  });

  it('reads none as no number accepted', () => {
    assert.deepEqual(readAccepted('none', 3), { accepted: [] });
  });

  it('reads the highest number there is a proposal for', () => {
    assert.deepEqual(readAccepted('3', 3), { accepted: [3] });
  });

  it('reads numbers of one, two and three digits when there are that many proposals', () => {
    assert.deepEqual(readAccepted('7,10,120', 120), { accepted: [7, 10, 120] });
  });

  const refused: [string, string, number][] = [
    ['a number past the last proposal', '4', 3],
    ['a number past the last proposal in a list', '1,4', 3],
    ['zero', '0', 3],
    ['a number given twice', '1,1', 3],
    ['a word', 'one', 3],
    ['numbers separated by anything but commas', '1;3', 3],
    ['an empty place in the list', '1,,3', 3],
    ['none beside a number', 'none,1', 3],
    ['a negative number', '-1', 3],
    ['a number with a sign', '+1', 3],
    ['a number with a leading zero', '01', 3],
    ['a number with a leading zero in a list', '1,03', 3],
    ['a number in hexadecimal', '0x1', 3],
    ['a number in exponent form', '1e0', 3],
    ['a number with a fraction', '1.0', 3],
    ['a number too large to be exact', '99999999999999999999', 3],
    ['any number when there are no proposals', '1', 0],
  ];
  for (const [what, answer, count] of refused) {
    it(`refuses ${what}, naming the answer`, () => {
      const read = readAccepted(answer, count);
      assert.ok('refused' in read, JSON.stringify(read));
      assert.ok(read.refused.includes(answer), read.refused);
    });
  }

  it('refuses an empty answer', () => {
    const read = readAccepted('', 3);
    assert.ok('refused' in read, JSON.stringify(read));
  });
});
