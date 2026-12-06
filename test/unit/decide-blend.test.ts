// A conflict goes to the recipe's Blender step instead of its fix step (#1402): at green's base
// merge and on an open pull request, with rounds of their own, and after the Blender the steps
// after green run again only when the merge changed the batch's own change.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import {
  foundFindingsAttempt,
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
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

const hour = 3_600_000;
const now = new Date('2026-10-15T12:00:00.000Z');
const inAnHour = '2026-10-15T13:00:00.000Z';
const tip = baseTip;
const summary = 'conflicts with main in src/a.ts';

const writer = (name: string) => writerFile(name, { deadline: '1h' });
const reader = (name: string) => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, { deadline: '1h' }),
});

/** A recipe with a Blender, and the two steps that read after green: the mutants and the taste. */
const withBlender = [
  { id: 'implement', brewer: 'cellarman' },
  { id: 'blend', brewer: 'blender', model: 'strong', onlyWhenSent: true },
  {
    id: 'green',
    check: 'test',
    onFail: { goto: 'implement', maxRounds: 2 },
    onConflict: { goto: 'blend', maxRounds: 3 },
  },
  { id: 'mutants', brewer: 'sniffer' },
  { id: 'taste', brewer: 'looker' },
  {
    action: 'openPullRequest',
    onPullRequestFail: { goto: 'implement', maxRounds: 2 },
    onConflict: { goto: 'blend', maxRounds: 3 },
  },
];
/** The same recipe as a Brewery wrote it before the Blender: a conflict goes to the fix step. */
const withoutBlender = [
  { id: 'implement', brewer: 'cellarman' },
  { id: 'green', check: 'test', onFail: { goto: 'implement', maxRounds: 2 } },
  { id: 'mutants', brewer: 'sniffer' },
  { id: 'taste', brewer: 'looker' },
  { action: 'openPullRequest', onPullRequestFail: { goto: 'implement', maxRounds: 2 } },
];

const contextOf = (steps: readonly unknown[]): Context => {
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/pint.jsonc', text: recipeText('pint', steps, { testFirst: false }) },
    ],
    brewers: [writer('cellarman'), writer('blender'), reader('sniffer'), reader('looker')],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return { now, reminderMs: 48 * hour, routingMs: hour, recipes: loaded.recipes };
};

const started = (stepId: string, attempt: number): Event => ({
  type: 'step.started',
  at: '2026-10-15T12:00:00.000Z',
  batchId: 'b1',
  stepId,
  attempt,
});
const finish = (
  stepId: string,
  attempt: number,
  ending: Extract<Command, { kind: 'finish' }>['ending'],
): Command => ({ kind: 'finish', batchId: 'b1', stepId, attempt, ending });
const succeeded = { kind: 'succeeded', output: null } as const;
const conflicted = {
  kind: 'blocked',
  blockerKind: 'divergence',
  summary,
  conflict: { tip },
} as const;
const failedTests = { kind: 'failed', retryable: false, reason: 'tests fail' } as const;

/** The decision of `command` on `events`, which the test expects to be accepted: the log after it. */
const run = (context: Context, events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...(decision.events as Event[])];
};

/** The attempt the latest decision scheduled, started. */
const begin = (events: readonly Event[]): Event[] => {
  const last = events.at(-1);
  assert.ok(last?.type === 'step.scheduled', JSON.stringify(last));
  return [...events, started(last.stepId, last.attempt)];
};

const scheduledSteps = (events: readonly Event[]): string[] =>
  events.flatMap((event) => (event.type === 'step.scheduled' ? [event.stepId] : []));

/** Batch b1 of the recipe with implement done and green running its first attempt. */
const atGreen = (context: Context): Event[] => {
  const first: Event[] = [
    ...orderedWith('b1', 'pint'),
    {
      type: 'step.scheduled',
      batchId: 'b1',
      stepId: 'implement',
      attempt: 1,
      deadlineAt: inAnHour,
    },
    started('implement', 1),
  ];
  return begin(run(context, first, finish('implement', 1, succeeded)));
};

