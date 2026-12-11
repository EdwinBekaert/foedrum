// The findings of a parallel group's children on a path under `.claude/`: when every
// finding of the round is there, the group's settling makes the batch Stuck for a person, with the
// route's rounds whatever they are; when others are among them, the round goes back along its route. The
// default `nip` recipe's `taste` is such a group. Pure: the group runs through the decider.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { stored } from '../helpers/stored-finding.ts';

const at = '2026-10-15T12:00:00.000Z';
const context = (maxRounds: number): Context => ({
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
      routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
      maxRounds,
      pullRequests: [],
    }),
  }),
});
const ref = (stepId: string) => ({ batchId: 'b1', stepId, attempt: 1 });

const onClaude = (line: number) => ({
  file: '.claude/rules/demo.md',
  line,
  severity: 'minor' as const,
  why: `the page still names four Tasters at ${line}`,
  introduced: true,
  confidence: 0.9,
});
const onCode = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major' as const,
  why: 'the poll has no deadline',
  introduced: true,
  confidence: 0.9,
};

const base: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'flight', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref('implement'), deadlineAt: at }),
  eventBuilders['step.started']({ at, ...ref('implement') }),
  eventBuilders['step.finished']({
    at,
    ...ref('implement'),
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...ref('correctness'), deadlineAt: at }),
  eventBuilders['step.scheduled']({ ...ref('security'), deadlineAt: at }),
  eventBuilders['step.started']({ at, ...ref('correctness') }),
  eventBuilders['step.started']({ at, ...ref('security') }),
];

const decided = (events: readonly Event[], command: Command, rounds: number): Event[] => {
  const decision = decide(fold(events), command, context(rounds));
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
/** A child's end: blocked by `findings`, or a success when it found none. */
const blocked = (stepId: string, findings: readonly TastingFinding[]): Command => ({
  kind: 'finish',
  ...ref(stepId),
  ending:
    findings.length === 0
      ? { kind: 'succeeded', output: null }
      : {
          kind: 'blocked',
          blockerKind: 'findings',
          summary: 'the Taster asks for changes',
          findings: findings.map((finding) => ({ ...finding })),
        },
});

/** The events of the group once both children ended blocked, with `rounds` rounds on the route. */
const settled = (
  byCorrectness: readonly TastingFinding[],
  bySecurity: readonly TastingFinding[],
  rounds = Number.POSITIVE_INFINITY,
): Event[] =>
  decided(
    decided(base, blocked('correctness', byCorrectness), rounds),
    blocked('security', bySecurity),
    rounds,
  );
const scheduledAfter = (events: readonly Event[]) =>
  events
    .slice(base.length)
    .flatMap((event) =>
      event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
    );
const laneOf = (events: readonly Event[]) => fold(events).batches.get('b1')?.lane;

describe('a parallel group whose findings are all under .claude/ (ADR 1266)', () => {
  it('stops the batch for a person at its first blocked child, with every finding open', () => {
    const events = settled([onClaude(11)], [onClaude(4)]);
    assert.deepStrictEqual(scheduledAfter(events), []);
    const lane = laneOf(events);
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.ok(lane.options.includes('answer'), lane.options.join(', '));
    assert.equal(lane.reason.stepId, 'correctness');
    assert.match(lane.reason.summary, /no brewer can change a file under \.claude\//);
    assert.deepStrictEqual(lane.reason.roundsOut?.open, [
      stored(onClaude(11)),
      stored(onClaude(4)),
    ]);
  });

  it('stops it too when the route has no round left', () => {
    const events = settled([onClaude(11)], [], 0);
    assert.deepStrictEqual(scheduledAfter(events), []);
    assert.equal(laneOf(events)?.kind, 'stuck');
  });

  it('goes on after the group when the person ignores them', () => {
    const answered = decided(settled([onClaude(11)], [onClaude(4)]), answerFindings([], [1, 2]), 5);
    assert.deepStrictEqual(scheduledAfter(answered), ['polish#1']);
  });

  it('refuses fix on a finding of either child, whichever number it has in the group (#1756)', () => {
    const events = settled([onClaude(11)], [onClaude(4)]);
    for (const [fix, ignore] of [
      [[1], [2]],
      [[2], [1]],
      [[1, 2], []],
    ] as const) {
      const decision = decide(
        fold(events),
        answerFindings([...fix], [...ignore]),
        context(Number.POSITIVE_INFINITY),
      );
      assert.equal(decision.kind, 'refused', JSON.stringify(decision));
      assert.match(
        decision.kind === 'refused' ? decision.reason : '',
        /no brewer can change a file under \.claude\/: ignore it/,
      );
    }
  });

  it('lists the findings when more than ten are open, as a lone step does', () => {
    const many = Array.from({ length: 11 }, (_, n) => onClaude(n + 1));
    const lane = laneOf(settled(many, []));
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.equal(lane.reason.roundsOut?.open.length, 10);
    assert.equal(lane.reason.roundsOut?.more, 1);
  });

  it('sends the round back when a finding is not recorded, since its path cannot be read', () => {
    const many = Array.from({ length: 101 }, (_, n) => onClaude(n + 1));
    assert.deepStrictEqual(scheduledAfter(settled(many, [])), ['implement#2']);
  });
});

describe('a parallel group with a finding that is not under .claude/ (ADR 1266)', () => {
  it('sends the round back, whichever child raised it: regression test', () => {
    assert.deepStrictEqual(scheduledAfter(settled([onClaude(11)], [onCode])), ['implement#2']);
    assert.deepStrictEqual(scheduledAfter(settled([onCode], [onClaude(11)])), ['implement#2']);
  });

  it('sends a round of findings none of which is under .claude/ back: regression test', () => {
    assert.deepStrictEqual(scheduledAfter(settled([onCode], [])), ['implement#2']);
  });

  it('is Stuck as before when its rounds are used up: regression test', () => {
    const lane = laneOf(settled([onCode], [], 0));
    assert.ok(lane?.kind === 'stuck' && lane.reason.kind === 'blocked', JSON.stringify(lane));
    assert.doesNotMatch(lane.reason.summary, /\.claude/);
  });
});
