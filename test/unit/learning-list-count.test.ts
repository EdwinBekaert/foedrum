// The check of a learning list's proposals against the store (ADR 0908e): each proposal reaches a
// person only when `lessonRepeats` distinct batches of the store cite it, counted through the shared
// counter. A lesson a person left out counts only the batches after that list, found by its id or by
// a source it cites; a guidance change counts only the batches a sign is on. Pure: plain facts in,
// the kept and the refused proposals out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkProposals, type LessonFacts } from '../../src/engine/learning-list.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';

const cite = (batch: string, attempt = 1) => ({ batch, step: 'taste', attempt });

const proposal = (
  id: string,
  batches: readonly string[],
  more: Partial<LearningProposal> = {},
): LearningProposal => ({
  id,
  kind: 'rule',
  text: `${id} text`,
  scope: 'src',
  recipe: 'nip',
  target: 'brewery',
  change: 'new',
  replaces: [],
  ruleKind: 'semantic',
  sources: batches.map((batch) => cite(batch)),
  ...more,
});

/** The store's batches b1 to b5 in that order, with a sign on each of `signed`. */
const facts = (
  signed: readonly string[] = [],
  rejected: LessonFacts['rejected'] = [],
): LessonFacts => ({
  batches: ['b1', 'b2', 'b3', 'b4', 'b5'].map((id) => ({ id, signed: signed.includes(id) })),
  rejected,
});

const keptIds = (
  proposals: readonly LearningProposal[],
  given: LessonFacts,
  lessonRepeats: number,
) => checkProposals(proposals, given, lessonRepeats).kept.map(({ id }) => id);
const refusedIds = (
  proposals: readonly LearningProposal[],
  given: LessonFacts,
  lessonRepeats: number,
) => checkProposals(proposals, given, lessonRepeats).refused.map(({ id }) => id);

describe('checkProposals: a rule counts the batches that cite it', () => {
  it('keeps a rule that two batches cite at a lessonRepeats of 2', () => {
    assert.deepEqual(keptIds([proposal('wide', ['b1', 'b2'])], facts(), 2), ['wide']);
  });

  it('refuses a rule that one batch cites at a lessonRepeats of 2', () => {
    const result = checkProposals([proposal('narrow', ['b1'])], facts(), 2);
    assert.deepEqual(
      result.refused.map(({ id }) => id),
      ['narrow'],
    );
    assert.deepEqual(result.kept, []);
    assert.notEqual(result.refused[0]?.why, '');
  });

  it('keeps a rule that one batch cites at a lessonRepeats of 1', () => {
    assert.deepEqual(keptIds([proposal('narrow', ['b1'])], facts(), 1), ['narrow']);
  });

  it('counts the attempts of one batch as one batch', () => {
    const sources = [cite('b1', 1), cite('b1', 2), { batch: 'b1', step: 'green', attempt: 1 }];
    const again = proposal('narrow', [], { sources });
    assert.deepEqual(refusedIds([again], facts(), 2), ['narrow']);
  });

  it('counts a batch the store does not record for nothing', () => {
    const forged = proposal('forged', ['b1', 'b99']);
    assert.deepEqual(refusedIds([forged], facts(), 2), ['forged']);
    assert.deepEqual(keptIds([forged], facts(), 1), ['forged']);
  });

  it('keeps the proposals it keeps in their order, and returns the same proposals', () => {
    const list = [
      proposal('a', ['b1', 'b2']),
      proposal('b', ['b1']),
      proposal('c', ['b2', 'b3', 'b4']),
    ];
    const result = checkProposals(list, facts(), 2);
    assert.deepEqual(result.kept, [list[0], list[2]]);
    assert.deepEqual(
      result.refused.map(({ id }) => id),
      ['b'],
    );
  });

  it('keeps and refuses nothing for an empty list', () => {
    assert.deepEqual(checkProposals([], facts(), 2), { kept: [], refused: [] });
  });
});