/** The latest attempt scheduled in `events`, started or not. */
const lastScheduled = (events: readonly Event[]) => {
  const last = events.findLast((event) => event.type === 'step.scheduled');
  assert.ok(last?.type === 'step.scheduled', JSON.stringify(last));
  return last;
};

describe('decide: a batch with no conflict never runs the Blender (#1402)', () => {
  it('passes the Blender over after the fix step and schedules green', () => {
    const context = contextOf(withBlender);
    const first: Event[] = [
      ...orderedWith('b1', 'pint'),
      {
        type: 'step.scheduled',
        batchId: 'b1',
        stepId: 'implement',
        attempt: 1,
        deadlineAt: inAnHour,
      },
      started('implement', 1),
    ];
    const events = run(context, first, finish('implement', 1, succeeded));
    assert.deepEqual(scheduledSteps(events), ['implement', 'green']);
    assert.ok(events.some((event) => event.type === 'step.skipped' && event.stepId === 'blend'));
  });

  it('sends a failing check to the fix step, as it does without a Blender', () => {
    const context = contextOf(withBlender);
    const events = run(context, atGreen(context), finish('green', 1, failedTests));
    const sent = lastScheduled(events);
    assert.equal(sent.stepId, 'implement');
    assert.deepEqual(sent.route, { from: 'green', why: 'failed' });
  });
});

describe("decide: a conflict at green's base merge goes to the Blender (#1402)", () => {
  it('schedules the Blender with the conflict and its tip, though the batch passed it over', () => {
    const context = contextOf(withBlender);
    const events = run(context, atGreen(context), finish('green', 1, conflicted));
    const sent = lastScheduled(events);
    assert.equal(sent.stepId, 'blend');
    assert.equal(sent.attempt, 1);
    assert.equal(sent.deadlineAt, inAnHour);
    assert.deepEqual(sent.route, {
      from: 'green',
      why: 'failed',
      cause: { kind: 'conflict', tip },
    });
  });

  it('runs green on the merged tree after the Blender, along no route', () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, atGreen(context), finish('green', 1, conflicted)));
    const events = run(context, merging, finish('blend', 1, succeeded));
    const next = lastScheduled(events);
    assert.equal(next.stepId, 'green');
    assert.equal(next.attempt, 2);
    assert.equal(next.route, undefined);
  });

  it("goes back to the fix step when green's checks fail on the merged tree, with the failing checks' route", () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, atGreen(context), finish('green', 1, conflicted)));
    const merged = begin(run(context, merging, finish('blend', 1, succeeded)));
    const sent = lastScheduled(run(context, merged, finish('green', 2, failedTests)));
    assert.equal(sent.stepId, 'implement');
    assert.deepEqual(sent.route, { from: 'green', why: 'failed' });
  });

  it('is Stuck on the conflict once the conflict rounds are used, three of them', () => {
    const context = contextOf(withBlender);
    let events = atGreen(context);
    for (const round of [1, 2, 3]) {
      events = begin(run(context, events, finish('green', round, conflicted)));
      assert.equal(lastScheduled(events).stepId, 'blend');
      events = begin(run(context, events, finish('blend', round, succeeded)));
      assert.equal(lastScheduled(events).stepId, 'green');
    }
    const stuck = run(context, events, finish('green', 4, conflicted)).at(-1);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.deepEqual(stuck.reason, {
      kind: 'blocked',
      stepId: 'green',
      blockerKind: 'divergence',
      summary,
    });
  });

  it("still sends a conflict to the Blender once green's failing-check rounds are used", () => {
    const context = contextOf(withBlender);
    let events = atGreen(context);
    for (const round of [1, 2]) {
      events = begin(run(context, events, finish('green', round, failedTests)));
      assert.equal(lastScheduled(events).stepId, 'implement');
      events = begin(run(context, events, finish('implement', round + 1, succeeded)));
      assert.equal(lastScheduled(events).stepId, 'green');
    }
    const sent = lastScheduled(run(context, events, finish('green', 3, conflicted)));
    assert.equal(sent.stepId, 'blend');
  });

  it("is Stuck on the Blender's findings when it cannot combine a hunk, and never goes back to the fix step", () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, atGreen(context), finish('green', 1, conflicted)));
    const events = run(
      context,
      merging,
      finish('blend', 1, {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'src/a.ts hunk 2 needs the batch own logic rewritten',
      }),
    );
    const stuck = events.at(-1);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(stuck));
    assert.equal(stuck.reason.kind, 'blocked');
    assert.deepEqual(scheduledSteps(events), ['implement', 'green', 'blend']);
  });

  it('sends a conflict to the fix step in a recipe without a Blender, as before: regression test', () => {
    const context = contextOf(withoutBlender);
    const sent = lastScheduled(run(context, atGreen(context), finish('green', 1, conflicted)));
    assert.equal(sent.stepId, 'implement');
    assert.deepEqual(sent.route, {
      from: 'green',
      why: 'failed',
      cause: { kind: 'conflict', tip },
    });
  });
});

