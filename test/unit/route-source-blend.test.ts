// What the heading of a route input says when a conflict sends the batch to the Blender (#1402, ADR
// 1402): the conflict, not the failed checks of the fix step's heading, and not that the step runs
// again, since it has not run before. The fix step's heading stays as it was.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-plan.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const tip = 'e'.repeat(40);
const pullRequest = 'https://github.com/acme/api/pull/12';

/** One attempt of `stepId` that ended with `outcome`, scheduled along `route` when it has one. */
const attempt = (
  stepId: string,
  number: number,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
  route?: Extract<Event, { type: 'step.scheduled' }>['route'],
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    { type: 'step.scheduled', ...ref, deadlineAt, ...(route === undefined ? {} : { route }) },
    { type: 'step.started', at, ...ref },
    { type: 'step.finished', at, ...ref, outcome },
  ];
};

const ordered: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'label', source: 'label' },
];

/** The batch whose green conflicted, with attempt `number` of `sentTo` scheduled by that conflict. */
const greenConflicted = (sentTo: string, number: number, earlier: readonly Event[]): Event[] => [
  ...ordered,
  ...earlier,
  ...attempt('green', 1, { kind: 'failed', retryable: false, reason: 'conflicts with main' }),
  {
    type: 'step.scheduled',
    batchId: '12-1',
    stepId: sentTo,
    attempt: number,
    deadlineAt,
    route: { from: 'green', why: 'failed', cause: { kind: 'conflict', tip } },
  },
];

/** The batch whose open pull request conflicted, with attempt `number` of `sentTo` scheduled by that. */
const pullRequestConflicted = (
  sentTo: string,
  number: number,
  earlier: readonly Event[],
): Event[] => [
  ...ordered,
  ...earlier,
  ...attempt('open-pull-request', 1, { kind: 'succeeded', output: null }),
  {
    type: 'step.scheduled',
    batchId: '12-1',
    stepId: sentTo,
    attempt: number,
    deadlineAt,
    route: {
      from: 'open-pull-request',
      why: 'pull_request',
      pullRequest,
      head: 'd'.repeat(40),
      cause: 'conflict',
      tip,
    },
  },
];

const headingOf = (events: readonly Event[], stepId: string, number: number): string => {
  const batch = fold([...events]).batches.get('12-1');
  assert.ok(batch !== undefined);
  const source = routeOf(
    batch,
    { batchId: '12-1', stepId, attempt: number },
    () => undefined,
  )?.source;
  assert.ok(source !== undefined);
  const input = { name: 'route', source, text: 'src/a.ts conflicts' };
  const assembled = assembleBrewerPrompt(
    'Conclude the merge.',
    [input],
    (size) => new Uint8Array(size),
  );
  assert.equal(assembled.kind, 'assembled');
  return /source="([^"]*)"/.exec(assembled.prompt)?.[1] ?? '';
};

const ran = attempt('implement', 1, { kind: 'succeeded', output: null });

describe("a green conflict's route input heading (#1402)", () => {
  it('names the conflict at green for the Blender, which the batch first met along the route, and not that it runs again', () => {
    assert.equal(
      headingOf(greenConflicted('blend', 1, []), 'blend', 1),
      "why step blend runs: the conflict of step green's base merge",
    );
  });

  it("says the Blender runs again at its second round of green's conflicts, and still names the conflict", () => {
    const blended = attempt(
      'blend',
      1,
      { kind: 'succeeded', output: null },
      {
        from: 'green',
        why: 'failed',
        cause: { kind: 'conflict', tip },
      },
    );
    assert.equal(
      headingOf(greenConflicted('blend', 2, blended), 'blend', 2),
      "why step blend runs again: the conflict of step green's base merge",
    );
  });

  it('keeps the failed checks of green for a fix step that ran before the conflict: regression test', () => {
    assert.equal(
      headingOf(greenConflicted('implement', 2, ran), 'implement', 2),
      'why step implement runs again: the failed checks of step green',
    );
  });
});

describe("an open pull request's conflict route input heading (#1402)", () => {
  it('says the Blender runs, not again, when the batch first met it along the conflict route', () => {
    assert.equal(
      headingOf(pullRequestConflicted('blend', 1, []), 'blend', 1),
      `why step blend runs: the conflict of pull request ${pullRequest} with its base`,
    );
  });

  it("says the Blender runs again at its second round of the pull request's conflicts", () => {
    const blended = attempt(
      'blend',
      1,
      { kind: 'succeeded', output: null },
      {
        from: 'open-pull-request',
        why: 'pull_request',
        pullRequest,
        head: 'd'.repeat(40),
        cause: 'conflict',
        tip,
      },
    );
    assert.equal(
      headingOf(pullRequestConflicted('blend', 2, blended), 'blend', 2),
      `why step blend runs again: the conflict of pull request ${pullRequest} with its base`,
    );
  });

  it('says a fix step that ran before runs again: regression test', () => {
    assert.equal(
      headingOf(pullRequestConflicted('implement', 2, ran), 'implement', 2),
      `why step implement runs again: the conflict of pull request ${pullRequest} with its base`,
    );
  });
});
