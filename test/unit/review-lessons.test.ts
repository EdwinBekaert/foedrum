// A lesson a person gave on a problem of a review, as `repitch` takes it: what the check of its
// list offers of a proposal that cites it, and what the cropper is told. The pure parts over
// recorded events, and the brewer file; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import {
  checkLayers,
  checkProposals,
  learningQuestion,
  leftOutLine,
} from '../../src/engine/learning-list.ts';
import { lessonFactsOf, recordedSources } from '../../src/engine/learnings.ts';
import type { LearningProposal, Proposed } from '../../src/schemas/learning-list.ts';
import { Listed } from '../../src/schemas/learning-list.ts';
import { Lesson } from '../../src/schemas/lesson.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { reviewedWithLessons } from '../helpers/review-lessons.ts';

/** The lesson `n` of batch `12-1`, as a proposal cites it. */
const lesson = (n: number) =>
  [{ batch: '12-1', lesson: n }] as unknown as LearningProposal['sources'];
const rule = (id: string, n: number): LearningProposal =>
  proposalOf(id, 'Money is counted in cents', lesson(n), { recipe: 'nip' });
const exception = (n: number): Proposed =>
  ({
    id: 'cents-not-for-rates',
    kind: 'exception',
    text: 'the value is a rate',
    repo: 'brewery',
    rule: 'money-in-cents',
    case: 'a tax rate',
    sources: lesson(n),
  }) as unknown as Proposed;
const held = (more: Record<string, unknown> = {}) => [
  { layer: 'brewery', rule: { id: 'money-in-cents', ...more } },
];

/** A batch with the lessons 1 and 2. */
const recorded = () => fold(reviewedWithLessons(2));
const ids = (kept: readonly Proposed[]): string[] => kept.map(({ id }) => id);

describe('a proposal from a person’s lesson', () => {
  it("a proposal from a person's lesson is offered after one", () => {
    const state = recorded();
    // Lesson 2 is the batch's newest, and 3 the first it does not hold.
    const cited = recordedSources(state, [rule('cents', 2), rule('invented', 3)]);

    const checked = checkProposals(cited, lessonFactsOf(state), 3);

    assert.deepEqual(ids(checked.kept), ['cents']);
    assert.deepEqual(
      checked.refused.map(({ id }) => id),
      ['invented'],
    );
  });

  it("an exception from a person's lesson is offered after one", () => {
    const checked = checkLayers([exception(1)], held());

    assert.deepEqual(ids(checked.kept), ['cents-not-for-rates'], JSON.stringify(checked.refused));
    const state = recorded();
    const counted = checkProposals(recordedSources(state, checked.kept), lessonFactsOf(state), 3);
    assert.deepEqual(ids(counted.kept), ['cents-not-for-rates'], JSON.stringify(counted.refused));
  });

  it('a proposal a person left out is not offered again from the same lesson', () => {
    const facts = {
      ...lessonFactsOf(recorded()),
      rejected: [{ id: 'cents', batch: '2-1', answeredAt: 1, sources: lesson(1) }],
    };

    const same = checkProposals([rule('cents', 1), rule('cents-again', 1)], facts, 1);
    const other = checkProposals([rule('cents', 2)], facts, 1);

    assert.deepEqual(ids(same.kept), []);
    assert.deepEqual(ids(other.kept), ['cents'], JSON.stringify(other.refused));
  });

  it('a lesson that cannot become a rule is named with why', () => {
    const { kept, refused } = checkLayers(
      [exception(1)],
      held({ doNotApplyWhen: { when: 'the value is shown', case: 'a label' } }),
    );

    assert.deepEqual(ids(kept), []);
    for (const text of [leftOutLine(refused, 1), learningQuestion(kept, refused).whyBlocking]) {
      assert.match(text, /12-1 lesson#1/);
      assert.match(text, /already has a do not apply when/);
    }
  });

  it("a cropper's list may cite a lesson, which the store keeps with the proposal", () => {
    const listed = Listed.safeParse({
      status: 'needs_input',
      summary: 'one rule',
      assumptions: [],
      proposals: [rule('cents', 1)],
    });
    assert.ok(listed.success, listed.error?.message);

    const stored = learningQuestion([rule('cents', 1)]).lessons?.[0];

    const read = Lesson.safeParse(stored);
    assert.ok(read.success, read.error?.message);
    assert.deepEqual(read.data.kind === 'rule' && read.data.sources, lesson(1));
  });

  it('the cropper is told what to propose from a lesson, and how to cite it', () => {
    const file = join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'cropper.md');
    const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ');

    assert.match(text, /lesson#/);
    assert.match(text, /always fix/i);
    assert.match(text, /always leave/i);
  });
});
