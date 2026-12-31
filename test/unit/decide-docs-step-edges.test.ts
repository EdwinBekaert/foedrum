// The edges of where a Taster's round goes when it names docs: the docs step takes a round only when
// it comes before the Taster that found them and every finding of the round, from every child of a
// group, is recorded whole and names a doc. Otherwise the round goes to the route's step. Played
// through `decide` on the shipped recipes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Event } from '../../src/schemas/events.ts';
import { roundRef } from '../helpers/commit-round-events.ts';
import {
  blockedOn,
  findingAt,
  findingsRecorded,
  finishedWith,
  head,
  pintTastingAfter,
  ran,
  running,
  scheduledOf,
  shipped,
  stuckOf,
} from '../helpers/docs-round.ts';
import { stored } from '../helpers/stored-finding.ts';

const onPage = findingAt('docs/design/recipes/tasting.md', 26);
const ROUTE = { from: 'taste', why: 'findings' } as const;

describe('the recipes that name a docs step', () => {
  it('names the step whose brewer has the docsOnly guard', () => {
    assert.equal(shipped.find('deep-brew')?.docs, 'docs');
    assert.equal(shipped.find('pint')?.docs, 'docs');
  });

  it('names none for a recipe with no such step', () => {
    assert.equal(shipped.find('split-batch')?.docs, undefined);
  });
});

describe('a Taster that reads before the docs step', () => {
  it('sends a round of docs findings to its route, not to a docs step that comes after it', () => {
    const events: Event[] = [...head('deep-brew'), ...ran('gauge', 1), ...running('taste-tests')];
    const ended = finishedWith(events, 'taste-tests', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [
      { step: 'gauge#2', route: { from: 'taste-tests', why: 'findings' } },
    ]);
  });
});

describe('the Taster beside Brett, whose round is not made of docs findings alone', () => {
  const tasting: Event[] = [
    ...head('deep-brew'),
    ...ran('implement', 1),
    ...ran('docs', 1),
    ...ran('mutants', 1),
    ...running('taste'),
  ];

  it('goes back to the route’s step when it ended with no finding recorded', () => {
    const ended = finishedWith(tasting, 'taste', blockedOn([], []));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: ROUTE }]);
    assert.deepEqual(stuckOf(ended), []);
  });

  it('goes back to the route’s step when a finding names no docs file', () => {
    const ended = finishedWith(tasting, 'taste', blockedOn([onPage, findingAt('src/a.ts')], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: ROUTE }]);
  });
});

describe('a parallel group’s round that is not made of docs findings alone', () => {
  const fromCorrectness = { from: 'correctness', why: 'findings' } as const;

  it('goes back to the route’s step when an earlier child left findings unrecorded', () => {
    const earlier = findingsRecorded(roundRef('correctness', 1), [stored(onPage)], [0], {
      more: 1,
    });
    const ended = finishedWith(pintTastingAfter(earlier), 'security', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });

  it('goes back to the route’s step when no child recorded a finding', () => {
    const grouped = pintTastingAfter(findingsRecorded(roundRef('correctness', 1), [], []));
    const ended = finishedWith(grouped, 'security', blockedOn([], []));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });
});
