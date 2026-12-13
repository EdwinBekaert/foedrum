// A brewer that is held to a commit may end with an explicit "nothing to change": an out doc that
// is blocked with the blocker kind `unchanged` and its reason as the summary (#1689). It stops the
// batch with its own blocker kind, not the divergence stop of a `done` with no commit (ADR 0074),
// which stays for a brewer that claims work it did not do. The Gauger, the Cellarman and the
// Blender are settled with the limits the real plan gives them on the default recipes, by the
// runner's `settleAttempt`, and the ending is played through `decide`.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type Command, type Context, decide, type Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { baseTip, orderedWith, scheduled, step } from '../helpers/open-pull-request.ts';
import { stepLimits } from '../helpers/step-limits.ts';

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

const BASE = 'a'.repeat(40);
const TESTS = 'b'.repeat(40);
const REASON = 'the tests already pass on the committed code';

/** The batch of the default deep-brew recipe. */
const head: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 100 },
    routeBy: '2026-12-31T00:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
];

/** The Gauger's attempt, started at BASE. */
const gauging: Event[] = [...head, scheduledAttempt('gauge', 1), startedAttempt('gauge', 1, BASE)];

/** The Cellarman's attempt, started at the tip of the Gauger's round and its red proof. */
const implementing: Event[] = [
  ...head,
  scheduledAttempt('gauge', 1),
  startedAttempt('gauge', 1, BASE),
  succeededAttempt('gauge', 1, TESTS),
  scheduledAttempt('red', 1),
  startedAttempt('red', 1, TESTS),
  succeededAttempt('red', 1, undefined, true),
  scheduledAttempt('taste-tests', 1),
  startedAttempt('taste-tests', 1, TESTS),
  succeededAttempt('taste-tests', 1),
  scheduledAttempt('implement', 1),
  startedAttempt('implement', 1, TESTS),
];

const run = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context());
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...(decision.events as Event[])];
};

/** `events` with the attempt the latest decision scheduled started and finished as `ending`. */
const finished = (events: readonly Event[], ending: Ending): Event[] => {
  const last = events.findLast((event) => event.type === 'step.scheduled');
  assert.ok(last?.type === 'step.scheduled', JSON.stringify(last));
  const { stepId, attempt } = last;
  const started = [...events, ...step('b1', stepId, attempt).slice(0, 1)];
  return run(started, { kind: 'finish', batchId: 'b1', stepId, attempt, ending });
};

/** The Blender's attempt of a dry-hop batch whose green conflicted with the base, started at BASE. */
const blending = (): Event[] => {
  const polishing: Event[] = [
    ...orderedWith('b1', 'dry-hop'),
    scheduled('b1', 'map', 1),
    ...step('b1', 'map', 1),
    scheduled('b1', 'polish', 1),
  ];
  const atGreen = finished(polishing, { kind: 'succeeded', output: null });
  const sent = finished(atGreen, {
    kind: 'blocked',
    blockerKind: 'divergence',
    summary: 'conflicts with main in test/a.test.ts',
    conflict: { tip: baseTip },
  });
  return [...sent, startedAttempt('blend', 1, BASE)];
};

/** A brewer that is held to a commit: its step, the batch at its first attempt, and the commit it started at. */
const brewers = [
  { name: 'Gauger', stepId: 'gauge', events: gauging, start: BASE },
  { name: 'Cellarman', stepId: 'implement', events: implementing, start: TESTS },
  { name: 'Blender', stepId: 'blend', events: blending(), start: BASE },
] as const;

/** What settles the attempt: a clean exit, `doc`, and `commits` made since the worktree started. */
const settled = (
  events: readonly Event[],
  stepId: string,
  frontmatter: Record<string, unknown>,
  commits = 0,
): Ending => {
  const facts: AttemptFacts = {
    exit: { kind: 'exited', code: 0 },
    outDoc: outDoc(frontmatter),
    commits: { kind: 'counted', count: commits },
    denials: 0,
    deniedTools: [],
    turns: 3,
  };
  return settleAttempt(facts, stepLimits(events, stepId, 1));
};