describe('checkProposals: a lesson a person left out counts only the batches after that list', () => {
  /** A lesson the list of `batch` left out, answered as soon as `batch` was ordered unless `answeredAt` says later. */
  const leftOut = (
    id: string,
    batch: string,
    cited: readonly string[],
    answeredAt = Number(batch.slice(1)),
  ) => ({
    id,
    batch,
    answeredAt,
    sources: cited.map((each) => cite(each)),
  });

  it('refuses a lesson that three batches cite when only one is after the list that left it out', () => {
    const rejected = [leftOut('wide', 'b3', ['b1', 'b2'])];
    assert.deepEqual(refusedIds([proposal('wide', ['b1', 'b2', 'b4'])], facts([], rejected), 2), [
      'wide',
    ]);
  });

  it('keeps that lesson once two batches after the list cite it', () => {
    const rejected = [leftOut('wide', 'b3', ['b1', 'b2'])];
    assert.deepEqual(keptIds([proposal('wide', ['b1', 'b4', 'b5'])], facts([], rejected), 2), [
      'wide',
    ]);
  });

  it('counts the batch of the list itself for nothing, and a later batch for one', () => {
    const rejected = [leftOut('wide', 'b3', ['b1'])];
    assert.deepEqual(refusedIds([proposal('wide', ['b3'])], facts([], rejected), 1), ['wide']);
    assert.deepEqual(keptIds([proposal('wide', ['b4'])], facts([], rejected), 1), ['wide']);
  });

  it('holds a renamed lesson to the same count when it cites a source the left-out one cited', () => {
    const rejected = [leftOut('wide', 'b3', ['b1', 'b2'])];
    const renamed = (cited: readonly string[]) => proposal('wider', cited);
    assert.deepEqual(refusedIds([renamed(['b2', 'b4'])], facts([], rejected), 2), ['wider']);
    assert.deepEqual(keptIds([renamed(['b2', 'b4', 'b5'])], facts([], rejected), 2), ['wider']);
  });

  it('counts a source by its batch, step and attempt, not by its batch alone', () => {
    const rejected = [leftOut('wide', 'b3', ['b1'])];
    const otherAttempt = proposal('wider', [], {
      sources: [cite('b1', 2), cite('b2'), cite('b4')],
    });
    assert.deepEqual(keptIds([otherAttempt], facts([], rejected), 3), ['wider']);
  });

  it('holds a lesson of the same id to the same count when it cites other sources', () => {
    const rejected = [leftOut('wide', 'b3', ['b1'])];
    assert.deepEqual(refusedIds([proposal('wide', ['b2', 'b4'])], facts([], rejected), 2), [
      'wide',
    ]);
  });

  it('leaves a lesson alone that shares no id and no source with one left out', () => {
    const rejected = [leftOut('other', 'b4', ['b1', 'b2'])];
    assert.deepEqual(keptIds([proposal('fresh', ['b3', 'b5'])], facts([], rejected), 2), ['fresh']);
  });

  it('counts only the batches after the latest list that left it out', () => {
    const rejected = [leftOut('wide', 'b2', ['b1']), leftOut('wide', 'b4', ['b1'])];
    assert.deepEqual(refusedIds([proposal('wide', ['b3', 'b5'])], facts([], rejected), 2), [
      'wide',
    ]);
  });
});

describe('checkProposals: a lesson a person left out counts only the batches after its answer', () => {
  // b2's list was answered once b3 and b4 were in the store, so b3 and b4 are no teaching after it.
  const leftOut = (cited: readonly string[], answeredAt: number, batch = 'b2') => ({
    id: 'wide',
    batch,
    answeredAt,
    sources: cited.map((each) => cite(each)),
  });

  it('refuses a lesson that cites two batches ordered between its list and the answer', () => {
    const rejected = [leftOut(['b1'], 4)];
    assert.deepEqual(refusedIds([proposal('wide', ['b3', 'b4'])], facts([], rejected), 1), [
      'wide',
    ]);
  });

  it('keeps that lesson once a batch ordered after the answer cites it, and counts one of them for one', () => {
    const rejected = [leftOut(['b1'], 4)];
    assert.deepEqual(keptIds([proposal('wide', ['b3', 'b4', 'b5'])], facts([], rejected), 1), [
      'wide',
    ]);
    assert.deepEqual(refusedIds([proposal('wide', ['b3', 'b4', 'b5'])], facts([], rejected), 2), [
      'wide',
    ]);
  });

  it('counts a batch ordered just before the answer for nothing and the one just after it for one', () => {
    const rejected = [leftOut(['b1'], 3)];
    assert.deepEqual(refusedIds([proposal('wide', ['b3'])], facts([], rejected), 1), ['wide']);
    assert.deepEqual(keptIds([proposal('wide', ['b4'])], facts([], rejected), 1), ['wide']);
  });

  it('holds a renamed lesson to the answer of the list that left out a source it cites', () => {
    const rejected = [leftOut(['b1'], 4)];
    assert.deepEqual(refusedIds([proposal('wider', ['b1', 'b3', 'b4'])], facts([], rejected), 1), [
      'wider',
    ]);
    assert.deepEqual(keptIds([proposal('wider', ['b1', 'b3', 'b5'])], facts([], rejected), 1), [
      'wider',
    ]);
  });

  it('takes the latest answer, whatever the order of the lists that left the lesson out', () => {
    const rejected = [leftOut(['b1'], 4, 'b3'), leftOut(['b1'], 2, 'b1')];
    for (const order of [rejected, [...rejected].reverse()]) {
      assert.deepEqual(refusedIds([proposal('wide', ['b3', 'b4'])], facts([], order), 1), ['wide']);
      assert.deepEqual(keptIds([proposal('wide', ['b3', 'b5'])], facts([], order), 1), ['wide']);
    }
  });
});

