// The edges of where a Taster's round goes when it names docs: the docs step takes a round only when
// it comes before the Taster that found them and every finding of the round, from every child of a
// group, is recorded whole and names a doc. Otherwise the round goes to the route's step. Played
// through `decide` on the shipped recipes.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Event } from '../../src/schemas/events.ts';
import { roundRef, scheduledAttempt, startedAttempt } from '../helpers/commit-round-events.ts';
import {
  blockedOn,
  findingAt,
  finishedWith,
  head,
  ran,
  running,
  scheduledOf,
  shipped,
  stuckOf,
} from '../helpers/docs-round.ts';
import { eventBuilders } from '../helpers/events.ts';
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

describe('a lone Taster whose round is not made of docs findings alone', () => {
  const tasting: Event[] = [
    ...head('deep-brew'),
    ...ran('implement', 1),
    ...ran('docs', 1),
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
  const children = ['correctness', 'acceptance', 'security', 'design-conformance'];
  const blockedBefore = (
    step: string,
    findings: readonly ReturnType<typeof findingAt>[],
    more: number,
    ofDocs: readonly number[],
  ): Event =>
    eventBuilders['step.finished']({
      ...roundRef(step, 1),
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the round has findings',
      },
      findings: {
        kept: findings.map(stored),
        more,
        ...(ofDocs.length > 0 ? { ofDocs: [...ofDocs] } : {}),
      },
    });
  const groupedAfter = (earlier: Event): Event[] => [
    ...head('pint'),
    ...ran('implement', 1),
    ...ran('docs', 1),
    ...children.flatMap((child) => [
      scheduledAttempt(child, 1),
      startedAttempt(child, 1, 'c'.repeat(40)),
    ]),
    eventBuilders['step.finished']({
      ...roundRef('acceptance', 1),
      outcome: { kind: 'succeeded', output: null },
      tip: 'c'.repeat(40),
    }),
    eventBuilders['step.finished']({
      ...roundRef('design-conformance', 1),
      outcome: { kind: 'succeeded', output: null },
      tip: 'c'.repeat(40),
    }),
    earlier,
  ];
  const fromCorrectness = { from: 'correctness', why: 'findings' } as const;

  it('goes back to the route’s step when an earlier child left findings unrecorded', () => {
    const grouped = groupedAfter(blockedBefore('correctness', [onPage], 1, [0]));
    const ended = finishedWith(grouped, 'security', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });

  it('goes back to the route’s step when no child recorded a finding', () => {
    const grouped = groupedAfter(blockedBefore('correctness', [], 0, []));
    const ended = finishedWith(grouped, 'security', blockedOn([], []));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });
});
