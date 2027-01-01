// Where a Taster's round goes when every finding that sends the batch back names a file of the
// base's docs part: to the recipe's docs step, the step whose brewer has the docsOnly guard, and not
// to the findings route's own step. The round counts as one of that route's rounds. A round that mixes
// docs findings with others, and a recipe with no docs step, keep today's route. Played through
// `decide` on the shipped recipes: deep-brew's Taster beside Brett, pint's parallel tasting and split-batch,
// which has no docs step. The end names the findings that name a docs file in `ofDocs`, as it names
// the Gauger's in `ofGauger`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { roundRef } from '../helpers/commit-round-events.ts';
import {
  blockedOn,
  type EndFinding,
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
import { eventBuilders } from '../helpers/events.ts';
import { stored } from '../helpers/stored-finding.ts';

const ROUTE = { from: 'taste', why: 'findings' } as const;

const onPage = findingAt('docs/design/recipes/tasting.md', 26);
const onRecord = findingAt('docs/adr/0528-a-gauger-round.md');
const onCode = findingAt('src/poll.ts');

/** deep-brew with its docs step and Brett's run once and its Taster reading: its first attempt runs. */
const tasting: Event[] = [
  ...head('deep-brew'),
  ...ran('implement', 1),
  ...ran('docs', 1),
  ...ran('mutants', 1),
  ...running('taste'),
];

/** deep-brew's batch after `events`. */
const batchAfter = (events: readonly Event[]) => {
  const batch = fold([...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};
const deepBrew = shipped.find('deep-brew');
assert.ok(deepBrew !== undefined);

describe('the Taster beside Brett, whose findings all name a docs file', () => {
  it('a taste round whose findings all name a docs file goes to the docs step', () => {
    const ended = finishedWith(tasting, 'taste', blockedOn([onPage, onRecord], [0, 1]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'docs#2', route: ROUTE }]);
    assert.deepEqual(stuckOf(ended), []);
  });

  it('records the numbers of the docs findings with the findings of the round', () => {
    const ended = finishedWith(tasting, 'taste', blockedOn([onPage, onCode], [0]));
    const recorded = ended.flatMap((event) =>
      event.type === 'step.finished' ? [event.findings] : [],
    );
    assert.deepEqual(recorded, [{ kept: [stored(onPage), stored(onCode)], more: 0, ofDocs: [0] }]);
  });

  it('a docs-only round counts as a round of the findings route', () => {
    // Two code rounds of the route are used: the docs-only round is the third of its three.
    const rounds: Event[] = [
      ...head('deep-brew'),
      ...ran('implement', 1),
      ...ran('docs', 1),
      ...ran('implement', 2, ROUTE),
      ...ran('implement', 3, ROUTE),
      ...ran('mutants', 1),
      ...running('taste'),
    ];
    assert.equal(deepBrew.rounds(batchAfter(rounds), 'taste', 'findings'), 2);
    const ended = finishedWith(rounds, 'taste', blockedOn([onPage], [0]));
    // The round went to the docs step, and is counted there, not at the route's own step.
    assert.deepEqual(scheduledOf(ended), [{ step: 'docs#2', route: ROUTE }]);
    const after = batchAfter([...rounds, ...ended]);
    assert.equal(deepBrew.rounds(after, 'taste', 'findings'), 3);
    assert.equal(deepBrew.loopBack(after, 'taste', 'findings'), undefined);
  });

  it('a docs-only round with no round of the route left makes the batch Stuck on its findings: regression test', () => {
    const rounds: Event[] = [
      ...head('deep-brew'),
      ...ran('implement', 1),
      ...ran('docs', 1),
      ...ran('implement', 2, ROUTE),
      ...ran('implement', 3, ROUTE),
      ...ran('implement', 4, ROUTE),
      ...ran('mutants', 1),
      ...running('taste'),
    ];
    const ended = finishedWith(rounds, 'taste', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), []);
    assert.deepEqual(stuckOf(ended), ['blocked']);
  });

  it('a docs step skipped on the way still runs when a docs-only round is sent to it', () => {
    const skipped: Event[] = [
      ...head('deep-brew'),
      ...ran('implement', 1),
      eventBuilders['step.skipped']({
        batchId: 'b1',
        stepId: 'docs',
        when: 'no doc describes the change',
      }),
      ...ran('mutants', 1),
      ...running('taste'),
    ];
    const ended = finishedWith(skipped, 'taste', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'docs#1', route: ROUTE }]);
    assert.deepEqual(stuckOf(ended), []);
  });

  it('a round whose findings all name docs goes to the Gauger first when one of them is his', () => {
    const inTest = findingAt('test/unit/poll.test.ts', 12);
    const ended = finishedWith(tasting, 'taste', {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'The Taster asks for changes',
      findings: [inTest, onPage],
      ofGauger: [0],
      ofDocs: [0, 1],
    });
    assert.deepEqual(scheduledOf(ended), [{ step: 'gauge#1', route: ROUTE }]);
  });

  it("a mixed round goes back to the route's step, as it did: regression test", () => {
    const ended = finishedWith(tasting, 'taste', blockedOn([onPage, onCode], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: ROUTE }]);
  });
});

describe('the Taster of a recipe that has no docs step', () => {
  it("a recipe without a docs step sends a docs finding to its route's step: regression test", () => {
    const events: Event[] = [...head('split-batch'), ...ran('write', 1), ...running('taste')];
    const ended = finishedWith(events, 'taste', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'write#2', route: ROUTE }]);
  });
});

describe("a parallel group's round whose findings all name a docs file", () => {
  /** pint's group with the child `step` ended blocked on `findings`, of which those numbered `ofDocs` name a docs file. */
  const groupedAfter = (
    step: string,
    findings: readonly EndFinding[],
    ofDocs: readonly number[],
  ): Event[] => pintTastingAfter(findingsRecorded(roundRef(step, 1), findings.map(stored), ofDocs));
  const fromCorrectness = { from: 'correctness', why: 'findings' } as const;

  it('a docs-only round from a parallel group goes to the docs step', () => {
    const grouped = groupedAfter('correctness', [onPage], [0]);
    const ended = finishedWith(grouped, 'security', blockedOn([onRecord], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'docs#2', route: fromCorrectness }]);
    assert.deepEqual(stuckOf(ended), []);
  });

  it("a group's round with docs findings from an earlier child and code findings from the last goes to the route's step: regression test", () => {
    const grouped = groupedAfter('correctness', [onPage], [0]);
    const ended = finishedWith(grouped, 'security', blockedOn([onCode], []));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });

  it("a group's round with code findings from an earlier child and docs findings from the last goes to the route's step: regression test", () => {
    const grouped = groupedAfter('correctness', [onCode], []);
    const ended = finishedWith(grouped, 'security', blockedOn([onRecord], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });
});