describe('decide: the steps after green when they never checked the tree before the Blender merged (#1402)', () => {
  const BASE = 'a'.repeat(40);
  const FIRST = 'c'.repeat(40);
  const SECOND = 'd'.repeat(40);

  it('runs the mutants after a first conflict at green though the merge left the batch change the same', () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, atGreen(context), finish('green', 1, conflicted)));
    const merged = begin(
      run(
        context,
        merging,
        finish('blend', 1, { kind: 'succeeded', output: { ownChange: 'same' } }),
      ),
    );
    const events = run(context, merged, finish('green', 2, succeeded));
    assert.equal(lastScheduled(events).stepId, 'mutants');
    assert.equal(lastScheduled(events).attempt, 1);
    assert.ok(!scheduledSteps(events).includes(OPEN));
  });

  it("runs the mutants again after a conflict at green that followed a fix round of the taste's findings which committed, though the merge left the batch change the same", () => {
    const context = contextOf(withBlender);
    // The mutants and the taste checked FIRST; the Taster's findings sent the fix step, which
    // committed SECOND on top of it: no step after green has read that commit.
    const tasted: Event[] = [
      ...orderedWith('b1', 'pint'),
      scheduledAttempt('implement', 1),
      startedAttempt('implement', 1, BASE),
      succeededAttempt('implement', 1, FIRST),
      { type: 'step.skipped', batchId: 'b1', stepId: 'blend', when: 'it runs only when sent' },
      scheduledAttempt('green', 1),
      startedAttempt('green', 1, FIRST),
      succeededAttempt('green', 1, undefined, true),
      scheduledAttempt('mutants', 1),
      startedAttempt('mutants', 1, FIRST),
      succeededAttempt('mutants', 1),
      scheduledAttempt('taste', 1),
      startedAttempt('taste', 1, FIRST),
      foundFindingsAttempt('taste', 1),
      scheduledAttempt('implement', 2, { from: 'taste', why: 'findings' }),
      startedAttempt('implement', 2, FIRST),
    ];
    const fixed = run(context, tasted, {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'implement',
      attempt: 2,
      ending: succeeded,
      tip: SECOND,
    });
    assert.equal(lastScheduled(fixed).stepId, 'green');
    const merging = begin(run(context, begin(fixed), finish('green', 2, conflicted)));
    assert.equal(lastScheduled(merging).stepId, 'blend');
    const merged = begin(
      run(
        context,
        merging,
        finish('blend', 1, { kind: 'succeeded', output: { ownChange: 'same' } }),
      ),
    );
    const events = run(context, merged, finish('green', 3, succeeded));
    assert.equal(lastScheduled(events).stepId, 'mutants');
    assert.equal(lastScheduled(events).attempt, 2);
    assert.ok(!scheduledSteps(events).includes(OPEN));
  });
});

