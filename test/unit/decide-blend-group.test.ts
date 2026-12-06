// The short path after a Blender merge when the steps after green are a parallel group (#1402, ADR
// 1402): a child that approved in an earlier round and was kept out of the round back for findings
// (ADR 0357) has read the tree as the group's other children read it, so the batch goes on to its
// pull request; a group none of whose children ran since the last fix round has not. And only the
// check that merges the base starts it: a step between the Blender and green leaves the merged tree
// unchecked.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { ONLY_WHEN_SENT } from '../../src/engine/recipes.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  baseTip,
  firstHead,
  fixPullRequest,
  OPEN,
  orderedWith,
  pushed,
  scheduled as scheduledOf,
  step as stepOf,
} from '../helpers/open-pull-request.ts';

/** A Taster's approval that still lists a minor finding: the round answers it, so it runs again. */
const approvedWithMinor = {
  status: 'done',
  summary: 'approved',
  verdict: 'approve',
  findings: [{ severity: 'minor', why: 'A name reads wrong.', introduced: true }],
};

const contextOf = (recipe: ReturnType<typeof fakeRecipe>): Context => ({
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * 3_600_000,
  routingMs: 3_600_000,
  recipes: fakeRecipes({ flight: recipe }),
});

const context = contextOf(
  fakeRecipe({
    // The mutants are passed over for a `when` that is false: they never ran, and read nothing.
    steps: ['implement', 'blend', 'green', 'mutants', 'tasting', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    checks: ['green'],
    merges: ['green'],
    skips: { blend: ONLY_WHEN_SENT, mutants: 'recipe.testFirst' },
    groups: { tasting: ['acceptance', 'security'] },
    routes: {
      green: { failed: 'implement', conflict: 'blend' },
      acceptance: { findings: 'implement' },
      security: { findings: 'implement' },
      [OPEN]: { pull_request: 'implement', conflict: 'blend' },
    },
  }),
);

const skippedBlend: Event = {
  type: 'step.skipped',
  batchId: 'b1',
  stepId: 'blend',
  when: 'it runs only when sent',
};

/** The batch's pull request opened and the batch On tap, a conflict with the base recorded. */
const opened = (): Event[] => [
  scheduledOf('b1', OPEN, 1),
  pushed('b1', firstHead),
  { type: 'effect.applied', key: JSON.stringify(['b1', 'pull_request']), result: fixPullRequest },
  ...stepOf('b1', OPEN, 1, { pullRequest: fixPullRequest }),
  { type: 'batch.on_tap', batchId: 'b1', pullRequests: [fixPullRequest] },
  baseChecked('b1', firstHead, baseTip, { conflicts: ['src/a.ts'] }),
];

/**
 * The batch On tap after a round back for security's findings: acceptance approved with
 * `acceptance` in the first round and was kept out of the second, and security ran again after the
 * fix step in the second when `again`, which is not so when the fix step committed and the round
 * has not reached the group yet.
 */
const onTapAfterFindings = (acceptance: unknown, again: boolean): Event[] => [
  ...orderedWith('b1', 'flight'),
  scheduledOf('b1', 'implement', 1),
  ...stepOf('b1', 'implement', 1),
  skippedBlend,
  scheduledOf('b1', 'green', 1),
  ...stepOf('b1', 'green', 1),
  scheduledOf('b1', 'acceptance', 1),
  ...stepOf('b1', 'acceptance', 1, acceptance),
  scheduledAttempt('security', 1),
  startedAttempt('security', 1, 'c'.repeat(40)),
  foundFindingsAttempt('security', 1),
  scheduledOf('b1', 'implement', 2, { from: 'security', why: 'findings' }),
  ...stepOf('b1', 'implement', 2),
  scheduledOf('b1', 'green', 2),
  ...stepOf('b1', 'green', 2),
  ...(again ? [scheduledOf('b1', 'security', 2), ...stepOf('b1', 'security', 2)] : []),
  ...opened(),
];

const run = (events: readonly Event[], command: Command, by: Context = context): Event[] => {
  const decision = decide(fold([...events]), command, by);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...(decision.events as Event[])];
};

