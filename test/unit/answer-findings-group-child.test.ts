// The step a finding ignored at the stop of a parallel group is recorded under (ADR 0469, ADR 0491):
// the child whose attempt raised it, not the group's first child, which the stop is recorded at, so
// the merge brief and the pull request description name the step that raised it. Pure: the group
// runs through the decider, and the events it decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { stepReports } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { longName, noDeadline } from '../helpers/findings-stop.ts';

const at = '2026-10-15T12:00:00.000Z';
// Two lenses side by side after implement, whose findings go back to implement once: with no round
// left, the findings of both make the batch Stuck at the first child.
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
      routes: { correctness: { findings: 'implement' }, security: { findings: 'implement' } },
      maxRounds: 0,
      pullRequests: [],
    }),
  }),
};
const ref = (stepId: string) => ({ batchId: 'b1', stepId, attempt: 1 });

/** `events` and what `command` adds to them; the decision must be accepted. */
const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold(events), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
const blocked = (stepId: string, finding: typeof noDeadline | typeof longName): Command => ({
  kind: 'finish',
  ...ref(stepId),
  ending: {
    kind: 'blocked',
    blockerKind: 'findings',
    summary: 'the Taster asks for changes',
    findings: [{ ...finding }],
  },
});

/**
 * The batch Stuck at the group's first child, correctness, after it raised finding 1 and security
 * finding 2, and a person's answer with `fix` and `ignore`.
 */
const answered = (fix: number[], ignore: number[]) => {
  const base: Event[] = [
    { type: 'batch.ordered', batchId: 'b1', order: { issue: 100 }, routeBy: at },
    {
      type: 'batch.recipe_chosen',
      batchId: 'b1',
      recipe: 'flight',
      reason: 'label',
      source: 'label',
    },
    { type: 'step.scheduled', ...ref('implement'), deadlineAt: at },
    { type: 'step.started', at, ...ref('implement') },
    {
      type: 'step.finished',
      at,
      ...ref('implement'),
      outcome: { kind: 'succeeded', output: null },
    },
    { type: 'step.scheduled', ...ref('correctness'), deadlineAt: at },
    { type: 'step.scheduled', ...ref('security'), deadlineAt: at },
    { type: 'step.started', at, ...ref('correctness') },
    { type: 'step.started', at, ...ref('security') },
  ];
  const stopped = decided(
    decided(base, blocked('correctness', noDeadline)),
    blocked('security', longName),
  );
  const stuck = stopped.at(-1);
  assert.ok(
    stuck?.type === 'batch.stuck' && stuck.reason.kind === 'blocked',
    JSON.stringify(stuck),
  );
  assert.equal(stuck.reason.stepId, 'correctness');
  assert.deepStrictEqual(stuck.reason.roundsOut?.open, [noDeadline, longName]);
  const batch = fold(decided(stopped, answerFindings(fix, ignore))).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

describe("the step of a finding ignored at a parallel group's stop (ADR 0491)", () => {
  it("records a finding of the group's other child under that child", () => {
    const { ignored } = answered([1], [2]);
    assert.deepStrictEqual(
      ignored?.map(({ stepId, finding }) => [stepId, finding.why]),
      [['security', longName.why]],
    );
  });

  it('records each child its own finding when both are ignored', () => {
    const { ignored } = answered([], [1, 2]);
    assert.deepStrictEqual(
      ignored?.map(({ stepId, finding }) => [stepId, finding.why]),
      [
        ['correctness', noDeadline.why],
        ['security', longName.why],
      ],
    );
  });

  it("puts the finding in the report of the child that raised it, for the pull request's description", () => {
    const reports = stepReports(answered([1], [2]));
    const ignoredOf = (stepId: string) =>
      reports
        .find((report) => report.stepId === stepId)
        ?.ignored?.map(({ finding }) => finding.why);
    assert.deepStrictEqual(ignoredOf('security'), [longName.why]);
    assert.equal(ignoredOf('correctness'), undefined);
  });

  it("records a finding of the stop's first child under it, as a regression test", () => {
    const { ignored } = answered([2], [1]);
    assert.deepStrictEqual(
      ignored?.map(({ stepId, finding }) => [stepId, finding.why]),
      [['correctness', noDeadline.why]],
    );
  });
});

const noRetry = { ...noDeadline, line: 4, why: 'the poll has no retry' };

/**
 * The batch Stuck at correctness after correctness raised `byCorrectness` and security
 * `bySecurity`, once a person answered `fix` and `ignore`.
 */
const answeredFindings = (
  byCorrectness: readonly TastingFinding[],
  bySecurity: readonly TastingFinding[],
  fix: number[],
  ignore: number[],
) => {
  const finish = (stepId: string, findings: readonly TastingFinding[]): Command => ({
    kind: 'finish',
    ...ref(stepId),
    ending: {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: 'the Taster asks for changes',
      findings: findings.map((finding) => ({ ...finding })),
    },
  });
  const base: Event[] = [
    { type: 'batch.ordered', batchId: 'b1', order: { issue: 100 }, routeBy: at },
    {
      type: 'batch.recipe_chosen',
      batchId: 'b1',
      recipe: 'flight',
      reason: 'label',
      source: 'label',
    },
    { type: 'step.scheduled', ...ref('implement'), deadlineAt: at },
    { type: 'step.started', at, ...ref('implement') },
    {
      type: 'step.finished',
      at,
      ...ref('implement'),
      outcome: { kind: 'succeeded', output: null },
    },
    { type: 'step.scheduled', ...ref('correctness'), deadlineAt: at },
    { type: 'step.scheduled', ...ref('security'), deadlineAt: at },
    { type: 'step.started', at, ...ref('correctness') },
    { type: 'step.started', at, ...ref('security') },
  ];
  const stopped = decided(
    decided(base, finish('correctness', byCorrectness)),
    finish('security', bySecurity),
  );
  const batch = fold(decided(stopped, answerFindings(fix, ignore))).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

describe("the child a finding is matched to at a parallel group's stop (ADR 0491)", () => {
  it("follows the child that raised it, not the finding's place among the open ones", () => {
    // Open: 1 and 2 of correctness, 3 of security; a child at the place of finding 2 is security.
    const { ignored } = answeredFindings([noDeadline, noRetry], [longName], [1], [2, 3]);
    assert.deepStrictEqual(
      ignored?.map(({ stepId, finding }) => [stepId, finding.why]),
      [
        ['correctness', noRetry.why],
        ['security', longName.why],
      ],
    );
  });

  it("uses a finding two children raised once each, so the second is the second child's", () => {
    const { ignored } = answeredFindings([noDeadline], [noDeadline], [1], [2]);
    assert.deepStrictEqual(
      ignored?.map(({ stepId, finding }) => [stepId, finding.why]),
      [['security', noDeadline.why]],
    );
  });
});
