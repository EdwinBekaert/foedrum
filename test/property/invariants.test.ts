// Invariants I1–I6 (docs/design/engine/invariants.md) over generated engine scenarios
// (test/helpers/property.ts).

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { type Command, decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { Lease } from '../../src/engine/event-store.ts';
import { emptyState, fold, type Lane } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { worktreeClaims } from '../../src/engine/worktree-claims.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { AttemptEffectKey } from '../../src/schemas/store.ts';
import { human, seededRandom } from '../helpers/event-sequences.ts';
import { eventBuilders } from '../helpers/events.ts';
import { forEachSeed, invariantsInScenarios, runsIn } from '../helpers/property.ts';
import {
  type Engine,
  farFuture,
  isLive,
  recipes,
  reminderMs,
  routingMs,
  running,
} from '../helpers/simulation.ts';

// Resumed attempts: an attempt that resumes a session runs in the worktree of the
// attempt that started it, so its lease claims that worktree. Logs of attempts that resume earlier
// sessions of their step, in chains, keeping the session's id or taking a new one; the latest
// attempt of a step, when it runs, holds the step's one live lease.
it('I2 with resumed attempts: each live lease claims the worktree it runs in and no other, and no other lease claims it', () =>
  forEachSeed(200, (seed) => {
    const random = seededRandom(seed);
    const at = '2026-10-15T13:00:00.000Z';
    const events: Event[] = [];
    const leases: Lease[] = [];
    // The worktree each live lease's attempt runs in, by its attempt key.
    const runsIn = new Map<string, string>();
    for (const batchId of ['4-1', '5-1'].slice(0, 1 + random.int(2))) {
      events.push(eventBuilders['batch.ordered']({ batchId, order: { issue: 4 }, routeBy: at }));
      for (const stepId of ['tests', 'implement'].slice(0, 1 + random.int(2))) {
        const sessions: { id: string; worktree: string }[] = [];
        const attempts = 1 + random.int(5);
        for (let attempt = 1; attempt <= attempts; attempt++) {
          const own = `work/${batchId}/${stepId}/${attempt}`;
          const resumed =
            sessions.length > 0 && random.chance(0.6) ? random.pick(sessions) : undefined;
          const id =
            resumed !== undefined && random.chance(0.3)
              ? resumed.id
              : `s${batchId}${stepId}${attempt}`;
          const worktree = resumed?.worktree ?? own;
          sessions.push({ id, worktree });
          const ref = { batchId, stepId, attempt };
          events.push(
            eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
            eventBuilders['step.started']({
              at: '2026-10-15T12:00:00.000Z',
              ...ref,
              session: {
                id,
                agent: 'claude_sub',
                ...(resumed === undefined ? {} : { resumes: resumed.id }),
                worktree,
              },
              ...(resumed === undefined
                ? {
                    worktree: {
                      repo: 'acme/app',
                      path: own,
                      branch: `foedrum/${batchId}/${stepId}/${attempt}`,
                      commit: 'a'.repeat(40),
                    },
                  }
                : {}),
            }),
          );
          if (attempt === attempts && random.chance(0.7)) {
            const key = attemptKey.encode(ref);
            leases.push({ attemptKey: key, owner: 'driver', expiresAt: new Date(at) });
            runsIn.set(key, worktree);
          } else {
            const outcome = { kind: 'failed', retryable: true, reason: 'crash' } as const;
            events.push(
              eventBuilders['step.finished']({ at: '2026-10-15T12:00:00.000Z', ...ref, outcome }),
            );
          }
        }
      }
    }
    const state = fold(events);
    // The worktrees a claimed attempt was given, by the attempt's key.
    const given = new Map<string, string>();
    for (const batch of state.batches.values()) {
      for (const step of batch.steps.values()) {
        for (const attempt of step.attempts.values()) {
          if (attempt.phase === 'scheduled' || attempt.worktree === undefined) continue;
          const key = attemptKey.encode({
            batchId: batch.id,
            stepId: step.id,
            attempt: attempt.attempt,
          });
          given.set(key, attempt.worktree.path);
        }
      }
    }
    const claimedBy = new Map<string, string>();
    for (const lease of leases) {
      const claimed = worktreeClaims(state, [lease]).leased.flatMap((ref) => {
        const path = given.get(attemptKey.encode(ref));
        return path === undefined ? [] : [path];
      });
      const worktree = runsIn.get(lease.attemptKey);
      // Every attempt a lease claims ran in its worktree: its session's chain never leaves it.
      assert.deepEqual(
        claimed,
        [worktree],
        `lease ${lease.attemptKey} claims ${claimed.join(', ')}, not ${worktree} alone`,
      );
      for (const path of claimed) {
        const other = claimedBy.get(path);
        assert.equal(other, undefined, `${path} is claimed by ${other} and ${lease.attemptKey}`);
        claimedBy.set(path, lease.attemptKey);
      }
    }
  }));

const minute = 60_000;

/** Moves a batch on as the intake or a human would, without cancelling it. */
const moveOn = async (engine: Engine, batchId: string, lane: Lane): Promise<void> => {
  switch (lane.kind) {
    case 'ordered':
    case 'conditioning':
      await engine.command({
        kind: 'route',
        batchId,
        recipe: 'pint',
        reason: 'label',
        source: 'label',
      });
      return;
    case 'stuck': {
      const { reason } = lane;
      // A retry would send it back to Ordered, where the next tick could find it late again.
      if (reason.kind === 'routing') {
        await engine.command({
          kind: 'recipe',
          batchId,
          ...human,
          recipe: 'pint',
          reason: 'the router never routed it',
        });
        return;
      }
      await engine.command(
        reason.kind === 'needs_input'
          ? {
              kind: 'answer',
              batchId,
              ...human,
              answers: reason.questions.map(({ q, recommended }) => ({ q, answer: recommended })),
            }
          : { kind: 'retry', batchId, ...human },
      );
      return;
    }
    // Brewing moves on by itself: the attempt ends, or the supervisor ends it.
    case 'brewing':
    case 'on_tap':
    case 'cancelled':
      return;
    default: {
      const unhandled: never = lane;
      throw new Error(`Unhandled lane ${JSON.stringify(unhandled)}`);
    }
  }
};

/** Every batch that is not terminal can be cancelled at once. */
const cancellable = (engine: Engine): void => {
  const context = { now: engine.now(), recipes, reminderMs, routingMs };
  for (const batch of engine.state().batches.values()) {
    if (!isLive(batch)) continue;
    const cancel: Command = { kind: 'cancel', batchId: batch.id, ...human };
    assert.equal(decide(engine.state(), cancel, context).kind, 'accepted', batch.id);
  }
};

/** The session ids recorded after a start, over the scenarios the invariants play. */
let recordedIds = 0;

// One play of each scenario checks every invariant; I6 goes last, since its atEnd moves the
// engine on.
const holds = invariantsInScenarios({
  I1: {
    afterMove: (engine, move) => {
      // Times as the events write them, so a failure reads like the events it lists.
      const iso = (at: string | Date): string => new Date(at).toISOString();
      const pending = new Map(
        engine.store
          .batchesPastDeadline(farFuture)
          .map((due) => [due.batchId, iso(due.deadlineAt)]),
      );
      for (const batch of engine.state().batches.values()) {
        const { lane } = batch;
        const deadline = pending.get(batch.id);
        switch (lane.kind) {
          case 'brewing': {
            // One attempt in flight, or one per child of a parallel group that has not ended;
            // none at all would be a batch sitting silently.
            const attempts = running(batch);
            const [first] = attempts;
            assert.ok(first !== undefined, `brewing batch ${batch.id} runs no attempt`);
            if (attempts.length > 1) {
              const recipe = recipes.find(batch.recipe?.name ?? '');
              const groups = new Set(attempts.map(({ stepId }) => recipe?.group(stepId)));
              assert.ok(
                groups.size === 1 && !groups.has(undefined),
                `brewing batch ${batch.id} runs ${attempts.length} attempts, not all in one parallel group: ${attempts.map(({ stepId }) => stepId).join(', ')}`,
              );
            }
            const earliest = attempts
              .map(({ deadlineAt }) => iso(deadlineAt))
              .sort()
              .at(0);
            assert.equal(
              deadline,
              earliest,
              `the deadline of batch ${batch.id} is its earliest attempt's`,
            );
            break;
          }
          // An ordered batch waits to be routed by its routing deadline.
          case 'ordered':
            assert.equal(
              deadline,
              iso(lane.routeBy),
              `the deadline of batch ${batch.id} is its routing deadline`,
            );
            break;
          case 'conditioning':
          case 'stuck':
            assert.equal(
              deadline,
              iso(lane.remindAt),
              `the deadline of batch ${batch.id} is its reminder`,
            );
            break;
          case 'on_tap':
          case 'cancelled':
            assert.equal(deadline, undefined, `${batch.id} is ${lane.kind}`);
            break;
          default: {
            const unhandled: never = lane;
            throw new Error(`Unhandled lane ${JSON.stringify(unhandled)}`);
          }
        }
        if (move.kind === 'tick' && deadline !== undefined) {
          assert.ok(deadline > iso(engine.now()), `batch ${batch.id} waits ahead after a tick`);
        }
      }
      // A deadline the state does not explain shows as a command the supervisor cannot apply.
      assert.deepStrictEqual(engine.brewing.notices, []);
    },
  },
  I2: {
    afterMove: (engine) => {
      // The store keys leases by attempt, so one per attempt holds by construction, and every
      // attempt works in its own worktree. A step runs one attempt at a time, so a
      // second live lease of a step is an attempt that no longer runs.
      const byStep = new Map<string, string[]>();
      for (const lease of engine.store.currentLeases(engine.now())) {
        const ref = attemptKey.decode(lease.attemptKey);
        assert.ok(ref, `lease ${lease.attemptKey} names an attempt`);
        const step = `${ref.batchId} ${ref.stepId}`;
        byStep.set(step, [...(byStep.get(step) ?? []), lease.attemptKey]);
      }
      for (const [step, keys] of byStep) {
        assert.equal(keys.length, 1, `step ${step} has live leases ${keys.join(', ')}`);
      }
    },
  },
  I3: {
    atEnd: (engine) => {
      const log = engine.events();
      assert.deepStrictEqual(fold(log), engine.state(), 'folded at once and as it grew');
      // A new store from the log as the state branch gives it back: JSON text.
      const replayed = openSqliteEventStore(':memory:');
      try {
        replayed.replay(JSON.parse(JSON.stringify(log)));
        const again = replayed.eventsAfter(0).map(({ event }) => event);
        assert.deepStrictEqual(fold(again), engine.state(), 'the replayed state');
        assert.deepStrictEqual(
          replayed.batchesPastDeadline(farFuture),
          engine.store.batchesPastDeadline(farFuture),
          'the replayed deadlines',
        );
        for (const key of engine.state().effects.keys()) {
          const parts = effectKey.decode(key);
          assert.deepStrictEqual(replayed.findEffect(parts), engine.store.findEffect(parts), key);
        }
      } finally {
        replayed.close();
      }
    },
  },
  I4: {
    atEnd: (engine) => {
      const applied = new Set<string>();
      let state = emptyState;
      for (const event of engine.events()) {
        if (event.type === 'effect.applied') {
          const { key } = event;
          assert.ok(!applied.has(key), `effect ${key} is applied once`);
          applied.add(key);
          const parts = effectKey.decode(key);
          // The scenarios apply effects of attempts only.
          const { batchId, stepId, attempt } = parts as AttemptEffectKey;
          const attempts = state.batches.get(batchId)?.steps.get(stepId)?.attempts;
          assert.ok(attempts?.has(attempt), `effect ${key} is of an attempt the log created`);
          assert.deepStrictEqual(engine.store.findEffect(parts), { result: event.result }, key);
        }
        state = fold([event], state);
      }
    },
  },
  I5: {
    afterMove: (engine, move, before) => {
      if (move.kind !== 'tick') return;
      const now = engine.now().getTime();
      for (const batch of before.batches.values()) {
        const { lane: was } = batch;
        // An ordered batch past its routing deadline.
        if (was.kind === 'ordered' && Date.parse(was.routeBy) <= now) {
          const { lane } = engine.state().batches.get(batch.id) ?? batch;
          assert.equal(lane.kind, 'stuck', `batch ${batch.id} after the tick`);
          assert.equal(lane.reason.kind, 'routing', `why batch ${batch.id} is stuck`);
          continue;
        }
        // Only a brewing batch runs attempts: a cancelled one keeps its last attempt unfinished.
        if (batch.lane.kind !== 'brewing') continue;
        const late = running(batch).filter((attempt) => Date.parse(attempt.deadlineAt) <= now);
        if (late.length === 0) continue;
        const { lane } = engine.state().batches.get(batch.id) ?? batch;
        assert.equal(lane.kind, 'stuck', `batch ${batch.id} after the tick`);
        assert.equal(lane.reason.kind, 'deadline_passed', `why batch ${batch.id} is stuck`);
      }
    },
  },
  // No invariant of its own: it counts what the others are checked on.
  lateIds: {
    atEnd: (engine) => {
      recordedIds += engine.store
        .eventsAfter(0)
        .filter(({ event }) => (event.type as string) === 'attempt.session').length;
    },
  },
  I6: {
    // Cancelled, from every state a scenario reaches.
    afterMove: cancellable,
    atEnd: async (engine) => {
      // On tap from where the scenario ends, without cancelling: the brewer succeeds from now
      // on, the intake routes, and humans answer or retry.
      engine.playFrom(() => ({ kind: 'succeed' }));
      for (let round = 0; round < 10; round++) {
        const live = [...engine.state().batches.values()].filter(isLive);
        if (live.length === 0) return;
        for (const { id, lane } of live) await moveOn(engine, id, lane);
        // Past every deadline and lease, so a hanging or lost attempt ends.
        await engine.tick(61 * minute);
      }
      const live = [...engine.state().batches.values()].filter(isLive);
      assert.deepStrictEqual(
        live.map((batch) => `${batch.id} ${batch.lane.kind}`),
        [],
        'batches that never went on tap',
      );
    },
  },
});

// The invariants below see a session id recorded after a start only when the log takes its event.
// A replayed seed, or a run of fewer seeds than the default, may hold no such attempt.
it('records session ids of attempts under way in the scenarios the invariants play', async () => {
  await holds('lateIds');
  const fewSeeds = process.env.FOEDRUM_SEED !== undefined || runsIn(process.env, 15) < 15;
  assert.ok(fewSeeds || recordedIds > 0, 'no scenario recorded attempt.session');
});

it('I1: every non-terminal batch has exactly one pending action with a deadline', () =>
  holds('I1'));
it('I2: at most one live lease per attempt and per worktree', () => holds('I2'));
it('I3: replaying the log yields identical state', () => holds('I3'));
it('I4: every side effect of an attempt is keyed (batch, step, attempt, effect) and applied at most once', () =>
  holds('I4'));
it('I5: a batch past its deadline becomes stuck within one supervisor tick', () => holds('I5'));
it('I6: from every reachable state, a terminal state is reachable', () => holds('I6'));
