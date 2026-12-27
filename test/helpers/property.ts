// Property tests over seeded sequences (architecture §9). Each run starts from a fresh seed, a
// failure names it, and FOEDRUM_SEED replays it; FOEDRUM_RUNS sets how many seeds a property runs,
// so CI can run more than `npm run check` does.

import { randomInt } from 'node:crypto';
import type { Command } from '../../src/engine/decide.ts';
import type { State } from '../../src/engine/fold.ts';
import { messageOf } from '../../src/platform/errors.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  generateScenario,
  type Move,
  type MoveSource,
  recording,
  replaying,
  type Scenario,
} from './event-sequences.ts';
import { type Engine, openEngine, runScenario, t0 } from './simulation.ts';

const integer = (name: string, value: string | undefined, min: number): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  // Otherwise a mistyped number runs no case at all, and every property passes.
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    throw new Error(`${name} must be an integer of at least ${min}, got ${value}`);
  }
  return parsed;
};

const replayed = integer('FOEDRUM_SEED', process.env.FOEDRUM_SEED, 0);
const firstSeed = replayed ?? randomInt(2 ** 31);
/**
 * How many runs `env`'s FOEDRUM_RUNS sets, or `runs` when it is unset; a mistyped number throws.
 * Zero runs would let every property pass without trying a single case.
 */
export const runsIn = (env: NodeJS.ProcessEnv, runs: number): number =>
  integer('FOEDRUM_RUNS', env.FOEDRUM_RUNS, 1) ?? runs;

const runsSet = integer('FOEDRUM_RUNS', process.env.FOEDRUM_RUNS, 1);

/** How many seeds a property runs: one when replaying a seed, else FOEDRUM_RUNS or `runs`. */
const runCount = (runs: number): number => (replayed === undefined ? (runsSet ?? runs) : 1);

const replayHint = (seed: number): string =>
  `Seed ${seed}: set the environment variable FOEDRUM_SEED to ${seed} to replay it.`;

/**
 * `error` with `text` added to its message, so the report still shows the failed assertion or the
 * code under test. The stack too: the test runner prints the stack, which holds the message as it
 * was when the error was made.
 */
export const noted = (error: unknown, text: string): unknown => {
  if (!(error instanceof Error)) return new Error(`${String(error)}\n${text}`, { cause: error });
  const { message } = error;
  error.message = `${message}\n${text}`;
  if (error.stack?.includes(message)) error.stack = error.stack.replace(message, error.message);
  return error;
};

/** Runs `property` for `runs` seeds; a failure's message gains the seed. */
export const forEachSeed = (runs: number, property: (seed: number) => void): void => {
  for (let seed = firstSeed; seed < firstSeed + runCount(runs); seed++) {
    try {
      property(seed);
    } catch (error) {
      throw noted(error, replayHint(seed));
    }
  }
};

/** `forEachSeed` for a property that runs asynchronously, one seed after the other. */
export const forEachSeedAsync = async (
  runs: number,
  property: (seed: number) => Promise<void>,
): Promise<void> => {
  for (let seed = firstSeed; seed < firstSeed + runCount(runs); seed++) {
    try {
      await property(seed);
    } catch (error) {
      throw noted(error, replayHint(seed));
    }
  }
};

/** An invariant of the engine, checked as a scenario plays; each hook throws when it is broken. */
export interface Invariant {
  /** After every move, with the state before it. */
  afterMove?(engine: Engine, move: Move, before: State): void;
  /** Once the scenario is over. */
  atEnd?(engine: Engine): Promise<void> | void;
}

/** Seeds per invariant in npm run check, where the property layer has a time ceiling. */
const scenarioRuns = 15;

/** How many scenarios shrinking may replay before it reports what it has. */
const shrinkBudget = 400;

/**
 * Plays a generated scenario per seed and checks `invariant` along the way. A failure is shrunk to
 * fewer moves and simpler plays that still fail, and reported with the seed, the moves, the plays
 * and the events they appended.
 */
export const holdsInScenarios = async (invariant: Invariant): Promise<void> => {
  for (let seed = firstSeed; seed < firstSeed + runCount(scenarioRuns); seed++) {
    const scenario: Scenario = { moves: [], plays: [] };
    const source = recording(generateScenario(seed, 40, true, true), scenario);
    const failed = await trial(source, invariant);
    if (failed !== undefined) throw await reported(seed, scenario, invariant, failed);
  }
};