describe('checkProposals: a proposal that replaces a lesson takes over its left-out record', () => {
  // The list of `batch` left `id` out, answered as soon as that batch was ordered.
  const leftOut = (id: string, batch: string, answeredAt = Number(batch.slice(1))) => ({
    id,
    batch,
    answeredAt,
    sources: [],
  });
  const merging = (replaces: string[], change: LearningProposal['change'] = 'merge') =>
    proposal('merged', ['b1', 'b2', 'b4'], { change, replaces });

  it('counts a merge that cites no new batch for nothing against the rule it replaces', () => {
    const rejected = [leftOut('old-rule', 'b3')];
    assert.deepEqual(refusedIds([merging(['old-rule'])], facts([], rejected), 2), ['merged']);
  });

  it('keeps that merge only once two batches after the list cite it', () => {
    const rejected = [leftOut('old-rule', 'b3')];
    const merged = (batches: string[]) =>
      proposal('merged', batches, { change: 'merge', replaces: ['old-rule'] });
    assert.deepEqual(refusedIds([merged(['b1', 'b2', 'b4'])], facts([], rejected), 2), ['merged']);
    assert.deepEqual(keptIds([merged(['b1', 'b4', 'b5'])], facts([], rejected), 2), ['merged']);
  });

  it('holds a retire to the left-out record of the rule it retires', () => {
    const rejected = [leftOut('old-rule', 'b3')];
    assert.deepEqual(refusedIds([merging(['old-rule'], 'retire')], facts([], rejected), 2), [
      'merged',
    ]);
  });

  it('holds a combine to the latest answer among the rules it replaces', () => {
    const rejected = [leftOut('old-a', 'b1'), leftOut('old-b', 'b3')];
    const combined = merging(['old-a', 'old-b'], 'combine');
    assert.deepEqual(refusedIds([combined], facts([], rejected), 2), ['merged']);
    assert.deepEqual(refusedIds([combined], facts([], [...rejected].reverse()), 2), ['merged']);
  });

  it('leaves a merge alone when no list left out the rule it replaces: regression test', () => {
    const rejected = [leftOut('unrelated', 'b3')];
    assert.deepEqual(keptIds([merging(['old-rule'])], facts([], rejected), 2), ['merged']);
  });

  it('counts a new proposal against its own record only, whatever an earlier list left out: regression test', () => {
    const rejected = [leftOut('old-rule', 'b3')];
    const fresh = proposal('merged', ['b1', 'b2', 'b4']);
    assert.deepEqual(keptIds([fresh], facts([], rejected), 2), ['merged']);
  });
});

describe('checkProposals: a guidance change counts only the batches a sign is on', () => {
  const guidance = (batches: readonly string[]) =>
    proposal('say-it', batches, { kind: 'guidance' });

  it('refuses a guidance change when only one of its two batches holds a sign', () => {
    assert.deepEqual(refusedIds([guidance(['b1', 'b2'])], facts(['b1']), 2), ['say-it']);
  });

  it('keeps a guidance change when both of its batches hold a sign', () => {
    assert.deepEqual(keptIds([guidance(['b1', 'b2'])], facts(['b1', 'b2']), 2), ['say-it']);
  });

  it('keeps a rule that cites the same two batches, whether or not a sign is on them', () => {
    assert.deepEqual(keptIds([proposal('say-it', ['b1', 'b2'])], facts(['b1']), 2), ['say-it']);
  });

  it('holds a guidance change a person left out to the batches after that list that hold a sign', () => {
    const rejected = [{ id: 'say-it', batch: 'b2', answeredAt: 2, sources: [cite('b1')] }];
    const given = facts(['b1', 'b3'], rejected);
    assert.deepEqual(refusedIds([guidance(['b1', 'b3', 'b4'])], given, 2), ['say-it']);
    assert.deepEqual(keptIds([guidance(['b3', 'b4', 'b5'])], facts(['b3', 'b5'], rejected), 2), [
      'say-it',
    ]);
  });
});
