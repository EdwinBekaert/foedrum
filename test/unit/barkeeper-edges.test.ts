// The Barkeeper where git or the store gives nothing: a rewind with no line to read, `grant` before
// there is a store and a change of a right that changes nothing.
// Through runCli with an in-memory event store: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { ALL_KINDS, append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { stopRecipes } from '../helpers/barkeeper-stops.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
// Built at run time: a full sha written out would look like a key to the commit secret scan.
const sha = (digit: string): string => digit.repeat(40);
const START = sha('1');
const BETWEEN = sha('2');
const TIP = sha('3');

/** Batch b1 of issue 100, Stuck after one attempt that ran from START to TIP in acme/api. */
const ran = (): Event[] => {
  const ref = { batchId: 'b1', stepId: 'plan', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'asks', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: { repo: 'acme/api', path: '/w/api', branch: 'foedrum/b1', commit: START },
    }),
    eventBuilders['step.finished']({ ...ref, at, tip: TIP }),
    eventBuilders['batch.stuck']({
      batchId: 'b1',
      reason: { kind: 'attempts_exhausted', stepId: 'plan', attempts: 1, lastReason: 'tests fail' },
      options: ['retry', 'rewind', 'cancel'],
      at,
    }),
  ];
};

const storeOf = (events: readonly Event[]): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, events);
  return store;
};

const run = (
  store: EventStore,
  argv: readonly string[],
  overrides: Partial<CliContext> = {},
): Promise<CliResult> => runCli(argv, storeCliContext(store, stopRecipes, overrides));

describe("the Barkeeper's rewind with no first-parent line to read", () => {
  // The shared context without its line reader, as a context that wires none.
  const rewind = (store: EventStore, commit: string): Promise<CliResult> => {
    const { firstParentLine: _dropped, ...context } = storeCliContext(store, stopRecipes, {
      surface: BARKEEPER,
      resolveRewindCommits: async (commits) => ({
        commits: commits.map(([repo, typed]) => [repo, typed]),
      }),
    });
    const args = ['rewind', '100', 'plan', `acme/api=${commit}`, '--reason', REASON];
    return runCli(args, context);
  };

  it('refuses a commit between an attempt’s start and its tip, and takes the start', async () => {
    const store = storeOf([...ran(), ...grantsOf(['rewind'])]);
    const count = eventsOf(store).length;
    const between = await rewind(store, BETWEEN);
    assert.equal(between.exitCode, 1, between.stdout);
    assert.match(between.stderr, /^foedrum rewind: no first-parent line [^\n]+\n$/);
    assert.equal(eventsOf(store).length, count);
    const start = await rewind(store, START);
    assert.equal(start.exitCode, 0, start.stderr);
  });
});

describe("the Barkeeper's rewind after a resumed attempt", () => {
  const RESUMED = sha('4');

  /** `ran`, whose second attempt resumed the first one's session and so has no worktree. */
  const resumed = (): Event[] => {
    const session = { id: 'session-1', agent: 'claude_sub', worktree: '/w/api' };
    const worktree = { repo: 'acme/api', path: '/w/api', branch: 'foedrum/b1', commit: START };
    const [ordered, chosen] = ran();
    const first = { batchId: 'b1', stepId: 'plan', attempt: 1 };
    const second = { ...first, attempt: 2 };
    return [
      ordered as Event,
      chosen as Event,
      eventBuilders['step.scheduled']({ ...first, deadlineAt: at }),
      eventBuilders['step.started']({ ...first, at, session, worktree }),
      eventBuilders['step.finished']({
        ...first,
        at,
        outcome: { kind: 'failed', retryable: true, reason: 'the check failed' },
      }),
      eventBuilders['step.scheduled']({ ...second, deadlineAt: at, retry: true }),
      eventBuilders['step.started']({
        ...second,
        at,
        session: { ...session, resumes: session.id },
      }),
      eventBuilders['step.finished']({ ...second, at, tip: RESUMED }),
      ran().at(-1) as Event,
    ];
  };

  it('takes the tip of the resumed attempt', async () => {
    const store = storeOf([...resumed(), ...grantsOf(['rewind'])]);
    const args = ['rewind', '100', 'plan', `acme/api=${RESUMED}`, '--reason', REASON];
    const result = await run(store, args, {
      surface: BARKEEPER,
      resolveRewindCommits: async (commits) => ({
        commits: commits.map(([repo, typed]) => [repo, typed]),
      }),
      // A tip counts only on the line from the start of the attempt that was resumed.
      firstParentLine: async (_repo, from, to) => (from === START && to === RESUMED ? [to] : []),
    });
    assert.equal(result.exitCode, 0, result.stderr);
  });
});

describe("the Barkeeper's rewind with an attempt that never finished", () => {
  // No other attempt started or ended at it.
  const LEFT = sha('5');

  /** `ran`, whose Stuck left a second attempt started. */
  const left = (): Event[] => {
    const ref = { batchId: 'b1', stepId: 'plan', attempt: 2 };
    const before = ran();
    return [
      ...before.slice(0, -1),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({
        ...ref,
        at,
        worktree: { repo: 'acme/api', path: '/w/api', branch: 'foedrum/b1', commit: LEFT },
      }),
      ...before.slice(-1),
    ];
  };

  it('takes the commit it started from', async () => {
    const store = storeOf([...left(), ...grantsOf(['rewind'])]);
    const args = ['rewind', '100', 'plan', `acme/api=${LEFT}`, '--reason', REASON];
    const result = await run(store, args, {
      surface: BARKEEPER,
      resolveRewindCommits: async (commits) => ({
        commits: commits.map(([repo, typed]) => [repo, typed]),
      }),
    });
    assert.equal(result.exitCode, 0, result.stderr);
  });
});

describe('the engine and a command of the Barkeeper that is of no kind', () => {
  // Past the surface, which refuses these first: whatever else issues one is refused too.
  it('refuses a grant and records nothing', () => {
    const store = storeOf([]);
    const log = createCommandLog({ store, recipes: stopRecipes, lessonRepeats: 2 });
    const grant = { kind: 'grant', right: 'retry', by: 'ada', via: BARKEEPER } as const;
    const decision = log.issue(grant, new Date(at));
    assert.equal(decision.kind, 'refused');
    assert.deepEqual(eventsOf(store), []);
  });
});

describe('foedrum grant and revoke at the edges', () => {
  it('lists every kind as not handed over where there is no store', async () => {
    const result = await run(storeOf([]), ['grant'], { openStore: () => undefined });
    assert.equal(result.exitCode, 0, result.stderr);
    const rows = result.stdout.trimEnd().split('\n');
    assert.deepEqual(
      rows.map((row) => row.trim().split(/\s+/)[0] ?? '').sort(),
      [...ALL_KINDS].sort(),
    );
    for (const row of rows) assert.match(row, /not handed over$/);
  });

  it('refuses a grant of a right held and a revoke of one not held, and records neither', async () => {
    const store = storeOf(grantsOf(['retry']));
    const count = eventsOf(store).length;
    for (const [command, kind] of [
      ['grant', 'retry'],
      ['revoke', 'skip'],
    ] as const) {
      const result = await run(store, [command, kind]);
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(result.stderr, new RegExp(`^foedrum ${command}: [^\\n]*${kind}[^\\n]*\\n$`));
    }
    assert.equal(eventsOf(store).length, count);
  });
});
