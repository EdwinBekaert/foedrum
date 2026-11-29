// What the round a person's `fix` answer sends back reads (ADR 0469): only the findings marked fix,
// as its route input and as the findings its brewer must answer, and the person's note as the input
// a rewind's note is (ADR 0470). Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsRouteOf, rewindNoteOf, routeOf } from '../../src/brewers/attempt-plan.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const at = '2026-10-15T12:00:00.000Z';
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      maxRounds: 1,
      pullRequests: [],
    }),
  }),
};
const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });
const worktree = { repo: 'acme/api', path: '/w/taste', branch: 'b', commit: 'a'.repeat(40) };

const noDeadline = {
  file: 'src/a.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
} as const;
const longName = {
  file: 'src/b.ts',
  line: 9,
  severity: 'minor',
  why: 'the helper has a long name',
  introduced: true,
} as const;

const scheduled = (
  stepId: string,
  attempt: number,
): Extract<Event, { type: 'step.scheduled' }> => ({
  type: 'step.scheduled',
  ...ref(stepId, attempt),
  deadlineAt: at,
});
const started = (stepId: string, attempt: number, withTree = false): Event => ({
  type: 'step.started',
  at,
  ...ref(stepId, attempt),
  ...(withTree ? { worktree } : {}),
});
const implemented = (attempt: number): Event => ({
  type: 'step.finished',
  at,
  ...ref('implement', attempt),
  outcome: { kind: 'succeeded', output: null },
});
const tastedBlocked = (attempt: number): Event => ({
  type: 'step.finished',
  at,
  ...ref('taste', attempt),
  outcome: {
    kind: 'failed',
    retryable: false,
    reason: 'blocked (findings): the Taster asks for changes',
  },
  findings: { kept: [{ ...noDeadline }, { ...longName }], more: 0 },
});
const reason: StuckReason = {
  kind: 'blocked',
  stepId: 'taste',
  blockerKind: 'findings',
  summary: 'the Taster asks for changes',
  roundsOut: { rounds: 1, open: [{ ...noDeadline }, { ...longName }], more: 0 },
};
/** The batch Stuck after its one round back, the Taster's two findings open. */
const stopped: Event[] = [
  { type: 'batch.ordered', batchId: 'b1', order: { issue: 100 }, routeBy: at },
  { type: 'batch.recipe_chosen', batchId: 'b1', recipe: 'stout', reason: 'label', source: 'label' },
  scheduled('implement', 1),
  started('implement', 1),
  implemented(1),
  scheduled('taste', 1),
  started('taste', 1, true),
  tastedBlocked(1),
  { ...scheduled('implement', 2), route: { from: 'taste', why: 'findings' } },
  started('implement', 2),
  implemented(2),
  scheduled('taste', 2),
  started('taste', 2, true),
  tastedBlocked(2),
  {
    type: 'batch.stuck',
    at,
    batchId: 'b1',
    reason,
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: at,
  },
];

/** The batch after a person's answer: `fix` and `ignore` by the numbers `foedrum stuck` lists. */
const afterAnswer = (fix: number[], ignore: number[], note?: string): Batch => {
  const command: Command = {
    kind: 'answer',
    batchId: 'b1',
    answers: [],
    findings: { fix, ignore },
    ...(note === undefined ? {} : { note }),
    by: 'octocat',
    via: 'comment',
  };
  const decision = decide(fold(stopped), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  const events = decision.kind === 'accepted' ? decision.events : [];
  const batch = fold([...stopped, ...events]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};
/** The attempt of implement the fix round scheduled, after the two rounds the route used. */
const round = ref('implement', 3);
const outDocOf = () => 'out.md';

describe('the round a fix answer sends back (ADR 0469)', () => {
  it('reads only the finding marked fix in its route input, and the out doc that holds the other too is left out', () => {
    const planned = routeOf(afterAnswer([2], [1]), round, outDocOf);
    assert.ok(planned !== undefined, 'the fix round has no route input');
    assert.deepStrictEqual(planned.source, {
      kind: 'route',
      step: 'implement',
      from: 'taste',
      why: 'findings',
    });
    assert.ok(planned.text.includes(longName.why), planned.text);
    assert.ok(!planned.text.includes(noDeadline.why), planned.text);
    assert.equal(planned.outDoc, undefined);
  });

  it('reads every finding marked fix in its route input', () => {
    const planned = routeOf(afterAnswer([1, 2], []), round, outDocOf);
    assert.ok(planned !== undefined, 'the fix round has no route input');
    assert.ok(planned.text.includes(noDeadline.why), planned.text);
    assert.ok(planned.text.includes(longName.why), planned.text);
  });

  it('asks its brewer to answer only the finding marked fix, at its place', () => {
    assert.deepStrictEqual(
      findingsRouteOf(afterAnswer([2], [1]), round, () => undefined),
      {
        from: 'taste',
        findings: [{ file: 'src/b.ts', line: 9 }],
      },
    );
  });

  it("gives the round the person's note as the input a rewind's note is", () => {
    const note = 'Start with the poll, and keep the helper as it is';
    const input = rewindNoteOf(afterAnswer([1], [2], note), round);
    assert.ok(input !== undefined, 'the fix round gets no note input');
    assert.ok(input.text.includes(note), input.text);
  });

  it('gives the round no note input when the person gave none', () => {
    assert.equal(rewindNoteOf(afterAnswer([1], [2]), round), undefined);
  });
});
