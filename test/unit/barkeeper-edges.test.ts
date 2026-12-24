// The Barkeeper where git or the store gives nothing: a rewind with no line to read, a line git
// cannot read, `grant` before there is a store and a change of a right that changes nothing.
// Through runCli with an in-memory event store and a fake git: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstParentLine } from '../../src/cli/rewind-commits.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { append, BARKEEPER, eventsOf, grantsOf, KINDS } from '../helpers/barkeeper.ts';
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
    return runCli(['rewind', '100', 'plan', `acme/api=${commit}`], context);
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
    const result = await run(store, ['rewind', '100', 'plan', `acme/api=${RESUMED}`], {
      surface: BARKEEPER,
      resolveRewindCommits: async (commits) => ({
        commits: commits.map(([repo, typed]) => [repo, typed]),
      }),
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
    const result = await run(store, ['rewind', '100', 'plan', `acme/api=${LEFT}`], {
      surface: BARKEEPER,
      resolveRewindCommits: async (commits) => ({
        commits: commits.map(([repo, typed]) => [repo, typed]),
      }),
    });
    assert.equal(result.exitCode, 0, result.stderr);
  });
});

describe('firstParentLine', () => {
  const sources = (git: ReturnType<typeof fakeGit>['git'], cloned: boolean) => ({
    git,
    cloneOf: (repo: string) => (repo === 'acme/api' ? '/work/acme.api/clone' : undefined),
    exists: () => cloned,
  });

  it('gives the commits git lists, read with rev-list in the clone', async () => {
    const { git, calls } = fakeGit(() => ({ code: 0, stdout: `${TIP}\n${BETWEEN}\n`, stderr: '' }));
    const line = await firstParentLine('acme/api', START, TIP, sources(git, true));
    assert.deepEqual(line, [TIP, BETWEEN]);
    assert.deepEqual(calls, [
      [
        '/work/acme.api/clone',
        'rev-list',
        '--first-parent',
        '--end-of-options',
        `${START}..${TIP}`,
      ],
    ]);
  });

  it('gives the reason when git cannot read the line', async () => {
    const { git } = fakeGit(() => ({ code: 128, stdout: '', stderr: 'fatal: bad object\n' }));
    const line = await firstParentLine('acme/api', START, TIP, sources(git, true));
    assert.ok('refused' in line);
    assert.match(line.refused, /^acme\/api: git could not read the line to .*bad object/);
  });

  it('runs no git for a repository with no clone', async () => {
    const { git, calls } = fakeGit();
    for (const [repo, cloned] of [
      ['acme/lib', true],
      ['acme/api', false],
    ] as const) {
      const line = await firstParentLine(repo, START, TIP, sources(git, cloned));
      assert.ok('refused' in line);
      assert.match(line.refused, /has no clone/);
    }
    assert.deepEqual(calls, []);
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
      rows.map((row) => row.trim().split(/\s+/)[0]),
      [...KINDS],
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