/**
 * Plays each generated scenario once and checks every one of `invariants` on it, by name; what
 * it gives checks one of them: it fails with the first scenario that broke it, shrunk and reported
 * as `holdsInScenarios` does, with the invariant's name. The scenarios are played at the first
 * check, and an invariant is no longer checked once broken. The hooks run in the order of
 * `invariants`, so one whose `atEnd` moves the engine on goes last. `scenarios` sets how many it
 * plays whatever FOEDRUM_RUNS says, for the harness's own tests; FOEDRUM_SEED still replays one.
 */
export const invariantsInScenarios = (
  invariants: Readonly<Record<string, Invariant>>,
  { scenarios }: { scenarios?: number } = {},
) => {
  const count =
    replayed === undefined && scenarios !== undefined ? scenarios : runCount(scenarioRuns);
  let broken: Promise<Map<string, unknown>> | undefined;
  return async (name: string): Promise<void> => {
    if (invariants[name] === undefined) throw new Error(`No invariant named ${name}`);
    broken ??= brokenInScenarios(invariants, count);
    const error = (await broken).get(name);
    if (error !== undefined) throw error;
  };
};

/** The reported failure of each of `invariants` some of `count` scenarios broke, by name. */
const brokenInScenarios = async (
  invariants: Readonly<Record<string, Invariant>>,
  count: number,
): Promise<Map<string, unknown>> => {
  const broken = new Map<string, unknown>();
  for (let seed = firstSeed; seed < firstSeed + count; seed++) {
    const holding = Object.entries(invariants).filter(([name]) => !broken.has(name));
    if (holding.length === 0) break;
    const scenario: Scenario = { moves: [], plays: [] };
    const source = recording(generateScenario(seed, 40, true, true), scenario);
    for (const [name, failed] of await trialEach(source, holding)) {
      const invariant = invariants[name] ?? {};
      broken.set(name, await reported(seed, scenario, invariant, failed, name));
    }
  }
  return broken;
};

/** `failed`, shrunk and reported with `seed` and the name of the invariant it broke, if any. */
const reported = async (
  seed: number,
  scenario: Scenario,
  invariant: Invariant,
  failed: Failure,
  name?: string,
): Promise<unknown> => {
  const first = messageOf(failed.error);
  const shrunk = await shrink(scenario, invariant, failed);
  const report = counterexample(seed, scenario, shrunk);
  const named = name === undefined ? report : `Invariant: ${name}\n${report}`;
  // Shrinking keeps any failure, which may not be the one first found.
  return noted(
    shrunk.failure.error,
    messageOf(shrunk.failure.error) === first ? named : `${named}\nFirst found as: ${first}`,
  );
};

interface Failure {
  error: unknown;
  events: Event[];
}

/** Plays `source` and checks `invariant`; how it failed, or `undefined` when it held. */
const trial = async (source: MoveSource, invariant: Invariant): Promise<Failure | undefined> =>
  (await trialEach(source, [['', invariant]])).get('');

const allBroken = Symbol('every invariant broke');

/**
 * Plays `source` once and checks each of `invariants` on it; how each that broke failed, by name.
 * One that broke is not checked again in the play; an error of the play itself breaks every one
 * still holding.
 */
export const trialEach = async (
  source: MoveSource,
  invariants: readonly (readonly [string, Invariant])[],
): Promise<Map<string, Failure>> => {
  const failures = new Map<string, Failure>();
  const engine = openEngine((attempt) => source.play(attempt), { lateIds: true });
  const holding = () => invariants.filter(([name]) => !failures.has(name));
  // Each invariant's failure gets an error of its own, as its report is added to the message: an
  // error of the play, or one an invariant shares, would otherwise carry every invariant's report.
  const failed = (name: string, error: unknown): void => {
    const shared = [...failures.values()].some((failure) => failure.error === error);
    const own = shared ? new Error(messageOf(error), { cause: error }) : error;
    failures.set(name, { error: own, events: engine.events() });
  };
  try {
    await runScenario(engine, source, (move, before) => {
      for (const [name, invariant] of holding()) {
        try {
          invariant.afterMove?.(engine, move, before);
        } catch (error) {
          failed(name, error);
        }
      }
      // Nothing is left to check: the rest of the play would only cost time.
      if (holding().length === 0) throw allBroken;
    });
    for (const [name, invariant] of holding()) {
      try {
        await invariant.atEnd?.(engine);
      } catch (error) {
        failed(name, error);
      }
    }
  } catch (error) {
    if (error !== allBroken) for (const [name] of holding()) failed(name, error);
  } finally {
    engine.close();
  }
  return failures;
};

