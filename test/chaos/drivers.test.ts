// Two drivers on one store, each told to take every batch, killed at random points and restarted
// (#107, ADR 0044), with batches handed from one to the other mid-transaction (ADR 0124): each
// attempt is started by one of them at most once, only under its batch's lease, and no effect is
// applied twice. The run count is FOEDRUM_RUNS, as for restarts.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import {
  type ChaosChecks,
  type ChaosEngine,
  type ChaosRun,
  fakeCodeHost,
  killPlan,
  openChaosEngine,
  runChaos,
} from '../helpers/chaos.ts';
import { nothingLeftWaiting, restsWithEffectsOnce, theLogHolds } from '../helpers/chaos-checks.ts';
import { type ChaosSchedule, holdsAcrossKills, trialChaos } from '../helpers/chaos-shrink.ts';
import { generateScenario, human, recording, type Scenario } from '../helpers/event-sequences.ts';

const drivers = ['cellar', 'session'] as const;

/** Each attempt started at most once, by one driver: a retry is an attempt of its own. */
const startsOnce = ({ engine }: ChaosRun): void => {
  const by = new Map<string, string>();
  for (const { kind, key, driver } of engine.acts) {
    if (kind !== 'start') continue;
    assert.equal(by.get(key), undefined, `attempt ${key} started by ${by.get(key)} and ${driver}`);
    by.set(key, driver);
  }
};

/** A driver starts an attempt or applies an effect only while it holds the batch's live lease. */
const underItsLease = ({ engine }: ChaosRun): void => {
  for (const { driver, kind, key, held } of engine.acts) {
    assert.ok(held, `${driver} made ${kind} ${key} without the lease of its batch`);
  }
};

/** No two `applyEffect` calls for one key overlap (ADR 0033). */
const noOverlap = ({ host }: ChaosRun): void => {
  assert.deepStrictEqual(host.overlaps, [], 'calls for one effect key overlapped');
};

/** A driver that starts again under its owner holds the batches its owner's live leases name. */
const drivesOnItsBatches = ({ engine }: ChaosRun): void => {
  for (const { driver, leased, held } of engine.resumes) {
    assert.deepStrictEqual(held, [...leased].sort(), `${driver} started again holding its batches`);
  }
};

/** What two drivers and a terminal writing to one store must keep: after every move, and at the end. */
const competing = (run: ChaosRun): void => {
  startsOnce(run);
  underItsLease(run);
  noOverlap(run);
  theLogHolds(run);
  drivesOnItsBatches(run);
};

/** Who started each attempt, by attempt key. */
const starters = (engine: ChaosEngine): Map<string, string> =>
  new Map(
    engine.acts.flatMap(({ kind, key, driver }) => (kind === 'start' ? [[key, driver]] : [])),
  );

/**
 * The attempts lost when their lease expired, with the owner of that lease (the supervisor names
 * it, ADR 0027) and the driver that started their retry, if one did.
 */
const lostAndRetried = (engine: ChaosEngine): { lost: string; retry: string | undefined }[] => {
  const by = starters(engine);
  return engine.events().flatMap((event) => {
    if (event.type !== 'step.finished' || event.outcome.kind !== 'failed') return [];
    const lost = /^the attempt was lost: the lease of (\S+) expired/.exec(
      event.outcome.reason,
    )?.[1];
    if (lost === undefined) return [];
    const { batchId, stepId, attempt } = event;
    return [{ lost, retry: by.get(attemptKey.encode({ batchId, stepId, attempt: attempt + 1 })) }];
  });
};

/** The takeovers the terminal made as a driver began a transaction (ADR 0124). */
const takenOver = (engine: ChaosEngine) =>
  engine.interjections.filter(({ accepted, command }) => accepted && command.kind === 'take_over');