describe('decide: a conflict on an open pull request goes to the Blender (#1402)', () => {
  const files = ['src/a.ts', 'logo.png'];
  /** The batch brewed, opened its pull request and is On tap, a conflict with the base recorded. */
  const onTap: Event[] = [
    ...orderedWith('b1', 'pint'),
    scheduledOf('b1', 'implement', 1),
    ...stepOf('b1', 'implement', 1),
    { type: 'step.skipped', batchId: 'b1', stepId: 'blend', when: 'it runs only when sent' },
    scheduledOf('b1', 'green', 1),
    ...stepOf('b1', 'green', 1),
    scheduledOf('b1', 'mutants', 1),
    ...stepOf('b1', 'mutants', 1),
    scheduledOf('b1', 'taste', 1),
    ...stepOf('b1', 'taste', 1),
    scheduledOf('b1', OPEN, 1),
    pushed('b1', firstHead),
    { type: 'effect.applied', key: JSON.stringify(['b1', 'pull_request']), result: fixPullRequest },
    ...stepOf('b1', OPEN, 1, { pullRequest: fixPullRequest }),
    { type: 'batch.on_tap', batchId: 'b1', pullRequests: [fixPullRequest] },
    baseChecked('b1', firstHead, tip, { conflicts: files }),
  ];
  const fix: Command = {
    kind: 'fix_pull_request',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head: firstHead,
    cause: { kind: 'conflict', tip },
  };
  const route = {
    from: OPEN,
    why: 'pull_request',
    pullRequest: fixPullRequest,
    head: firstHead,
    cause: 'conflict',
    tip,
  };

  it('schedules the Blender with the conflict and its tip, not the fix step', () => {
    const context = contextOf(withBlender);
    const sent = lastScheduled(run(context, onTap, fix));
    assert.equal(sent.stepId, 'blend');
    assert.equal(sent.attempt, 1);
    assert.deepEqual(sent.route, route);
  });

  it('goes from the Blender through green, the mutants and the taste to the pull request step as its second attempt, though the merge looks the same', () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, onTap, fix));
    const merged = begin(
      run(
        context,
        merging,
        finish('blend', 1, { kind: 'succeeded', output: { ownChange: 'same' } }),
      ),
    );
    assert.equal(lastScheduled(merged).stepId, 'green');
    const checked = begin(run(context, merged, finish('green', 2, succeeded)));
    const mutated = begin(run(context, checked, finish('mutants', 2, succeeded)));
    const events = run(context, mutated, finish('taste', 2, succeeded));
    const next = lastScheduled(events);
    assert.equal(next.stepId, OPEN);
    assert.equal(next.attempt, 2);
    assert.deepEqual(scheduledSteps(events).slice(-5), [
      'blend',
      'green',
      'mutants',
      'taste',
      OPEN,
    ]);
  });

  it('runs the mutants after the Blender though green had to be tried again', () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, onTap, fix));
    const merged = begin(
      run(
        context,
        merging,
        finish('blend', 1, { kind: 'succeeded', output: { ownChange: 'same' } }),
      ),
    );
    // Green's attempt after the Blender read nothing (its deadline killed it), so it runs again.
    const killed = { kind: 'failed', retryable: true, reason: 'deadline passed' } as const;
    const again = begin(run(context, merged, finish('green', 2, killed)));
    assert.equal(lastScheduled(again).stepId, 'green');
    const events = run(context, again, finish('green', 3, succeeded));
    assert.equal(lastScheduled(events).stepId, 'mutants');
  });

  it("runs the mutants and the taste again before the pull request when the merge changed the batch's own lines", () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, onTap, fix));
    const merged = begin(
      run(
        context,
        merging,
        finish('blend', 1, { kind: 'succeeded', output: { ownChange: 'differs' } }),
      ),
    );
    const events = run(context, merged, finish('green', 2, succeeded));
    assert.equal(lastScheduled(events).stepId, 'mutants');
  });

  it('runs the mutants and the taste again when the merge measured nothing: a change not known to be the same differs', () => {
    const context = contextOf(withBlender);
    const merging = begin(run(context, onTap, fix));
    const merged = begin(
      run(context, merging, finish('blend', 1, { kind: 'succeeded', output: null })),
    );
    const events = run(context, merged, finish('green', 2, succeeded));
    assert.equal(lastScheduled(events).stepId, 'mutants');
  });

  it('sends the conflict to the fix step in a recipe without a Blender, as before: regression test', () => {
    const context = contextOf(withoutBlender);
    const plain = onTap.filter((event) => event.type !== 'step.skipped');
    const sent = lastScheduled(run(context, plain, fix));
    assert.equal(sent.stepId, 'implement');
    assert.deepEqual(sent.route, route);
  });
});