/** The lane of batch b1 after attempt 1 of `stepId` ended as `ending`. */
const laneAfter = (events: readonly Event[], stepId: string, ending: Ending) => {
  const after = run(events, { kind: 'finish', batchId: 'b1', stepId, attempt: 1, ending });
  const batch = fold(after).batches.get('b1');
  assert.ok(batch !== undefined, 'batch b1 is not in the state');
  return batch.lane;
};

/** What a person may do at a stop that is neither a findings stop nor a question. */
const OPTIONS = ['retry', 'skip', 'recipe', 'rewind', 'cancel'];

describe('a brewer that ends with nothing to change (#1689)', () => {
  for (const { name, stepId, events, start } of brewers) {
    describe(`the ${name}`, () => {
      const unchanged = {
        status: 'blocked',
        blockerKind: 'unchanged',
        summary: REASON,
        assumptions: [],
      };

      it('ends blocked on `unchanged`, with its reason as the summary and no commit made', () => {
        assert.deepStrictEqual(settled(events, stepId, unchanged), {
          kind: 'blocked',
          blockerKind: 'unchanged',
          summary: REASON,
        });
      });

      it('stops the batch with its own blocker kind, not the divergence, and keeps its reason', () => {
        const ending = settled(events, stepId, unchanged);
        const lane = laneAfter(events, stepId, ending);
        assert.equal(lane.kind, 'stuck', JSON.stringify(lane));
        if (lane.kind !== 'stuck') return;
        assert.deepStrictEqual(lane.reason, {
          kind: 'blocked',
          stepId,
          blockerKind: 'unchanged',
          summary: REASON,
        });
        assert.deepStrictEqual(lane.options, OPTIONS);
      });

      // A Gauger's or a Cellarman's done with no commit succeeds, since the red proof and his quick
      // checks hold it; the Blender's is still the divergence.
      const nothingDone = { status: 'done', summary: REASON, assumptions: [] };
      if (name === 'Blender') {
        it('a done out doc that says nothing to change, with no commit, is still the divergence: regression test', () => {
          assert.deepStrictEqual(settled(events, stepId, nothingDone), {
            kind: 'blocked',
            blockerKind: 'divergence',
            summary: `the out doc says done, but the brewer made no commit since ${start.slice(0, 7)}: ${REASON}`,
          });
        });
      } else {
        it('a done out doc that says nothing to change, with no commit, succeeds', () => {
          const ending = settled(events, stepId, nothingDone);
          assert.equal(ending.kind, 'succeeded', JSON.stringify(ending));
        });
      }

      it('is refused as a retryable failure when the brewer made commits, as the Finer is', () => {
        assert.deepStrictEqual(settled(events, stepId, unchanged, 2), {
          kind: 'failed',
          retryable: true,
          reason: `the out doc says nothing to change, but the brewer made 2 commits since ${start.slice(0, 7)}`,
        });
        assert.deepStrictEqual(settled(events, stepId, unchanged, 1), {
          kind: 'failed',
          retryable: true,
          reason: `the out doc says nothing to change, but the brewer made 1 commit since ${start.slice(0, 7)}`,
        });
      });

      if (name === 'Blender') {
        it('a done out doc with no commit stops the batch on the divergence with the same options: regression test', () => {
          const ending = settled(events, stepId, nothingDone);
          const lane = laneAfter(events, stepId, ending);
          assert.equal(lane.kind, 'stuck', JSON.stringify(lane));
          if (lane.kind !== 'stuck') return;
          assert.equal(lane.reason.kind === 'blocked' && lane.reason.blockerKind, 'divergence');
          assert.deepStrictEqual(lane.options, OPTIONS);
        });
      } else {
        it('a done out doc with no commit leaves the batch brewing, on to its next step', () => {
          const ending = settled(events, stepId, nothingDone);
          assert.equal(laneAfter(events, stepId, ending).kind, 'brewing');
        });
      }
    });
  }

  it('is not refused for the commits of a step that is not held to a commit', () => {
    const ending = settled(
      implementing,
      'taste-tests',
      { status: 'blocked', blockerKind: 'unchanged', summary: REASON, assumptions: [] },
      2,
    );
    assert.deepStrictEqual(ending, { kind: 'blocked', blockerKind: 'unchanged', summary: REASON });
  });
});
