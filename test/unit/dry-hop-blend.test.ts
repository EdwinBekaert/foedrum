// Dry-hop sends a conflict with the base to the Blender, as nip and deep-brew do (ADR 1565): the
// default recipe as the engine loads it, driven through decide with plain events (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { attemptEvents } from '../helpers/attempt-events.ts';
import { eventBuilders } from '../helpers/events.ts';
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

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const context = (): Context => {
  const loaded = loadRecipes(noFiles);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return {
    now: new Date('2026-10-15T12:00:00.000Z'),
    reminderMs: 48 * 3_600_000,
    routingMs: 3_600_000,
    recipes: loaded.recipes,
  };
};

const dryHop = (): Recipe => context().recipes.find('dry-hop') ?? assert.fail('no recipe dry-hop');

const TASTERS = ['acceptance', 'test-design', 'design-conformance'];
const succeeded = { kind: 'succeeded', output: null } as const;
const conflicted = {
  kind: 'blocked',
  blockerKind: 'divergence',
  summary: 'conflicts with main in test/a.test.ts',
  conflict: { tip: baseTip },
} as const;

const run = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context());
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...(decision.events as Event[])];
};

const scheduledAfter = (before: readonly Event[], after: readonly Event[]) =>
  after.slice(before.length).flatMap((event) => (event.type === 'step.scheduled' ? [event] : []));

/** `events` with the attempt the latest decision scheduled started and finished as `ending`. */
const finished = (
  events: readonly Event[],
  ending: Extract<Command, { kind: 'finish' }>['ending'],
): Event[] => {
  const last = events.findLast((event) => event.type === 'step.scheduled');
  assert.ok(last?.type === 'step.scheduled', JSON.stringify(last));
  const { stepId, attempt } = last;
  const started = [...events, ...stepOf('b1', stepId, attempt).slice(0, 1)];
  return run(started, { kind: 'finish', batchId: 'b1', stepId, attempt, ending });
};

/** Batch b1 of dry-hop with the map done and the polish running its first attempt. */
const polishing: Event[] = [
  ...orderedWith('b1', 'dry-hop'),
  scheduledOf('b1', 'map', 1),
  ...stepOf('b1', 'map', 1),
  scheduledOf('b1', 'polish', 1),
];

describe('decide: a dry-hop batch with no conflict passes the Blender over (#1565)', () => {
  it('goes from the polish to green, the blend step skipped', () => {
    const events = finished(polishing, succeeded);
    assert.deepEqual(
      scheduledAfter(polishing, events).map(({ stepId }) => stepId),
      ['green'],
    );
    assert.ok(events.some((event) => event.type === 'step.skipped' && event.stepId === 'blend'));
  });
});

describe("decide: a conflict at dry-hop's green goes to the Blender (#1565)", () => {
  it('goes to blend with the conflict, then green on the merged tree, then the Tasters', () => {
    const atGreen = finished(polishing, succeeded);
    const sent = finished(atGreen, conflicted);
    const [blend] = scheduledAfter(atGreen, sent);
    assert.equal(blend?.stepId, 'blend');
    assert.deepEqual(blend.route, {
      from: 'green',
      why: 'failed',
      cause: { kind: 'conflict', tip: baseTip },
    });
    const merged = finished(sent, succeeded);
    assert.deepEqual(
      scheduledAfter(sent, merged).map(({ stepId, attempt }) => [stepId, attempt]),
      [['green', 2]],
    );
    const checked = finished(merged, succeeded);
    assert.deepEqual(
      scheduledAfter(merged, checked).map(({ stepId }) => stepId),
      TASTERS,
    );
  });

  it('sends a failing check to the polish, as before: regression test', () => {
    const atGreen = finished(polishing, succeeded);
    const failed = { kind: 'failed', retryable: false, reason: 'tests fail' } as const;
    const [sent] = scheduledAfter(atGreen, finished(atGreen, failed));
    assert.equal(sent?.stepId, 'polish');
    assert.deepEqual(sent.route, { from: 'green', why: 'failed' });
  });
});

