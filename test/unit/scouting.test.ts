// The Hop scout's out doc: one answer for each outside question, every text of it bounded. Pure:
// no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { readOutDoc } from '../../src/schemas/out-doc.ts';
import { SCOUTING, scoutingOutDocOf } from '../../src/schemas/scouting.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const questions = [
  'Does tmux copy the screen into its history when a program clears it?',
  'Which option of a terminal multiplexer turns that off?',
];

const atSource = {
  answer: 'Yes: scroll-on-clear is on by default.',
  sources: ['https://example.com/tmux/options'],
  read: 'source',
  open: 'Whether screen does the same is not checked.',
};
const fromMemory = { answer: 'Setting scroll-on-clear off stops it.', sources: [], read: 'memory' };

const done = (fields: Record<string, unknown> = {}) => ({
  status: 'done',
  summary: 'Looked up',
  answers: [atSource, fromMemory],
  ...fields,
});

/** Why the out doc of a scout given `questions` is invalid, or undefined when it reads. */
const refused = (frontmatter: Record<string, unknown>): string | undefined => {
  const read = readOutDoc(outDoc(frontmatter), scoutingOutDocOf(questions));
  return read.valid ? undefined : read.reason;
};

/** `n` characters that no secret filter takes for a key. */
const text = (n: number): string => 'q'.repeat(n);

describe("the Hop scout's out doc", () => {
  it('reads one answer per question, with its addresses, how it was read and what is open', () => {
    const doc = done({ surprises: ['An alternate screen is not copied.'] });
    const read = readOutDoc(outDoc(doc), scoutingOutDocOf(questions));
    assert.ok(read.valid, read.valid ? '' : read.reason);
    assert.deepEqual(read.frontmatter, { assumptions: [], ...doc });
  });

  it('reads an answer from memory with no address, nothing open and nothing surprising', () => {
    assert.equal(refused(done({ answers: [fromMemory, fromMemory] })), undefined);
  });

  it('refuses fewer answers than it was given questions', () => {
    assert.match(refused(done({ answers: [atSource] })) ?? '', /answers/);
  });

  it('refuses more answers than it was given questions', () => {
    assert.match(refused(done({ answers: [atSource, fromMemory, fromMemory] })) ?? '', /answers/);
  });

  it('refuses an answer that says neither that it was read at a source nor that it is from memory', () => {
    const guessed = { ...atSource, read: 'guess' };
    assert.match(refused(done({ answers: [guessed, fromMemory] })) ?? '', /read/);
  });

  it('reads blocked and failed with no answers', () => {
    for (const doc of [
      { status: 'blocked', summary: 'No web', blockerKind: 'environment' },
      { status: 'failed', summary: 'The search did not answer' },
    ]) {
      assert.equal(refused(doc), undefined, doc.status);
    }
  });

  const answered = (more: Record<string, unknown>) =>
    done({ answers: [{ ...atSource, ...more }, fromMemory] });
  const address = (n: number): string => `https://example.com/${text(n - 20)}`;

  // Each bound: the most it takes, then one past it.
  const bounds: [string, Record<string, unknown>, Record<string, unknown>, RegExp][] = [
    [
      'an answer of at most 1,000 characters',
      answered({ answer: text(1000) }),
      answered({ answer: text(1001) }),
      /answer/,
    ],
    [
      'at most 5 addresses for an answer',
      answered({ sources: Array(5).fill(address(40)) }),
      answered({ sources: Array(6).fill(address(40)) }),
      /sources/,
    ],
    [
      'an address of at most 300 characters',
      answered({ sources: [address(300)] }),
      answered({ sources: [address(301)] }),
      /sources/,
    ],
    [
      'what is still open in at most 300 characters',
      answered({ open: text(300) }),
      answered({ open: text(301) }),
      /open/,
    ],
    [
      'at most 3 things it came across',
      done({ surprises: Array(3).fill('one') }),
      done({ surprises: Array(4).fill('one') }),
      /surprises/,
    ],
    [
      'a thing it came across in at most 300 characters',
      done({ surprises: [text(300)] }),
      done({ surprises: [text(301)] }),
      /surprises/,
    ],
  ];
  for (const [what, most, past, named] of bounds) {
    it(`takes ${what}, and refuses one past it`, () => {
      assert.equal(refused(most), undefined);
      assert.match(refused(past) ?? '', named);
    });
  }

  it('is a schema no brewer may declare output.fields under', () => {
    const output = { doc: 'own.md', schema: SCOUTING, fields: { risky: { type: 'boolean' } } };
    const loaded = loadRecipes({
      recipes: [
        { path: 'recipes/own.jsonc', text: recipeText('own', [brewerStep('look', 'looker')]) },
      ],
      brewers: [{ path: 'brewers/looker.md', text: brewerText('looker', { output }) }],
    });
    assert.match(
      loaded.valid ? '' : loaded.problems.join('\n'),
      /declares output\.fields under the out-doc schema "scouting"/,
    );
  });
});
