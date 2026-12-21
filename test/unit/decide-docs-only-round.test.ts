// Where a Taster's round goes when every finding that sends the batch back names a file of the
// base's docs part: to the recipe's docs step, the step whose brewer has the docsOnly guard, and not
// to the findings route's own step. The round counts as one of that route's rounds. A round that mixes
// docs findings with others, and a recipe with no docs step, keep today's route. Played through
// `decide` on the shipped recipes: deep-brew's lone Taster, pint's parallel tasting and split-batch,
// which has no docs step. The end names the findings that name a docs file in `ofDocs`, as it names
// the Gauger's in `ofGauger`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Context, decide, type Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  roundRef,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { stored } from '../helpers/stored-finding.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: loaded.recipes,
};
const TIP = 'c'.repeat(40);
const ROUTE = { from: 'taste', why: 'findings' } as const;

type Blocked = Extract<Ending, { kind: 'blocked' }>;
type Finding = NonNullable<Blocked['findings']>[number];

const onPage: Finding = {
  file: 'docs/design/recipes/tasting.md',
  line: 26,
  severity: 'minor',
  why: 'the page still says every finding goes to implement',
  introduced: true,
  confidence: 0.9,
};
const onRecord: Finding = {
  file: 'docs/adr/0528-a-gauger-round.md',
  line: 3,
  severity: 'minor',
  why: 'the record names the old route',
  introduced: true,
  confidence: 0.9,
};
const onCode: Finding = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
  confidence: 0.9,
};

const head = (recipe: string): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'x' }),
];

/** The attempt of `stepId` run to its success on `TIP`, sent by `route` when given. */
const ran = (stepId: string, attempt: number, route?: typeof ROUTE): Event[] => [
  scheduledAttempt(stepId, attempt, route),
  startedAttempt(stepId, attempt, TIP),
  succeededAttempt(stepId, attempt, TIP),
];

/** deep-brew with its docs step run once and its lone Taster reading: its first attempt runs. */
const tasting: Event[] = [
  ...head('deep-brew'),
  ...ran('implement', 1),
  ...ran('docs', 1),
  scheduledAttempt('taste', 1),
  startedAttempt('taste', 1, TIP),
];

/** The Taster's end: blocked on `findings`, of which those numbered `ofDocs` name a docs file. */
const blockedOn = (findings: readonly Finding[], ofDocs: readonly number[]): Ending => ({
  kind: 'blocked',
  blockerKind: 'findings',
  summary: 'The Taster asks for changes',
  findings: [...findings],
  ...(ofDocs.length > 0 ? { ofDocs: [...ofDocs] } : {}),
});

/** The events `decide` writes when attempt 1 of `step` of the batch at `events` ends as `ending`. */
const finishedWith = (events: Event[], step: string, ending: Ending): readonly Event[] => {
  const decision = decide(fold(events), { kind: 'finish', ...roundRef(step, 1), ending }, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? decision.events : [];
};

const scheduledOf = (events: readonly Event[]) =>
  events.flatMap((event) =>
    event.type === 'step.scheduled'
      ? [{ step: `${event.stepId}#${event.attempt}`, route: event.route }]
      : [],
  );
const stuckOf = (events: readonly Event[]) =>
  events.flatMap((event) => (event.type === 'batch.stuck' ? [event.reason.kind] : []));

/** deep-brew's batch after `events`. */
const batchAfter = (events: readonly Event[]) => {
  const batch = fold([...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};
const deepBrew = loaded.recipes.find('deep-brew');
assert.ok(deepBrew !== undefined);

describe('a lone Taster whose findings all name a docs file', () => {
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
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, TIP),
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
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, TIP),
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
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, TIP),
    ];
    const ended = finishedWith(skipped, 'taste', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'docs#1', route: ROUTE }]);
    assert.deepEqual(stuckOf(ended), []);
  });

  it("a mixed round goes back to the route's step, as it did: regression test", () => {
    const ended = finishedWith(tasting, 'taste', blockedOn([onPage, onCode], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: ROUTE }]);
  });
});

describe('the Taster of a recipe that has no docs step', () => {
  it("a recipe without a docs step sends a docs finding to its route's step: regression test", () => {
    const events: Event[] = [
      ...head('split-batch'),
      ...ran('write', 1),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, TIP),
    ];
    const ended = finishedWith(events, 'taste', blockedOn([onPage], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'write#2', route: ROUTE }]);
  });
});

describe("a parallel group's round whose findings all name a docs file", () => {
  const children = ['correctness', 'acceptance', 'security', 'design-conformance'];
  /** The group's Taster `step` ended blocked on `findings`, of which those numbered `ofDocs` name a docs file. */
  const blockedAlready = (
    step: string,
    findings: readonly Finding[],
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
        more: 0,
        ...(ofDocs.length > 0 ? { ofDocs: [...ofDocs] } : {}),
      },
    });
  /** The group with `acceptance` and `design-conformance` passed and `earlier` ended blocked. */
  const groupedAfter = (earlier: Event): Event[] => [
    ...head('pint'),
    ...ran('implement', 1),
    ...ran('docs', 1),
    ...children.flatMap((child) => [scheduledAttempt(child, 1), startedAttempt(child, 1, TIP)]),
    succeededAttempt('acceptance', 1, TIP),
    succeededAttempt('design-conformance', 1, TIP),
    earlier,
  ];
  const fromCorrectness = { from: 'correctness', why: 'findings' } as const;

  it('a docs-only round from a parallel group goes to the docs step', () => {
    const grouped = groupedAfter(blockedAlready('correctness', [onPage], [0]));
    const ended = finishedWith(grouped, 'security', blockedOn([onRecord], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'docs#2', route: fromCorrectness }]);
    assert.deepEqual(stuckOf(ended), []);
  });

  it("a group's round with docs findings from an earlier child and code findings from the last goes to the route's step: regression test", () => {
    const grouped = groupedAfter(blockedAlready('correctness', [onPage], [0]));
    const ended = finishedWith(grouped, 'security', blockedOn([onCode], []));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });

  it("a group's round with code findings from an earlier child and docs findings from the last goes to the route's step: regression test", () => {
    const grouped = groupedAfter(blockedAlready('correctness', [onCode], []));
    const ended = finishedWith(grouped, 'security', blockedOn([onRecord], [0]));
    assert.deepEqual(scheduledOf(ended), [{ step: 'implement#2', route: fromCorrectness }]);
  });
});