const lastScheduled = (events: readonly Event[]) => {
  const last = events.at(-1);
  assert.ok(last?.type === 'step.scheduled', JSON.stringify(last));
  return last;
};

const conflict: Command = {
  kind: 'fix_pull_request',
  batchId: 'b1',
  pullRequest: fixPullRequest,
  head: firstHead,
  cause: { kind: 'conflict', tip: baseTip },
};

/** `events` with the step the latest decision scheduled finished as `ending` once it started. */
const finished = (
  events: readonly Event[],
  ending: Extract<Command, { kind: 'finish' }>['ending'],
  by: Context = context,
): Event[] => {
  const { stepId, attempt } = lastScheduled(events);
  const started = [...events, ...stepOf('b1', stepId, attempt).slice(0, 1)];
  return run(started, { kind: 'finish', batchId: 'b1', stepId, attempt, ending }, by);
};

const same = { kind: 'succeeded', output: { ownChange: 'same' } } as const;
const passed = { kind: 'succeeded', output: null } as const;

/** The steps the batch goes on to once the Blender measured the merge as the same and green passed. */
const afterSameBlend = (events: readonly Event[]): string[] => {
  const sent = run(events, conflict);
  assert.equal(lastScheduled(sent).stepId, 'blend');
  const merged = finished(sent, same);
  assert.equal(lastScheduled(merged).stepId, 'green');
  const checked = finished(merged, passed);
  return checked
    .slice(merged.length + 1)
    .flatMap((event) => (event.type === 'step.scheduled' ? [event.stepId] : []));
};

describe('decide: the steps after green are a parallel group, a conflict on the open pull request (#1402)', () => {
  it('runs the whole group again after the Blender, though acceptance approved in the first round and security read the fix', () => {
    assert.deepEqual(afterSameBlend(onTapAfterFindings(null, true)), ['acceptance', 'security']);
  });

  it('runs security again, and keeps acceptance out as a round back does, when no child of the group ran since the fix step committed', () => {
    assert.deepEqual(afterSameBlend(onTapAfterFindings(null, false)), ['security']);
  });

  it('runs the whole group again when the child kept out of the round approved with a minor finding, which the round answered', () => {
    assert.deepEqual(afterSameBlend(onTapAfterFindings(approvedWithMinor, true)), [
      'acceptance',
      'security',
    ]);
  });
});

describe('decide: a step between the Blender and green (#1402)', () => {
  const fining = contextOf(
    fakeRecipe({
      steps: ['implement', 'blend', 'fine', 'green', 'taste', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      checks: ['green'],
      merges: ['green'],
      skips: { blend: ONLY_WHEN_SENT },
      routes: {
        green: { failed: 'implement', conflict: 'blend' },
        [OPEN]: { pull_request: 'implement', conflict: 'blend' },
      },
    }),
  );
  const onTap: Event[] = [
    ...orderedWith('b1', 'flight'),
    scheduledOf('b1', 'implement', 1),
    ...stepOf('b1', 'implement', 1),
    skippedBlend,
    scheduledOf('b1', 'fine', 1),
    ...stepOf('b1', 'fine', 1),
    scheduledOf('b1', 'green', 1),
    ...stepOf('b1', 'green', 1),
    scheduledOf('b1', 'taste', 1),
    ...stepOf('b1', 'taste', 1),
    ...opened(),
  ];

  it('is followed by green on the merged tree, not by the pull request, when it measured the merge as the same', () => {
    const merged = finished(run(onTap, conflict, fining), same, fining);
    assert.equal(lastScheduled(merged).stepId, 'fine');
    const fined = finished(merged, passed, fining);
    assert.equal(lastScheduled(fined).stepId, 'green');
  });
});