describe("decide: a conflict on dry-hop's open pull request goes to the Blender (#1565)", () => {
  const onTap: Event[] = [
    ...orderedWith('b1', 'dry-hop'),
    scheduledOf('b1', 'map', 1),
    ...stepOf('b1', 'map', 1),
    scheduledOf('b1', 'polish', 1),
    ...stepOf('b1', 'polish', 1),
    eventBuilders['step.skipped']({
      batchId: 'b1',
      stepId: 'blend',
      when: 'it runs only when sent',
    }),
    scheduledOf('b1', 'green', 1),
    ...stepOf('b1', 'green', 1),
    ...TASTERS.flatMap((taster) => [scheduledOf('b1', taster, 1), ...stepOf('b1', taster, 1)]),
    scheduledOf('b1', OPEN, 1),
    pushed('b1', firstHead),
    eventBuilders['effect.applied']({
      key: JSON.stringify(['b1', 'pull_request']),
      result: fixPullRequest,
    }),
    ...stepOf('b1', OPEN, 1, { pullRequest: fixPullRequest }),
    eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
    baseChecked('b1', firstHead, baseTip, { conflicts: ['test/a.test.ts'] }),
  ];

  it('schedules blend with the conflict and its tip, not the polish', () => {
    const fix: Command = {
      kind: 'fix_pull_request',
      batchId: 'b1',
      pullRequest: fixPullRequest,
      head: firstHead,
      cause: { kind: 'conflict', tip: baseTip },
    };
    const events = run(onTap, fix);
    const [sent] = scheduledAfter(onTap, events);
    assert.equal(sent?.stepId, 'blend');
    assert.deepEqual(sent.route, {
      from: OPEN,
      why: 'pull_request',
      pullRequest: fixPullRequest,
      head: firstHead,
      cause: 'conflict',
      tip: baseTip,
    });
  });
});

describe("dry-hop's conflict rounds on the open pull request (#1565)", () => {
  const ofChecks: ScheduleRoute = {
    from: OPEN,
    why: 'pull_request',
    pullRequest: fixPullRequest,
    head: firstHead,
  };
  const ofConflict: ScheduleRoute = { ...ofChecks, cause: 'conflict', tip: baseTip };
  const batchAfter = (...rounds: Event[][]) => {
    const batch = fold([
      ...orderedWith('12-1', 'dry-hop'),
      ...attemptEvents('polish', 1),
      ...attemptEvents('green', 1),
      ...attemptEvents(OPEN, 1),
      ...rounds.flat(),
    ]).batches.get('12-1');
    return batch ?? assert.fail('no batch 12-1');
  };

  it("still sends a conflict to blend once onPullRequestFail's two rounds are used", () => {
    const batch = batchAfter(
      attemptEvents('polish', 2, ofChecks),
      attemptEvents('polish', 3, ofChecks),
    );
    assert.equal(dryHop().rounds(batch, OPEN, 'pull_request'), 2);
    assert.equal(dryHop().loopBack(batch, OPEN, 'pull_request'), undefined);
    assert.equal(dryHop().rounds(batch, OPEN, 'conflict'), 0);
    assert.equal(dryHop().loopBack(batch, OPEN, 'conflict'), 'blend');
  });

  it('stops at its own three rounds, and leaves the failing checks theirs', () => {
    const batch = batchAfter(
      attemptEvents('blend', 1, ofConflict),
      attemptEvents('blend', 2, ofConflict),
      attemptEvents('blend', 3, ofConflict),
    );
    assert.equal(dryHop().rounds(batch, OPEN, 'conflict'), 3);
    assert.equal(dryHop().loopBack(batch, OPEN, 'conflict'), undefined);
    assert.equal(dryHop().rounds(batch, OPEN, 'pull_request'), 0);
    assert.equal(dryHop().loopBack(batch, OPEN, 'pull_request'), 'polish');
  });
});