/**
 * Removes chunks of moves, halving the chunk size, while the scenario still fails; then makes each
 * play that is left a success when that still fails, and drops the plays no attempt reached.
 */
const shrink = async (
  original: Scenario,
  invariant: Invariant,
  failure: Failure,
): Promise<{ scenario: Scenario; failure: Failure }> => {
  let best = { scenario: original, failure };
  let budget = shrinkBudget;
  const fails = async (candidate: Scenario): Promise<boolean> => {
    if (budget-- <= 0) return false;
    const used: Scenario = { moves: [], plays: [] };
    const result = await trial(recording(replaying(candidate), used), invariant);
    if (result !== undefined) best = { scenario: used, failure: result };
    return result !== undefined;
  };
  for (let chunk = Math.ceil(best.scenario.moves.length / 2); chunk >= 1; ) {
    let removed = false;
    for (let at = 0; at < best.scenario.moves.length; ) {
      const { moves, plays } = best.scenario;
      const candidate = { moves: [...moves.slice(0, at), ...moves.slice(at + chunk)], plays };
      if (await fails(candidate)) removed = true;
      else at += chunk;
    }
    if (!removed || chunk > 1) chunk = Math.floor(chunk / 2);
  }
  for (let at = 0; at < best.scenario.plays.length; at++) {
    const { moves, plays } = best.scenario;
    if (plays[at]?.play.kind === 'succeed') continue;
    await fails({
      moves,
      plays: plays.map((entry, i) => (i === at ? { ...entry, play: { kind: 'succeed' } } : entry)),
    });
  }
  return best;
};

const counterexample = (
  seed: number,
  original: Scenario,
  shrunk: { scenario: Scenario; failure: Failure },
): string => {
  const { moves, plays } = shrunk.scenario;
  const numbered = (lines: readonly string[]): string =>
    lines.length === 0
      ? '    (none)'
      : lines.map((line, i) => `  ${String(i + 1).padStart(3)}. ${line}`).join('\n');
  const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
  let clock = t0.getTime();
  const described = moves.map((move) => {
    if (move.kind === 'command') return describeCommand(move.command);
    clock += move.advanceMs;
    return `tick +${move.advanceMs / 60_000} min, at ${new Date(clock).toISOString()}`;
  });
  return [
    replayHint(seed),
    `Shrunk from ${count(original.moves.length, 'move')} and ` +
      `${count(original.plays.length, 'play')} to ${count(moves.length, 'move')} and ` +
      `${count(plays.length, 'play')}.`,
    `Moves (from ${t0.toISOString()}):`,
    numbered(described),
    'Plays, by attempt, in the order they started (any other attempt succeeds):',
    numbered(plays.map(describePlay)),
    'Events:',
    numbered(shrunk.failure.events.map(describeEvent)),
  ].join('\n');
};

/** `fields` without the ones already shown, as JSON; empty when nothing is left. */
const rest = (fields: object, shown: readonly string[]): string => {
  const left = Object.fromEntries(Object.entries(fields).filter(([key]) => !shown.includes(key)));
  return Object.keys(left).length === 0 ? '' : ` ${JSON.stringify(left)}`;
};

export const describeCommand = (command: Command): string =>
  command.kind === 'record'
    ? `record ${describeEvent(command.event)}`
    : `${command.kind} ${'batchId' in command ? command.batchId : ''}${rest(command, ['kind', 'batchId', 'by', 'via'])}`;

export const describePlay = ({ attempt, play }: Scenario['plays'][number]): string =>
  `${attempt.batchId} ${attempt.stepId}#${attempt.attempt}: ${play.kind}${rest(play, ['kind'])}`;

/** One event on one line: its type, batch, step and attempt, then its other fields. */
export const describeEvent = (event: Event): string => {
  const parts: string[] = [event.type];
  if ('batchId' in event) parts.push(event.batchId);
  if ('stepId' in event && 'attempt' in event) parts.push(`${event.stepId}#${event.attempt}`);
  return `${parts.join(' ')}${rest(event, ['type', 'batchId', 'stepId', 'attempt', 'by', 'via'])}`;
};