/** What the runs with two drivers must reach between them, each asked of one finished run. */
const goals: Readonly<Record<string, (engine: ChaosEngine) => boolean>> = {
  // Two drivers competing for one batch.
  'a driver found the other holding a batch it wanted': (engine) => engine.contests.length > 0,
  ...Object.fromEntries(
    drivers.flatMap((driver) => [
      [
        `${driver} started an attempt`,
        (engine: ChaosEngine) => [...starters(engine).values()].includes(driver),
      ],
      [
        `${driver} applied an effect`,
        (engine: ChaosEngine) =>
          engine.acts.some((act) => act.driver === driver && act.kind === 'apply'),
      ],
    ]),
  ),
  // A driver killed while it holds a batch, its brewer running on: killed, not only stalled.
  'a batch taken over from a driver that was killed': (engine) =>
    engine.takeovers.some(({ why }) => why === 'killed'),
  'an attempt lost with a driver that was killed, retried by the other': (engine) => {
    const killed = new Set(
      engine.downs.flatMap(({ driver, why }) => (why === 'killed' ? [driver] : [])),
    );
    return lostAndRetried(engine).some(
      ({ lost, retry }) => killed.has(lost) && retry !== undefined && retry !== lost,
    );
  },
  // A driver that loses its batch while an attempt runs: it stops the run, and starts or applies
  // nothing more there (underItsLease).
  'a driver lost a batch while an attempt of it ran': (engine) =>
    engine.losses.some(({ running }) => running.length > 0),
  'a driver stopped the run of an attempt in a batch it lost': (engine) =>
    engine.stops.some(({ driver, key }) =>
      engine.losses.some((loss) => loss.driver === driver && loss.running.includes(key)),
    ),
  // A terminal command between a driver's read and its append: the command log decides on the
  // latest events, so the driver's command is refused or decided on them, and the log never
  // breaks (every read folds it).
  "a terminal command accepted between a driver's read and its append": (engine) =>
    engine.interjections.some(({ accepted, command }) => accepted && command.kind !== 'take_over'),
  "a driver's command refused after a terminal command came before it": (engine) =>
    engine.moot.length > 0,
  // A takeover between a driver's read and its append (ADR 0124): the driver it took the batch
  // from starts nothing more there (underItsLease), and no effect is applied twice (noOverlap).
  "a batch taken over between a driver's read and its append": (engine) =>
    takenOver(engine).length > 0,
  'a driver lost a batch to a takeover while an attempt of it ran': (engine) =>
    engine.losses.some(
      ({ driver, batchId, running }) =>
        running.length > 0 &&
        takenOver(engine).some(
          ({ command }) =>
            command.kind === 'take_over' && command.from === driver && command.batchId === batchId,
        ),
    ),
  // A driver restarted under its owner: it drives on the batches it held, and its earlier
  // attempts are lost and retried (ADR 0033).
  'a driver started again drove on a batch it held': (engine) =>
    engine.resumes.some(({ driver, held, actsBefore }) =>
      engine.acts
        .slice(actsBefore)
        .some((act) => act.driver === driver && held.includes(act.batchId)),
    ),
  'an attempt of a killed driver lost and retried by it after its restart': (engine) =>
    lostAndRetried(engine).some(
      ({ lost, retry }) => retry === lost && engine.resumes.some(({ driver }) => driver === lost),
    ),
};

/** The checks of every run with two drivers, the coverage runs included. */
const checks: ChaosChecks = {
  afterMove: (run, move, survived) => {
    competing(run);
    restsWithEffectsOnce.afterMove(run, move, survived);
    // A batch whose driver went down is taken over once its lease expired.
    if (move.kind === 'tick' && survived) nothingLeftWaiting(run);
  },
  // The last pass of effects comes after the last move.
  atEnd: (run) => {
    competing(run);
    restsWithEffectsOnce.atEnd(run);
  },
};

describe('two drivers on one store', () => {
  it('start each attempt once, under its batch lease, and apply no effect twice', () =>
    holdsAcrossKills(checks, { drivers }));

  /** How many seeds the coverage test may try before it fails. */
  const maxSeeds = 30;

  // With worktrees a retry resumes the session of the attempt before it, in that attempt's
  // worktree (ADR 0117): two drivers never run two attempts in one worktree at once.
  // Not the removals: a driver that stalls loses its attempt while the run goes on, and ADR 0029
  // lets the worktree of a lost attempt go once its batch ended.
  const oneAtATime = ({ engine }: ChaosRun): void => {
    const twice = (engine.clone?.violations ?? []).filter((what) =>
      / started in .* while /.test(what),
    );
    assert.deepStrictEqual(twice, [], 'no two attempts ran in one worktree at once');
  };
  const inWorktrees: ChaosChecks = {
    afterMove: (run, move, survived) => {
      checks.afterMove?.(run, move, survived);
      oneAtATime(run);
    },
    atEnd: (run) => {
      checks.atEnd?.(run);
      oneAtATime(run);
    },
  };
  const withWorktrees = { drivers, worktrees: true };

  it('hold with worktrees too, where retries resume, never two attempts in one worktree', () =>
    holdsAcrossKills(inWorktrees, withWorktrees));

  // Seed 893091913, shrunk (#1429): cellar's run of implement#3 hangs, cellar stalls and loses
  // the lease, so implement#3 is lost under cellar while its run goes on, and cellar's retry of it
  // resumed the session in the worktree of implement#3, beside that run.
  it('start the retry of a lost attempt fresh while the run of that attempt may still go on', async () => {
    const ref = (stepId: string, attempt: number) => ({ batchId: '1-1', stepId, attempt });
    const schedule: ChaosSchedule = {
      moves: [
        {
          site: 1,
          move: {
            kind: 'command',
            command: { kind: 'order', batchId: '1-1', order: { issue: 1 } },
          },
        },
        {
          site: 21,
          move: {
            kind: 'command',
            command: {
              kind: 'recipe',
              batchId: '1-1',
              ...human,
              recipe: 'flight',
              reason: 'another recipe fits better',
            },
          },
        },
        { site: 22, move: { kind: 'tick', advanceMs: 125 * 60_000 } },
        {
          site: 23,
          move: {
            kind: 'command',
            command: {
              kind: 'recipe',
              batchId: '1-1',
              ...human,
              recipe: 'growler',
              reason: 'another recipe fits better',
            },
          },
        },
        { site: 24, move: { kind: 'tick', advanceMs: 6 * 60_000 } },
        {
          site: 25,
          move: { kind: 'command', command: { kind: 'retry', batchId: '1-1', ...human } },
        },
        {
          site: 26,
          move: { kind: 'command', command: { kind: 'cancel', batchId: '4-1', ...human } },
        },
      ],
      settleFrom: 26,
      plays: [
        {
          attempt: ref('implement', 1),
          play: { kind: 'hang', turnsWithoutProgress: 44, idleMs: 5 * 60_000 },
        },
        { attempt: ref('tests', 1), play: { kind: 'succeed' } },
        { attempt: ref('implement', 2), play: { kind: 'succeed' } },
        { attempt: ref('review', 1), play: { kind: 'blocked', blockerKind: 'findings' } },
        {
          attempt: ref('implement', 3),
          play: { kind: 'hang', turnsWithoutProgress: 20, idleMs: 3 * 60_000 },
        },
        { attempt: ref('implement', 4), play: { kind: 'succeed' } },
        { attempt: ref('review', 2), play: { kind: 'succeed' } },
      ],
      faults: [
        { move: 23, driver: 'cellar', kind: 'kill while making a worktree', n: 7, value: 1 },
        { move: 24, driver: 'cellar', kind: 'stall', n: 0, value: 2 },
        {
          move: 24,
          driver: 'session',
          kind: 'take over',
          n: 5,
          value: { batchId: '1-1', to: 'cellar' },
        },
      ],
    };
    // The run must reach the retry, or it holds for want of the case it is about, and the retry
    // must start fresh: a resume in implement#3's worktree breaks no check once that run ended.
    const retried = (run: ChaosRun) =>
      run.engine
        .events()
        .find(
          (event) =>
            event.type === 'step.started' && event.stepId === 'implement' && event.attempt === 4,
        );
    const reaching: ChaosChecks = {
      afterMove: (run, move, survived) => inWorktrees.afterMove?.(run, move, survived),
      atEnd: (run) => {
        inWorktrees.atEnd?.(run);
        const started = retried(run);
        assert.ok(started?.type === 'step.started', 'implement#4 started');
        assert.equal(started.session?.resumes, undefined, 'implement#4 resumed no session');
      },
    };
    const failure = await trialChaos({ schedule }, reaching, withWorktrees);
    if (failure !== undefined) throw failure.error;
  });

  // Fixed seeds, as for the cases of #107: the runs must resume at all, or the check above proves
  // nothing (review of #371).
  it('reach a retry that resumes a session, with two drivers', async () => {
    let resumed = false;
    for (let seed = 1; seed <= maxSeeds && !resumed; seed++) {
      const reaching: ChaosChecks = {
        ...inWorktrees,
        atEnd: (run) => {
          inWorktrees.atEnd?.(run);
          resumed ||= run.engine
            .events()
            .some((event) => event.type === 'step.started' && event.session?.resumes !== undefined);
        },
      };
      const failure = await trialChaos({ seed }, reaching, withWorktrees);
      if (failure !== undefined) throw failure.error;
    }
    assert.ok(resumed, `no retry resumed a session in seeds 1 to ${maxSeeds}`);
  });

  it('reach every case of #107', async () => {
    const wanted = Object.keys(goals);
    const seen = new Set<string>();
    // Fixed seeds, the first ones until every goal is reached: what the harness reaches does not
    // depend on FOEDRUM_SEED.
    for (let seed = 1; seed <= maxSeeds && wanted.some((what) => !seen.has(what)); seed++) {
      const scenario: Scenario = { moves: [], plays: [] };
      const source = recording(generateScenario(seed), scenario);
      const host = fakeCodeHost();
      const engine = await openChaosEngine(
        ':memory:',
        (attempt) => source.play(attempt),
        killPlan(seed),
        host,
        { drivers },
      );
      try {
        // Checked as well: a run that reaches a case must also keep the rules there.
        await runChaos({ engine, host, scenario, moves: [] }, source, checks);
        for (const [what, reached] of Object.entries(goals)) if (reached(engine)) seen.add(what);
      } finally {
        engine.close();
      }
    }
    assert.deepStrictEqual(
      wanted.filter((what) => !seen.has(what)),
      [],
    );
  });

  // Seed 1710582731, shrunk (#464): the terminal hands the batch to cellar while session's run of
  // the abandoned correctness#1 goes on. In move 7 cellar drives first and waits for that run's
  // lease, which session lets go later in the move: correctness#3 starts at cellar's next tick.
  it('start an attempt at the next tick when another driver let the lease it waited for go', async () => {
    const terminal = { by: 'octocat', via: 'terminal' } as const;
    const ref = (stepId: string, attempt: number) => ({ batchId: '2-1', stepId, attempt });
    const schedule: ChaosSchedule = {
      moves: [
        {
          site: 7,
          move: {
            kind: 'command',
            command: { kind: 'order', batchId: '2-1', order: { issue: 2 } },
          },
        },
        {
          site: 24,
          move: {
            kind: 'command',
            command: {
              kind: 'route',
              batchId: '2-1',
              recipe: 'flight',
              reason: 'label',
              source: 'router',
            },
          },
        },
        { site: 36, move: { kind: 'tick', advanceMs: 61 * 60_000 } },
        {
          site: 37,
          move: { kind: 'command', command: { kind: 'skip', batchId: '2-1', ...terminal } },
        },
        {
          site: 38,
          move: { kind: 'command', command: { kind: 'retry', batchId: '2-1', ...terminal } },
        },
        {
          site: 39,
          move: { kind: 'command', command: { kind: 'retry', batchId: '2-1', ...terminal } },
        },
        { site: 40, move: { kind: 'tick', advanceMs: 60_000 } },
      ],
      settleFrom: 40,
      plays: [
        { attempt: ref('implement', 1), play: { kind: 'fail', retryable: true } },
        { attempt: ref('implement', 2), play: { kind: 'lost' } },
        {
          attempt: ref('correctness', 1),
          play: { kind: 'hang', turnsWithoutProgress: 42, idleMs: 28 * 60_000 },
        },
        { attempt: ref('security', 1), play: { kind: 'missingOutDoc' } },
        { attempt: ref('security', 2), play: { kind: 'crash' } },
        { attempt: ref('security', 3), play: { kind: 'crash' } },
      ],
      faults: [
        { move: 24, driver: '', kind: 'first', n: 0, value: 1 },
        {
          move: 39,
          driver: 'session',
          kind: 'take over',
          n: 4,
          value: { batchId: '2-1', to: 'cellar' },
        },
      ],
    };
    // The phase of correctness#3 after each move from the last one played on.
    const phases: (string | undefined)[] = [];
    // What the check says in move 7 when the tick began with these leases instead.
    const stillWaiting = (run: ChaosRun, leases: { attemptKey: string; owner: string }[]) =>
      assert.throws(
        () => nothingLeftWaiting({ ...run, engine: { ...run.engine, leasedAtTick: () => leases } }),
        /batch 2-1 has correctness#3 scheduled and not started/,
      );
    const watching: ChaosChecks = {
      afterMove: (run, move, survived) => {
        checks.afterMove?.(run, move, survived);
        if (run.moves.length < schedule.moves.length) return;
        const first = attemptKey.encode(ref('correctness', 1));
        if (run.moves.length === schedule.moves.length) {
          // Move 7 is a tick every driver lived through, and the lease of correctness#1 excuses
          // the wait of correctness#3.
          assert.ok(move.kind === 'tick' && survived, 'move 7 is a tick the drivers lived through');
          assert.ok(run.engine.leasedAtTick().some((lease) => lease.attemptKey === first));
          nothingLeftWaiting(run);
          // Without the lease, of the batch's holder, or of an attempt not over: not excused.
          stillWaiting(run, []);
          stillWaiting(run, [{ attemptKey: first, owner: 'cellar' }]);
          stillWaiting(run, [
            { attemptKey: attemptKey.encode(ref('correctness', 3)), owner: 'session' },
          ]);
        } else if (move.kind === 'tick') {
          // The excuse lasts one tick: the next one began without that lease.
          assert.ok(!run.engine.leasedAtTick().some((lease) => lease.attemptKey === first));
        }
        const attempt = run.engine
          .state()
          .batches.get('2-1')
          ?.steps.get('correctness')
          ?.attempts.get(3);
        phases.push(attempt?.phase);
      },
      atEnd: (run) => checks.atEnd?.(run),
    };
    const failure = await trialChaos({ schedule }, watching, { drivers });
    if (failure !== undefined) throw failure.error;
    assert.deepStrictEqual(
      phases.slice(0, 2),
      ['scheduled', 'finished'],
      'correctness#3 waits in move 7 and runs in the move after',
    );
  });
});
