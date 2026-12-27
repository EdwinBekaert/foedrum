// `foedrum status --watch`: the board of the live batches, drawn on a fake terminal from
// a fake store with the shell's clock and wait, so no wall clock and no terminal is touched; and
// how the command layer hands the flag to the terminal-side function it is given.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { columns } from '../../src/cli/columns.ts';
import type { BoardTerminal } from '../../src/cli/live-terminal.ts';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import {
  type BoardNames,
  boardNames,
  issueLine,
  type WatchShell,
  watchStatus,
} from '../../src/cli/status-watch.ts';
import { type CheckSlots, checkSlots } from '../../src/engine/check-slots.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { StatusCommand } from '../../src/schemas/commands.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { linux } from '../helpers/doctor-facts.ts';
import { eventBuilders } from '../helpers/events.ts';
import { learnedBatch } from '../helpers/learned-batch.ts';

const T0 = Date.parse('2026-10-25T10:00:00.000Z');
const ROUTE_BY = '2026-12-31T00:00:00.000Z';
const REMIND = '2026-10-27T09:00:00.000Z';
const DEADLINE = '2026-10-25T12:00:00.000Z';
const ROUTED = 'to be routed by 2026-12-31 00:00 UTC';

/** `ms` after the epoch as the store records a time. */
const iso = (ms: number): string => new Date(ms).toISOString();

// The fields of an event, which a test passes to its builder.

/** The order of `issue`'s first batch, ordered at `at` when it says so. */
const orderOf = (issue: number, at?: string) => ({
  batchId: `${issue}-1`,
  order: { issue },
  routeBy: ROUTE_BY,
  ...(at === undefined ? {} : { at }),
});

/** Attempt `attempt` of `stepId` in `issue`'s first batch. */
const stepOf = (issue: number, stepId: string, attempt = 1) => ({
  batchId: `${issue}-1`,
  stepId,
  attempt,
});

const SUCCEEDED: StepOutcome = { kind: 'succeeded', output: {} };

/** `issue`'s first batch Stuck at `at` on a review's findings, `summary`. */
const findingsBlock = (issue: number, summary: string, at = '2026-10-15T12:00:00.000Z') => ({
  at,
  batchId: `${issue}-1`,
  reason: { kind: 'blocked', stepId: 'review', blockerKind: 'findings', summary } as const,
  options: ['retry' as const, 'cancel' as const],
  remindAt: REMIND,
});

/** The ledger's record that the effect `effect` of `batchId` was applied, with `result`. */
const effectOf = (batchId: string, effect: string, result: unknown) => ({
  key: effectKey.encode({ batchId, effect }),
  result,
});

/** A batch that brews `stepId` now: ordered at `at`, if it says so, and the attempt started. */
const brewing = (issue: number, stepId: string, at?: string): Event[] => [
  eventBuilders['batch.ordered'](orderOf(issue, at)),
  eventBuilders['step.scheduled']({ ...stepOf(issue, stepId), deadlineAt: DEADLINE }),
  eventBuilders['step.started']({ ...stepOf(issue, stepId), at: iso(T0) }),
];

/** A batch whose attempt has run for `ms` by the clock's first reading. */
const brewingFor = (issue: number, ms: number): Event[] => [
  eventBuilders['batch.ordered'](orderOf(issue)),
  eventBuilders['step.scheduled']({ ...stepOf(issue, 'implement'), deadlineAt: DEADLINE }),
  eventBuilders['step.started']({ ...stepOf(issue, 'implement'), at: iso(T0 - ms) }),
];

const stateOf = (events: readonly Event[]): State => fold(events);

/** The board's rows, each followed by its line in `lines`, by the row's place. */
const under = (rows: readonly string[], lines: ReadonlyMap<number, string>): string[] =>
  rows.flatMap((row, i) => {
    const line = lines.get(i);
    return line === undefined ? [row] : [row, line];
  });

/**
 * The cells of a board row: the Brewery issue's number, the state, what the batch does
 * or waits for in a few words, what its attempts took and its age; the rest goes on a line under it.
 */
const rowOf = (number: string, state: string, short: string, total = '', age = '-'): string[] => [
  number,
  state,
  short,
  total,
  age,
];

/** A terminal that keeps each board it is given, in order, and the calls besides, in order. */
const fakeBoard = (size: { columns: number | undefined; rows: number | undefined }) => {
  const frames: string[][] = [];
  const calls: string[] = [];
  const handlers = new Set<() => void>();
  const terminal: BoardTerminal = {
    columns: () => size.columns,
    rows: () => size.rows,
    onResize: (handler) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    redraw: (lines) => {
      frames.push([...lines]);
      calls.push('redraw');
    },
    finish: () => {
      calls.push('finish');
    },
  };
  return { terminal, frames, calls, handlers, size };
};

interface Watching {
  /** The state each read of the store gives, or the error it throws; the last goes on being given. */
  states?: readonly (State | Error)[];
  columns?: number | undefined;
  rows?: number | undefined;
  /** How far the fake clock goes at each wait. */
  step?: number;
  /** The wait that aborts the signal, as Ctrl+C does. */
  waits?: number;
  onWait?: (n: number, board: ReturnType<typeof fakeBoard>) => void;
  /** The Brewery's cap on check steps, as the shell reads it. */
  slots?: CheckSlots | undefined;
  /** What the board names a repository by, as the shell reads it from foedrum.jsonc. */
  names?: BoardNames;
  /** When a serve last recorded that it was alive, as each read of the store gives it. */
  seen?: readonly (Date | undefined)[];
  /** The line the shell gives for the checkout behind origin/main. */
  behind?: () => Promise<string | undefined>;
}

/** Runs the watch on a fake terminal, clock and store until the `waits`-th wait stops it. */
const watched = async (watching: Watching = {}) => {
  const { states = [stateOf([])], columns: width = 200, step = 1000, waits = 1, onWait } = watching;
  // A height given as undefined is a terminal that does not know its height.
  const rows = 'rows' in watching ? watching.rows : 50;
  const board = fakeBoard({ columns: width, rows });
  const controller = new AbortController();
  const waited: number[] = [];
  const framesAtWait: number[] = [];
  let now = T0;
  let reads = 0;
  let seenReads = 0;
  const shell: WatchShell = {
    terminal: board.terminal,
    state: () => {
      const read = states[Math.min(reads++, states.length - 1)];
      if (read instanceof Error) throw read;
      return read as State;
    },
    signal: controller.signal,
    clock: () => new Date(now),
    wait: async (ms) => {
      waited.push(ms);
      framesAtWait.push(board.frames.length);
      now += step;
      onWait?.(waited.length, board);
      if (waited.length >= waits) controller.abort();
    },
    ...(watching.slots === undefined ? {} : { slots: () => watching.slots }),
    ...(watching.names === undefined ? {} : { names: () => watching.names }),
    ...(watching.seen === undefined
      ? {}
      : { serveSeen: () => watching.seen?.[Math.min(seenReads++, watching.seen.length - 1)] }),
    ...(watching.behind === undefined ? {} : { behind: watching.behind }),
  };
  // A watch that throws is a result the tests compare too, so it fails as an assertion.
  const result = await watchStatus(shell).catch((error: unknown) => ({ thrown: String(error) }));
  return { result, ...board, waited, framesAtWait, reads: () => reads };
};

describe('foedrum status --watch: the board of the live batches (ADR 0188)', () => {
  it('names a check that waits for a slot under the cap the shell reads (ADR 0526)', async () => {
    const later = '2026-12-03T13:00:00.000Z';
    const state = fold([
      ...stepBatch('91-1', { deadlineAt: later, startedAt: later }),
      ...stepBatch('92-1', { deadlineAt: later }),
    ]);
    const { frames } = await watched({ states: [state], slots: checkSlots(checkRecipes, 1) });
    assert.match(frames[0]?.join('\n') ?? '', /green #1 waits for a check slot \(1 of 1 running\)/);
  });

  it('says there are no live batches when the store has none', async () => {
    const { frames } = await watched({ states: [stateOf([])] });
    assert.deepEqual(frames[0], ['No live batches.']);
  });

  it('says there are no live batches when every batch is on tap or cancelled', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(15)),
      eventBuilders['batch.on_tap']({
        batchId: '15-1',
        pullRequests: ['https://github.com/acme/app/pull/7'],
      }),
      eventBuilders['batch.ordered'](orderOf(16)),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '16-1',
        by: 'bob',
        via: 'comment',
      }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.deepEqual(frames[0], ['No live batches.']);
  });

  describe('the serve that drives the Brewery and the checkout behind origin/main (#1376)', () => {
    // The clock of `watched` starts at T0, 2026-10-25T10:00:00Z.
    const stale = new Date('2026-10-20T08:15:59.000Z');
    const live = new Date(T0 - 5_000);
    const BEHIND_41 =
      'this checkout is 41 commits behind origin/main: pull and restart serve to run them';

    it('starts with a line that says no serve runs, and when one was last seen', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
        seen: [stale],
      });
      assert.equal(frames[0]?.[0], 'serve is not running (last seen 2026-10-20 08:15 UTC)');
      assert.equal(frames[0]?.[1], '1 live batch');
    });

    it('starts with that line above an empty board, without a time when no serve was ever seen', async () => {
      const { frames } = await watched({ seen: [undefined] });
      assert.deepEqual(frames[0], ['serve is not running', 'No live batches.']);
    });

    it('says nothing of it while a serve was seen a few seconds ago: regression test', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
        seen: [live],
      });
      assert.equal(frames[0]?.[0], '1 live batch');
      assert.equal(frames[0]?.includes('serve is not running'), false);
    });

    it('says nothing when the shell cannot tell: regression test', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
      });
      assert.equal(frames[0]?.[0], '1 live batch');
    });

    it('reads it afresh at each board: the line goes when a serve starts', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
        seen: [stale, live],
        waits: 2,
      });
      assert.equal(frames[0]?.[0], 'serve is not running (last seen 2026-10-20 08:15 UTC)');
      assert.equal(frames[1]?.[0], '1 live batch');
    });

    it('starts with the line of the checkout behind origin/main, above the header', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
        seen: [live],
        behind: async () => BEHIND_41,
      });
      assert.equal(frames[0]?.[0], BEHIND_41);
      assert.equal(frames[0]?.[1], '1 live batch');
    });

    it('puts the line of the missing serve first, then the checkout, then the header', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
        seen: [stale],
        behind: async () => BEHIND_41,
      });
      assert.deepEqual(frames[0]?.slice(0, 3), [
        'serve is not running (last seen 2026-10-20 08:15 UTC)',
        BEHIND_41,
        '1 live batch',
      ]);
    });

    it('draws the board without the line of the checkout when the read of it fails', async () => {
      const { frames } = await watched({
        states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
        seen: [stale],
        behind: () => Promise.reject(new Error('spawn git ENOENT')),
      });
      assert.equal(frames[0]?.[0], 'serve is not running (last seen 2026-10-20 08:15 UTC)');
      assert.equal(frames[0]?.[1], '1 live batch');
    });

    it('leaves the last line of the terminal free with the line above the board', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(11)),
        eventBuilders['batch.ordered'](orderOf(12)),
        eventBuilders['batch.ordered'](orderOf(13)),
      ];
      const { frames } = await watched({ states: [stateOf(events)], seen: [stale], rows: 4 });
      assert.equal(frames[0]?.[0], 'serve is not running (last seen 2026-10-20 08:15 UTC)');
      // The terminal has 4 rows: the board is at most 3 lines.
      assert.ok((frames[0]?.length ?? 99) <= 3, frames[0]?.join('\n'));
    });
  });

  it('counts one live batch as one', async () => {
    const { frames } = await watched({
      states: [stateOf([eventBuilders['batch.ordered'](orderOf(11))])],
    });
    assert.equal(frames[0]?.[0], '1 live batch');
  });

  it('shows a row for each batch in Ordered, Brewing, Conditioning or Stuck, in the order they were ordered, and leaves On Tap and Cancelled out', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(11)),
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['batch.ordered'](orderOf(13)),
      eventBuilders['batch.waiting']({
        batchId: '13-1',
        on: { kind: 'merge', pullRequest: 'https://github.com/acme/app/pull/8' },
        remindAt: REMIND,
      }),
      eventBuilders['batch.ordered'](orderOf(14)),
      eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      eventBuilders['batch.ordered'](orderOf(15)),
      eventBuilders['batch.on_tap']({
        batchId: '15-1',
        pullRequests: ['https://github.com/acme/app/pull/7'],
      }),
      eventBuilders['batch.ordered'](orderOf(16)),
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '16-1',
        by: 'bob',
        via: 'comment',
      }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.deepEqual(frames[0], [
      '4 live batches',
      ...under(
        columns(
          [
            rowOf('#11', 'queued', ROUTED),
            rowOf('#12', 'ready', 'implement #1 is scheduled, not started yet'),
            rowOf('#13', 'queued', 'waiting for the merge of https://github.com/acme/app/pull/8'),
            rowOf('#14', 'waiting for you', 'look at a failure'),
          ],
          '',
        ),
        new Map([
          [2, '  reminder 2026-10-27 09:00 UTC'],
          [3, '  new kind: blocked at review (findings): denied Bash(curl) (foedrum stuck)'],
        ]),
      ),
    ]);
  });

  describe('the mark of a stop of a kind never seen (ADR 1308e)', () => {
    /** `issue`'s first batch Stuck because its deadline passed at `review`. */
    const deadlineStop = (issue: number) =>
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: `${issue}-1`,
        reason: { kind: 'deadline_passed', stepId: 'review', deadlineAt: DEADLINE },
        options: ['retry', 'cancel'],
        remindAt: REMIND,
      });
    const cancelled = (issue: number) =>
      eventBuilders['batch.cancelled']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: `${issue}-1`,
        by: 'bob',
        via: 'comment',
      });
    const retried = (issue: number) =>
      eventBuilders['batch.resumed']({
        batchId: `${issue}-1`,
        by: 'bob',
        via: 'terminal',
        action: 'retry',
      });
    /** The last line of the first board: the line under the row of the last batch. */
    const lastLine = async (events: Event[]): Promise<string | undefined> => {
      const { frames } = await watched({ states: [stateOf(events)] });
      return frames[0]?.at(-1);
    };

    it('puts new kind: before the sentence of a Stuck row whose fingerprint no stop had before', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(14)),
        eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      ];
      assert.equal(
        await lastLine(events),
        '  new kind: blocked at review (findings): denied Bash(curl) (foedrum stuck)',
      );
    });

    it('puts it on a stop of another kind than the stop of a batch that was cancelled, which the board no longer lists', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(13)),
        deadlineStop(13),
        cancelled(13),
        eventBuilders['batch.ordered'](orderOf(14)),
        eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      ];
      assert.equal(
        await lastLine(events),
        '  new kind: blocked at review (findings): denied Bash(curl) (foedrum stuck)',
      );
    });

    it('leaves it off a stop whose fingerprint a stop of a cancelled batch had, which the board no longer lists: regression test', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(13)),
        eventBuilders['batch.stuck'](findingsBlock(13, 'tests fail')),
        cancelled(13),
        eventBuilders['batch.ordered'](orderOf(14)),
        eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      ];
      assert.equal(
        await lastLine(events),
        '  blocked at review (findings): denied Bash(curl) (foedrum stuck)',
      );
    });

    it('leaves it off a stop whose fingerprint a stop of another live batch had before: regression test', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(13)),
        eventBuilders['batch.stuck'](findingsBlock(13, 'tests fail')),
        eventBuilders['batch.ordered'](orderOf(14)),
        eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      ];
      assert.equal(
        await lastLine(events),
        '  blocked at review (findings): denied Bash(curl) (foedrum stuck)',
      );
    });

    it('leaves it off a stop whose fingerprint an earlier stop of the same batch had: regression test', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(14)),
        eventBuilders['batch.stuck'](findingsBlock(14, 'tests fail')),
        retried(14),
        eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      ];
      assert.equal(
        await lastLine(events),
        '  blocked at review (findings): denied Bash(curl) (foedrum stuck)',
      );
    });

    it('puts it on a stop of another kind than the earlier stop of the same batch', async () => {
      const events = [
        eventBuilders['batch.ordered'](orderOf(14)),
        deadlineStop(14),
        retried(14),
        eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      ];
      assert.equal(
        await lastLine(events),
        '  new kind: blocked at review (findings): denied Bash(curl) (foedrum stuck)',
      );
    });
  });

  it("leads each row with its Brewery issue's number, its state and what it does, and ends it with the batch's brewed time, a dash while no attempt has started, the columns aligned (ADR 0456)", async () => {
    // Ordered long before: the time since the order is not what the row ends with.
    const events = [
      eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 100_000_000))),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0 - 83_000) }),
      eventBuilders['batch.ordered'](orderOf(3)),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    const [running, queued] = columns(
      [rowOf('#12', 'running', '', '', '1m 23s'), rowOf('#3', 'queued', ROUTED)],
      '',
    );
    assert.deepEqual(frames[0], ['2 live batches', running, '  implement #1 / 0s', queued]);
    assert.match(frames[0]?.[1] ?? '', /^#12 {2}running {2,}1m 23s$/);
    assert.match(frames[0]?.[3] ?? '', /^#3 {3}queued {3}to be routed by .+ UTC {4}-$/);
  });

  it('shows a dash for a batch no attempt of which has started, however long ago it was ordered (ADR 0456)', async () => {
    const events = [eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 83_000)))];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.deepEqual(frames[0]?.slice(1), [columns([rowOf('#12', 'queued', ROUTED)], '')[0]]);
  });

  it("counts the brewed time on the shell's clock at each board while an attempt runs (ADR 0456)", async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 100_000_000))),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0 - 83_000) }),
    ];
    const { frames } = await watched({ states: [stateOf(events)], step: 15_000, waits: 3 });
    const aged = (age: string) => columns([rowOf('#12', 'running', '', '', age)], '')[0];
    assert.equal(frames[0]?.[1], aged('1m 23s'));
    assert.equal(frames[1]?.[1], aged('1m 38s'));
    assert.equal(frames[2]?.[1], aged('1m 53s'));
  });

  it('adds up the time of every attempt, the one running now included, and leaves out the time between them (ADR 0456)', async () => {
    // implement ran 65 minutes, nothing ran for a day, review has run 5 minutes: 1h 10m.
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 100_000_000))),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({
        ...stepOf(12, 'implement'),
        at: iso(T0 - 90_000_000 - 3_900_000),
      }),
      eventBuilders['step.finished']({
        ...stepOf(12, 'implement'),
        at: iso(T0 - 90_000_000),
        outcome: SUCCEEDED,
      }),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'review'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'review'), at: iso(T0 - 300_000) }),
    ];
    const { frames } = await watched({ states: [stateOf(events)], step: 15_000, waits: 2 });
    assert.match(frames[0]?.[1] ?? '', / 1h 10m$/);
    assert.match(frames[1]?.[1] ?? '', / 1h 10m$/);
  });

  it('stands still between two steps, with no attempt running (ADR 0456)', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 100_000_000))),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0 - 600_000) }),
      eventBuilders['step.finished']({
        ...stepOf(12, 'implement'),
        at: iso(T0 - 300_000),
        outcome: SUCCEEDED,
      }),
    ];
    const { frames } = await watched({ states: [stateOf(events)], step: 15_000, waits: 3 });
    for (const frame of frames) assert.match(frame[1] ?? '', / 5m 0s$/);
  });

  it('stands still while the batch is Stuck, though its attempt never finished (ADR 0456)', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 100_000_000))),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0 - 300_000) }),
      eventBuilders['batch.stuck'](findingsBlock(12, 'denied Bash(curl)', iso(T0 - 100_000))),
    ];
    const { frames } = await watched({ states: [stateOf(events)], step: 15_000, waits: 3 });
    assert.equal(frames.length, 3);
    for (const frame of frames) assert.match(frame[1] ?? '', / 3m 20s$/);
  });

  it('shows the brewed time as 0s when the clock is before the attempt started', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0 + 60_000) }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.equal(frames[0]?.[1], columns([rowOf('#12', 'running', '', '', '0s')], '')[0]);
  });

  it('keeps the number, the state and the brewed time in view on a terminal of 68 columns, and the reason on a line under them that the terminal cuts', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(14)),
      eventBuilders['step.scheduled']({ ...stepOf(14, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(14, 'implement'), at: iso(T0 - 12_191_000) }),
      eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)', iso(T0))),
    ];
    const { frames } = await watched({ states: [stateOf(events)], columns: 68 });
    const message = '  new kind: blocked at review (findings): denied Bash(curl) (foedrum stuck)';
    assert.deepEqual(frames[0]?.slice(1), [
      '#14  waiting for you  look at a failure    3h 23m',
      message.slice(0, 67),
    ]);
    assert.equal(frames[0]?.[2]?.length, 67);
  });

  it('writes a brewed time of an hour or more in hours and minutes', async () => {
    const events = [...brewingFor(12, 62_570_000)];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.match(frames[0]?.[1] ?? '', / 17h 22m$/);
  });

  it('writes a brewed time in minutes up to the hour and in hours from it', async () => {
    const before = (await watched({ states: [stateOf(brewingFor(12, 3_599_000))] })).frames;
    const at = (await watched({ states: [stateOf(brewingFor(12, 3_600_000))] })).frames;
    assert.match(before[0]?.[1] ?? '', / 59m 59s$/);
    assert.match(at[0]?.[1] ?? '', / 1h 0m$/);
  });

  it('puts what its attempts took between what it does and its age', async () => {
    const receipt = { complete: true, turns: 7, edits: 0, toolErrors: [], denied: [] };
    const events: Event[] = [
      ...brewing(12, 'implement'),
      eventBuilders['step.finished']({
        at: iso(T0),
        batchId: '12-1',
        stepId: 'implement',
        attempt: 1,
        outcome: { kind: 'succeeded', output: {} },
        receipt,
      }),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'review'), deadlineAt: DEADLINE }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.deepEqual(
      frames[0]?.[1],
      columns(
        [
          rowOf(
            '#12',
            'ready',
            'review #1 is scheduled, not started yet',
            '1 attempt / 7 turns',
            '0s',
          ),
        ],
        '',
      )[0],
    );
  });

  // The board's cell keeps the total short, with its wall time and without the splits the
  // status comment gives. The wall time still counts from the order; the age is the brewed time.
  it("keeps the total's wall time and tokens short in its cell", async () => {
    const receipt = {
      complete: true,
      turns: 7,
      durationMs: 60_000,
      edits: 0,
      toolErrors: [],
      denied: [],
    };
    const usage = {
      inputTokens: 2,
      outputTokens: 4,
      cacheReadTokens: 1670,
      cacheWriteTokens: 2452,
    };
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12, iso(T0 - 600_000))),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0 - 540_000) }),
      eventBuilders['step.finished']({
        ...stepOf(12, 'implement'),
        at: iso(T0 - 300_000),
        outcome: SUCCEEDED,
        receipt,
        usage,
      }),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'review'), deadlineAt: DEADLINE }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.match(
      frames[0]?.[1] ?? '',
      / 1 attempt \/ 5m 0s wall \/ 7 turns \/ 4\.13k tokens +4m 0s$/,
    );
  });

  it("names a batch with no Brewery issue by its order's name", async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered']({
        batchId: '7-1',
        order: { issue: 7, repo: 'acme/app' },
        routeBy: ROUTE_BY,
      }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.equal(frames[0]?.[1], columns([rowOf('acme/app#7', 'queued', ROUTED)], '')[0]);
  });

  it("puts a batch's pause on the line under its row", async () => {
    const pause = eventBuilders['order.paused']({
      order: { issue: 12 },
      by: 'ann',
      via: 'terminal',
      why: 'lunch',
    });
    const { frames } = await watched({
      states: [stateOf([eventBuilders['batch.ordered'](orderOf(12)), pause])],
    });
    assert.deepEqual(frames[0]?.slice(1), [
      columns([rowOf('#12', 'queued', ROUTED)], '')[0],
      '  paused by ann: lunch',
    ]);
  });

  it("puts a batch's mark after its Stuck reason on the line under its row", async () => {
    const mark = eventBuilders['batch.failing']({
      batchId: '14-1',
      pass: 'effects',
      summary: 'gh timed out',
      since: iso(T0 - 3_600_000),
    });
    const events = [
      eventBuilders['batch.ordered'](orderOf(14)),
      eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)')),
      mark,
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.equal(
      frames[0]?.[1],
      columns([rowOf('#14', 'waiting for you', 'look at a failure')], '')[0],
    );
    assert.match(
      frames[0]?.[2] ?? '',
      /^ {2}new kind: blocked at review \(findings\): denied Bash\(curl\) \(foedrum stuck\); failing in effects since 2026-10-25 09:00 UTC[^:]*: gh timed out$/,
    );
  });

  it('keeps who stopped a batch in its row and where and why on the line under it', async () => {
    const stop = eventBuilders['batch.stuck']({
      at: iso(T0),
      batchId: '12-1',
      reason: { kind: 'stopped', stepId: 'implement', by: 'ann', via: 'terminal', why: 'lunch' },
      options: ['retry', 'cancel'],
      remindAt: REMIND,
    });
    const { frames } = await watched({ states: [stateOf([...brewing(12, 'implement'), stop])] });
    const [, row = '', line] = frames[0] ?? [];
    assert.equal(
      row,
      columns(
        [rowOf('#12', 'waiting for you', 'stopped by ann (retry or cancel)', '', '0s')],
        '',
      )[0],
    );
    assert.match(line ?? '', /^ {2}[^;]*at implement: lunch \(foedrum stuck\)$/);
  });

  it('adds how long ago a batch stalled to the time it did, as the terminal does', async () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        reason: {
          kind: 'stalled',
          stepId: 'implement',
          lastProgressAt: iso(T0 - 4 * 60_000 - 9_000),
          turnsWithoutProgress: 30,
        },
        options: ['retry', 'cancel'],
        remindAt: REMIND,
      }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.match(
      frames[0]?.[2] ?? '',
      /^ {2}new kind: stalled at implement since 2026-10-25 09:55 UTC \(4 min\)[^;]* \(foedrum stuck\)$/,
    );
  });

  it('shows one indented line under a Brewing batch for each running attempt, in the order the status row names them', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0) }),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'review'), deadlineAt: DEADLINE }),
      eventBuilders['step.started']({ ...stepOf(12, 'review'), at: iso(T0) }),
      eventBuilders['batch.ordered'](orderOf(13)),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    const [brewingRow, orderedRow] = columns(
      [rowOf('#12', 'running', '', '', '0s'), rowOf('#13', 'queued', ROUTED)],
      '',
    );
    assert.deepEqual(frames[0], [
      '2 live batches',
      brewingRow,
      '  implement #1 / 0s',
      '  review #1 / 0s',
      orderedRow,
    ]);
  });

  it('counts an attempt from when the board first saw it run, and drops its line once it finished', async () => {
    const before: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
    ];
    const running: Event[] = [
      ...before,
      eventBuilders['step.started']({ ...stepOf(12, 'implement'), at: iso(T0) }),
    ];
    const done: Event[] = [
      ...running,
      eventBuilders['step.finished']({
        ...stepOf(12, 'implement'),
        at: iso(T0),
        outcome: SUCCEEDED,
      }),
    ];
    const states = [before, running, running, done].map(stateOf);
    const { frames } = await watched({ states, step: 15_000, waits: 4 });
    const attemptLines = (frame: string[] | undefined) =>
      (frame ?? []).filter((line) => line.startsWith('  '));
    assert.deepEqual(attemptLines(frames[0]), []);
    assert.deepEqual(attemptLines(frames[1]), ['  implement #1 / 0s']);
    assert.deepEqual(attemptLines(frames[2]), ['  implement #1 / 15s']);
    assert.deepEqual(attemptLines(frames[3]), []);
  });

  it('shows no line for an attempt that is only scheduled', async () => {
    const events: Event[] = [
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['step.scheduled']({ ...stepOf(12, 'implement'), deadlineAt: DEADLINE }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    assert.equal(frames[0]?.length, 2);
  });

  it('reads the store afresh at each board', async () => {
    const states = [
      stateOf([eventBuilders['batch.ordered'](orderOf(11))]),
      stateOf([
        eventBuilders['batch.ordered'](orderOf(11)),
        eventBuilders['batch.ordered'](orderOf(12)),
      ]),
    ];
    const { frames } = await watched({ states, waits: 2 });
    assert.equal(frames[0]?.[0], '1 live batch');
    assert.equal(frames[1]?.[0], '2 live batches');
  });

  it('shows each code point outside U+0020 to U+007E of a row as an escape with four hex digits, and a line break of a Stuck row as a space (ADR 0467), so neither a line break nor a control character can act on the terminal', async () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf(14)),
      eventBuilders['batch.stuck'](
        findingsBlock(14, 'caf\u00e9\nforged\u2028line \u001b[2K\u0007'),
      ),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    const [frame = []] = frames;
    assert.equal(frame.length, 3);
    assert.match(
      frame[2] ?? '',
      /blocked at review \(findings\): caf\\u00e9 forged line \\u001b\[2K\\u0007 \(foedrum stuck\)$/,
    );
    for (const line of frame) assert.match(line, /^[ -~]*$/);
  });

  it('cuts each line to the width of the terminal less one, after the escapes', async () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf(14)),
      eventBuilders['batch.stuck'](findingsBlock(14, 'caf\u00e9 and more')),
    ];
    const states = [stateOf(events)];
    const [, row = '', wide = ''] = (await watched({ states, columns: 300 })).frames[0] ?? [];
    const at = wide.indexOf('\\u00e9');
    assert.notEqual(at, -1, wide);
    // The cut falls inside the escape: three characters of it stay.
    const { frames } = await watched({ states, columns: at + 4 });
    assert.deepEqual(frames[0], ['1 live batch', row.slice(0, at + 3), wide.slice(0, at + 3)]);
  });

  it('cuts the lines of the attempts to the width less one too', async () => {
    const { frames } = await watched({ states: [stateOf(brewing(12, 'implement'))], columns: 12 });
    assert.deepEqual(frames[0]?.at(-1), '  implement');
  });

  it("shows the whole board when it fills the terminal's height less one exactly", async () => {
    const events = [...brewing(12, 'implement'), ...brewing(13, 'review')];
    const { frames } = await watched({ states: [stateOf(events)], rows: 6 });
    assert.equal(frames[0]?.length, 5);
    assert.equal(frames[0]?.at(-1), '  review #1 / 0s');
  });

  it('drops the lines of the attempts before any row of a batch when the board does not fit', async () => {
    const events = [...brewing(12, 'implement'), ...brewing(13, 'review')];
    const { frames } = await watched({ states: [stateOf(events)], rows: 4 });
    assert.deepEqual(frames[0], [
      '2 live batches',
      ...columns(
        [
          rowOf('#12', 'running', 'implement #1 started', '', '0s'),
          rowOf('#13', 'running', 'review #1 started', '', '0s'),
        ],
        '',
      ),
    ]);
  });

  it('ends a board that is too tall with a line that says how many batches it leaves out, in the height less one', async () => {
    const events = [11, 12, 13, 14, 15, 16].map((issue) =>
      eventBuilders['batch.ordered'](orderOf(issue)),
    );
    const { frames } = await watched({ states: [stateOf(events)], rows: 6 });
    assert.deepEqual(frames[0], [
      '6 live batches',
      ...columns(
        [
          rowOf('#11', 'queued', ROUTED),
          rowOf('#12', 'queued', ROUTED),
          rowOf('#13', 'queued', ROUTED),
        ],
        '',
      ),
      'and 3 more batches',
    ]);
  });

  it('leaves out the lines of the attempts of a board that is too tall, and says how many batches it leaves out', async () => {
    const events = [12, 13, 14, 15].flatMap((issue) => brewing(issue, 'implement'));
    const { frames } = await watched({ states: [stateOf(events)], rows: 5 });
    assert.deepEqual(frames[0], [
      '4 live batches',
      ...columns(
        [
          rowOf('#12', 'running', 'implement #1 started', '', '0s'),
          rowOf('#13', 'running', 'implement #1 started', '', '0s'),
        ],
        '',
      ),
      'and 2 more batches',
    ]);
  });

  it('waits a second between boards, on the shell, and has drawn the first board before it waits', async () => {
    const { waited, framesAtWait } = await watched({ waits: 3 });
    assert.deepEqual(waited, [1000, 1000, 1000]);
    assert.ok((framesAtWait[0] ?? 0) >= 1, 'the first board was drawn before the first wait');
  });

  it('draws the board again, cut to the new size, when the terminal is resized', async () => {
    const events = [
      eventBuilders['batch.ordered'](orderOf(14)),
      eventBuilders['batch.stuck'](
        findingsBlock(14, 'a summary of some length that a narrow terminal cuts'),
      ),
    ];
    // The resize comes in the one wait, which also stops the watch: the board after it is the
    // resize's own, not the next second's.
    const { frames } = await watched({
      states: [stateOf(events)],
      waits: 1,
      onWait: (_n, board) => {
        board.size.columns = 20;
        for (const handler of board.handlers) handler();
      },
    });
    assert.ok((frames[0]?.[1]?.length ?? 0) > 19, 'the first board is as wide as the terminal was');
    assert.equal(frames.length, 2, 'one board on the resize');
    assert.ok((frames[1]?.length ?? 0) > 0);
    for (const line of frames[1] ?? []) assert.ok(line.length <= 19, line);
  });

  it('ends on a stop with exit code 0, nothing on the output, the last board left on screen and a line feed, and the resize no longer listened for', async () => {
    const { result, calls, handlers, frames } = await watched({ waits: 3 });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.ok(frames.length >= 1);
    assert.equal(calls.at(-1), 'finish');
    assert.equal(calls.filter((call) => call === 'finish').length, 1);
    assert.equal(handlers.size, 0);
  });

  it('listens for a resize while it draws', async () => {
    let listening: number | undefined;
    await watched({
      waits: 2,
      onWait: (n, board) => {
        if (n === 1) listening = board.handlers.size;
      },
    });
    assert.equal(listening, 1);
  });

  it('shows the whole board, with every attempt, when the height of the terminal is unknown', async () => {
    const events = [12, 13, 14].flatMap((issue) => brewing(issue, 'implement'));
    const { frames } = await watched({ states: [stateOf(events)], rows: undefined });
    assert.equal(frames[0]?.length, 7);
    assert.equal(frames[0]?.at(-1), '  implement #1 / 0s');
  });

  it('shows only the first line on a terminal of two rows, in the height less one', async () => {
    const { frames } = await watched({
      states: [
        stateOf([
          eventBuilders['batch.ordered'](orderOf(11)),
          eventBuilders['batch.ordered'](orderOf(12)),
        ]),
      ],
      rows: 2,
    });
    assert.deepEqual(frames[0], ['2 live batches']);
  });
});

describe('foedrum status --watch: a store that cannot be read', () => {
  const unread = 'could not read the store: database is locked; trying again each second';

  it('keeps the last board with one line that says the store could not be read, and draws the board again once it reads', async () => {
    const good = stateOf([eventBuilders['batch.ordered'](orderOf(11))]);
    const { result, frames } = await watched({
      states: [good, new Error('database is locked'), good],
      waits: 3,
    });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    const board = ['1 live batch', columns([rowOf('#11', 'queued', ROUTED)], '')[0]];
    assert.deepEqual(frames, [board, [...board, unread], board]);
  });

  it('says in one line that the store could not be read when the first read fails', async () => {
    const { result, frames } = await watched({ states: [new Error('database is locked')] });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(frames, [[unread]]);
  });

  it('keeps the line about the store within the height less one, in place of the last row', async () => {
    const good = stateOf([
      eventBuilders['batch.ordered'](orderOf(11)),
      eventBuilders['batch.ordered'](orderOf(12)),
    ]);
    const { frames } = await watched({
      states: [good, new Error('database is locked')],
      rows: 4,
      waits: 2,
    });
    assert.deepEqual(frames[1], [...(frames[0] ?? []).slice(0, 2), unread]);
  });

  it('draws the line about the store from a resize too, and the resize handler throws nothing', async () => {
    const good = stateOf([eventBuilders['batch.ordered'](orderOf(11))]);
    const { frames } = await watched({
      states: [good, new Error('database is locked')],
      onWait: (_n, board) => {
        for (const handler of board.handlers) handler();
      },
    });
    assert.deepEqual(frames[1], [...(frames[0] ?? []), unread]);
  });
});

describe('foedrum status --watch: off a terminal', () => {
  it('refuses with one line and exit code 1, reading no store and waiting for nothing', async () => {
    const shell: WatchShell = {
      terminal: undefined,
      state: () => assert.fail('the store was read'),
      signal: new AbortController().signal,
      clock: () => assert.fail('the clock was read'),
      wait: () => assert.fail('it waited'),
    };
    assert.deepEqual(await watchStatus(shell), {
      exitCode: 1,
      stdout: '',
      stderr: 'foedrum status --watch needs a terminal; foedrum status prints the batches once\n',
    });
  });
});

describe('foedrum status --watch: a batch whose rendering throws (ADR 0335)', () => {
  it('shows it as it cannot be read, and the others', async () => {
    const state = stateOf([
      eventBuilders['batch.ordered'](orderOf(1)),
      eventBuilders['batch.ordered'](orderOf(2)),
    ]);
    const broken = state.batches.get('2-1');
    assert.ok(broken);
    const lane = {
      kind: 'stuck',
      reason: { kind: 'unknown' } as never,
      options: ['cancel'],
      remindAt: REMIND,
    } as const;
    const batches = new Map(state.batches).set('2-1', { ...broken, lane });
    const { frames } = await watched({ states: [{ ...state, batches }] });
    const frame = frames.at(-1)?.join('\n') ?? '';
    assert.match(frame, /^#1 /m);
    assert.match(frame, /^#2 .*\n {2}cannot be read: /m);
  });
});

describe('foedrum status --watch: the command layer', () => {
  const storeWith = (events: readonly Event[]): EventStore => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    // A serve drives this Brewery, so no line above the board says that none does.
    return { ...store, serveSeen: () => new Date(T0) };
  };

  const context = (overrides: Partial<CliContext> = {}): CliContext => ({
    cwd: '/work/brewery',
    gatherDoctorFacts: async () => linux(),
    openStore: () => undefined,
    openWritableStore: () => undefined,
    recipes: () => ({ find: () => undefined }),
    brewers: () => assert.fail('no brewer files to read'),
    lenses: () => assert.fail('no lens files to read'),
    user: () => 'ada',
    surface: 'terminal',
    now: () => new Date(T0),
    zone: () => 'UTC',
    readKeptBranches: async () => assert.fail('no kept branch to read'),
    resolveRewindCommits: async () => assert.fail('no commit to resolve'),
    config: () => assert.fail('no foedrum.jsonc to read'),
    claims: () => assert.fail('no claim host to reach'),
    queue: () => assert.fail('no queue to read'),
    serve: async () => assert.fail('no serve here'),
    brew: async () => assert.fail('no brew here'),
    watch: async () => assert.fail('no watch here'),
    resume: async () => assert.fail('no session to resume'),
    applyEffects: async () => [],
    driverRuns: () => true,
    setupProblems: async () => [],
    init: async () => assert.fail('no init here'),
    version: () => assert.fail('no version here'),
    env: {},
    ...overrides,
  });

  const run = (argv: string[], overrides: Partial<CliContext> = {}): Promise<CliResult> =>
    runCli(argv, context(overrides));

  it('runs the function the context gives for --watch, with its result, and opens no store itself', async () => {
    const result = { exitCode: 1, stdout: '', stderr: 'foedrum status --watch: seen\n' };
    let calls = 0;
    const watch = async () => {
      calls++;
      return result;
    };
    const opened = (): EventStore => assert.fail('the command opened the store');
    assert.deepEqual(await run(['status', '--watch'], { watch, openStore: opened }), result);
    assert.equal(calls, 1);
  });

  it('takes the watch flag in the status command schema', () => {
    assert.equal(StatusCommand.safeParse({ command: 'status', watch: true }).success, true);
  });

  it('takes the watch flag only as true in the status command schema', () => {
    assert.equal(StatusCommand.safeParse({ command: 'status', watch: false }).success, false);
    assert.equal(StatusCommand.safeParse({ command: 'status', watch: 'yes' }).success, false);
  });

  it('lists --watch among the options of status in the usage', async () => {
    const { stdout } = await run(['--help']);
    assert.match(stdout, /^ +status \[<order>\] \[--watch\] +/m);
  });

  it('prints the plain status byte for byte, without calling the watch', async () => {
    // Room for every order, so no limit line comes above the board.
    const config = (): BreweryConfig =>
      ({
        ...BreweryConfig.parse(breweryConfig({ repositories: {} })),
        openOrders: 20,
      }) as BreweryConfig;
    const result = await run(['status'], {
      openStore: () =>
        storeWith([
          eventBuilders['batch.ordered'](orderOf(11)),
          eventBuilders['batch.ordered'](orderOf(12)),
        ]),
      config,
    });
    assert.deepEqual(result, {
      exitCode: 0,
      stdout: `2 batches\n\n  11-1  #11  queued  ${ROUTED}\n  12-1  #12  queued  ${ROUTED}\n`,
      stderr: '',
    });
  });
});

describe('foedrum status --watch: the issue a batch builds and its pull requests (ADR 0520)', () => {
  const APP_PR = 'https://github.com/acme/app/pull/40';
  /** A Brewery of acme's, whose foedrum.jsonc gives acme/app the alias `app`. */
  const names: BoardNames = { brewery: 'acme/brewery', aliases: new Map([['acme/app', 'app']]) };

  /** A batch that claimed acme/app#7 as `app-7`, its order Brewery issue #45, brewing `stepId`. */
  const claimed = (more: Event[] = []): Event[] => [
    eventBuilders['batch.ordered']({
      batchId: 'app-7',
      order: { issue: 7, repo: 'acme/app' },
      routeBy: ROUTE_BY,
    }),
    eventBuilders['effect.applied'](effectOf('app-7', 'order.issue', 45)),
    ...more,
  ];
  const run = (stepId: string): Event[] => [
    eventBuilders['step.scheduled']({
      batchId: 'app-7',
      stepId,
      attempt: 1,
      deadlineAt: DEADLINE,
    }),
    eventBuilders['step.started']({ batchId: 'app-7', stepId, attempt: 1, at: iso(T0) }),
  ];

  it('names the issue a claimed batch builds on the line under its row, by its alias', async () => {
    const { frames } = await watched({ states: [stateOf(claimed())], names });
    assert.equal(frames[0]?.[2], '  app #7');
  });

  it("adds its pull request once it has one, by its number in the issue's own repository", async () => {
    const { frames } = await watched({
      states: [
        stateOf(
          claimed([eventBuilders['effect.applied'](effectOf('app-7', 'pull_request', APP_PR))]),
        ),
      ],
      names,
    });
    assert.deepEqual(frames[0]?.slice(2, 4), ['  app #7', '  PR #40']);
  });

  it('names a pull request in another repository by that repository', () => {
    const state = stateOf(
      claimed([
        eventBuilders['effect.applied'](
          effectOf('app-7', 'pull_request', 'https://github.com/acme/lib/pull/3'),
        ),
      ]),
    );
    const batch = state.batches.get('app-7') ?? assert.fail('no batch');
    assert.deepEqual(issueLine(state, batch, names), ['  app #7', '  PR lib #3']);
  });

  it("puts the line before the running attempt's line", async () => {
    const { frames } = await watched({
      states: [
        stateOf(
          claimed([
            ...run('green'),
            eventBuilders['effect.applied'](effectOf('app-7', 'pull_request', APP_PR)),
          ]),
        ),
      ],
      names,
    });
    assert.deepEqual(frames[0]?.slice(2), ['  app #7', '  PR #40', '  green #1 / 0s']);
  });

  it('puts the line before a Stuck reason', async () => {
    const stuck = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'app-7',
      reason: {
        kind: 'blocked',
        stepId: 'review',
        blockerKind: 'findings',
        summary: 'two findings',
      },
      options: ['retry', 'cancel'],
      remindAt: REMIND,
    });
    const { frames } = await watched({ states: [stateOf(claimed([stuck]))], names });
    assert.equal(frames[0]?.[2], '  app #7');
    assert.match(frames[0]?.[3] ?? '', /^ {2}new kind: blocked at review/);
  });

  it("puts a Stuck batch's pause on a line of its own under its reason", async () => {
    const stuck = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'app-7',
      reason: {
        kind: 'blocked',
        stepId: 'review',
        blockerKind: 'findings',
        summary: 'two findings',
      },
      options: ['retry', 'cancel'],
      remindAt: REMIND,
    });
    const pause = eventBuilders['order.paused']({
      order: { issue: 7, repo: 'acme/app' },
      by: 'ann',
      via: 'terminal',
    });
    const { frames } = await watched({ states: [stateOf(claimed([stuck, pause]))], names });
    assert.match(frames[0]?.[3] ?? '', /^ {2}new kind: blocked at review/);
    assert.doesNotMatch(frames[0]?.[3] ?? '', /paused/);
    assert.equal(frames[0]?.[4], '  paused by ann');
  });

  it('shows no line for a batch whose row already names its order and that has no pull request', async () => {
    const { frames } = await watched({ states: [stateOf(brewing(12, 'implement'))] });
    assert.deepEqual(frames[0]?.slice(2), ['  implement #1 / 0s']);
  });

  it("shows a Brewery issue batch's pull request alone, by its repository", () => {
    const state = stateOf([
      eventBuilders['batch.ordered'](orderOf(12)),
      eventBuilders['effect.applied'](effectOf('12-1', 'pull_request', APP_PR)),
    ]);
    const batch = state.batches.get('12-1') ?? assert.fail('no batch');
    assert.deepEqual(issueLine(state, batch, names), ['  PR app #40']);
  });

  it('names each pull request of a split order on tap, in the order they opened', () => {
    const state = stateOf([
      ...claimed(),
      eventBuilders['batch.on_tap']({
        batchId: 'app-7',
        pullRequests: [APP_PR, 'https://github.com/acme/app/pull/41'],
      }),
    ]);
    const batch = state.batches.get('app-7') ?? assert.fail('no batch');
    assert.deepEqual(issueLine(state, batch, names), ['  app #7', '  PR #40  PR #41']);
  });

  it('names each pull request a learning batch opened, in the order they opened', () => {
    const own = 'https://github.com/acme/brewery/pull/3';
    const state = stateOf(learnedBatch('12-1', 12, [APP_PR, own]));
    const batch = state.batches.get('12-1') ?? assert.fail('no batch');
    assert.deepEqual(issueLine(state, batch, names), ['  PR app #40  PR #3']);
  });
});

describe('foedrum status --watch: the issue line and the pull request line under a row (ADR 0553)', () => {
  /** A Brewery of acme's, whose foedrum.jsonc gives acme/app the alias `app`. */
  const names: BoardNames = { brewery: 'acme/brewery', aliases: new Map([['acme/app', 'app']]) };
  const claimedOf = (repo: string, batchId: string, issue: number, order: number): Event[] => [
    eventBuilders['batch.ordered']({ batchId, order: { issue, repo }, routeBy: ROUTE_BY }),
    eventBuilders['effect.applied'](effectOf(batchId, 'order.issue', order)),
  ];
  /** The breakdown of the order batch `parent` brews into the sub-order `issue` of acme/app. */
  const splitOf = (parent: string, issue: number) => ({
    batchId: parent,
    subOrders: [{ issue, repo: 'acme/app' }],
    dependencies: [],
  });
  /** The order of the sub-order `issue` that the order batch `parent` split off. */
  const subOrderOf = (issue: number, parent: string) => ({
    batchId: `${issue}-1`,
    order: { issue },
    parentBatchId: parent,
    routeBy: ROUTE_BY,
  });
  // Brewery issue #105 is the order of acme/app#1385, claimed as app-1385, split into sub-order #118.
  const claimedSubOrder = (more: Event[] = []): State =>
    stateOf([
      ...claimedOf('acme/app', 'app-1385', 1385, 105),
      eventBuilders['order.decomposed'](splitOf('app-1385', 118)),
      eventBuilders['batch.ordered'](subOrderOf(118, 'app-1385')),
      ...more,
    ]);
  const batchOf = (state: State, id: string) =>
    state.batches.get(id) ?? assert.fail(`no batch ${id}`);
  const pr = (repo: string, n: number): string => `https://github.com/${repo}/pull/${n}`;

  it("names a sub-order's parent order and the issue that order claims", () => {
    const state = claimedSubOrder();
    assert.deepEqual(issueLine(state, batchOf(state, '118-1'), names), [
      '  sub-order of #105 | app #1385',
    ]);
  });

  it('names only the parent order of a sub-order of an order that claims no issue', () => {
    const state = stateOf([
      eventBuilders['batch.ordered']({
        batchId: '105-1',
        order: { issue: 105 },
        routeBy: ROUTE_BY,
      }),
      eventBuilders['order.decomposed'](splitOf('105-1', 118)),
      eventBuilders['batch.ordered'](subOrderOf(118, '105-1')),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, '118-1'), names), ['  sub-order of #105']);
  });

  it('names a claimed batch by its alias, a space and its number', () => {
    const state = stateOf(claimedOf('acme/app', 'app-7', 7, 45));
    assert.deepEqual(issueLine(state, batchOf(state, 'app-7'), names), ['  app #7']);
  });

  it("puts a sub-order's pull request in a target repository on a line of its own, by its alias", () => {
    const state = claimedSubOrder([
      eventBuilders['effect.applied'](effectOf('118-1', 'pull_request', pr('acme/app', 1438))),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, '118-1'), names), [
      '  sub-order of #105 | app #1385',
      '  PR app #1438',
    ]);
  });

  it("names a pull request in the batch's own repository by its number alone", () => {
    const state = stateOf([
      ...claimedOf('acme/app', 'app-7', 7, 45),
      eventBuilders['effect.applied'](effectOf('app-7', 'pull_request', pr('acme/app', 40))),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, 'app-7'), names), ['  app #7', '  PR #40']);
  });

  it('puts two pull requests on one line, in the order they opened', () => {
    const state = stateOf([
      ...claimedOf('acme/app', 'app-7', 7, 45),
      eventBuilders['batch.on_tap']({
        batchId: 'app-7',
        pullRequests: [pr('acme/app', 41), pr('acme/lib', 3)],
      }),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, 'app-7'), names), [
      '  app #7',
      '  PR #41  PR lib #3',
    ]);
  });

  it("names a repository of the Brewery's owner with no alias by its name", () => {
    const state = stateOf([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: ROUTE_BY }),
      eventBuilders['effect.applied'](effectOf('12-1', 'pull_request', pr('acme/lib', 3))),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, '12-1'), names), ['  PR lib #3']);
  });

  it('names an issue and a pull request of another owner in full', () => {
    const state = stateOf([
      ...claimedOf('other/app', 'oapp-7', 7, 45),
      eventBuilders['effect.applied'](effectOf('oapp-7', 'pull_request', pr('other/lib', 9))),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, 'oapp-7'), names), [
      '  other/app #7',
      '  PR other/lib #9',
    ]);
  });

  it("names every repository in full when foedrum.jsonc gives no Brewery's owner", () => {
    const state = claimedSubOrder([
      eventBuilders['effect.applied'](effectOf('118-1', 'pull_request', pr('acme/app', 1438))),
    ]);
    assert.deepEqual(issueLine(state, batchOf(state, '118-1')), [
      '  sub-order of #105 | acme/app #1385',
      '  PR acme/app #1438',
    ]);
  });

  it('gives no line for a Brewery order with no pull request', () => {
    const state = stateOf([eventBuilders['batch.ordered'](orderOf(12))]);
    assert.deepEqual(issueLine(state, batchOf(state, '12-1'), names), []);
  });

  it("draws the issue line, then the pull request line, before a sub-order's attempt", async () => {
    const state = claimedSubOrder([
      eventBuilders['effect.applied'](effectOf('118-1', 'pull_request', pr('acme/app', 1438))),
      eventBuilders['step.scheduled']({
        batchId: '118-1',
        stepId: 'green',
        attempt: 1,
        deadlineAt: DEADLINE,
      }),
      eventBuilders['step.started']({ batchId: '118-1', stepId: 'green', attempt: 1, at: iso(T0) }),
    ]);
    const { frames } = await watched({ states: [state], names });
    const board = frames[0] ?? [];
    const row = board.findIndex((line) => line.startsWith('#118 '));
    assert.deepEqual(board.slice(row + 1, row + 4), [
      '  sub-order of #105 | app #1385',
      '  PR app #1438',
      '  green #1 / 0s',
    ]);
  });

  it('drops both lines with the rest under the rows when the board is too tall, and keeps the rows', async () => {
    const state = claimedSubOrder([
      eventBuilders['effect.applied'](effectOf('118-1', 'pull_request', pr('acme/app', 1438))),
    ]);
    // Under the header, two rows, the claimed order's line and the sub-order's two: five lines,
    // where the height of 6 leaves four, as many as one line under each row would take.
    const { frames } = await watched({ states: [state], names, rows: 6 });
    const board = frames[0] ?? [];
    assert.equal(board.length, 3);
    assert.ok(board[2]?.startsWith('#118 '), board.join('\n'));
    assert.deepEqual(
      board.filter((line) => line.startsWith('  ')),
      [],
    );
  });

  it('reads the Brewery and the aliases of its repositories from foedrum.jsonc', () => {
    const config = BreweryConfig.parse(
      breweryConfig({
        brewery: 'acme/brewery',
        repositories: {
          'Acme/App': repositoryConfig({ alias: 'app' }),
          'acme/lib': repositoryConfig(),
        },
      }),
    );
    assert.deepEqual(boardNames(config), {
      brewery: 'acme/brewery',
      aliases: new Map([['acme/app', 'app']]),
    });
  });

  it('gives no names when foedrum.jsonc names no Brewery', () => {
    assert.equal(boardNames(BreweryConfig.parse(breweryConfig({ repositories: {} }))), undefined);
  });
});

describe("foedrum status --watch: a running batch's few words (ADR 0558)", () => {
  it('leaves the few words of a running batch empty and keeps its attempt line under its row', async () => {
    const { frames } = await watched({ states: [stateOf(brewing(12, 'implement'))] });
    assert.deepEqual(frames[0], [
      '1 live batch',
      columns([rowOf('#12', 'running', '', '', '0s')], '')[0],
      '  implement #1 / 0s',
    ]);
  });

  it('keeps the few words of a Stuck batch whose attempt ran, beside a running batch, the columns aligned', async () => {
    const events = [
      ...brewing(12, 'implement'),
      ...brewing(14, 'review'),
      eventBuilders['batch.stuck'](findingsBlock(14, 'denied Bash(curl)', iso(T0))),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    const [running, stuck] = columns(
      [
        rowOf('#12', 'running', '', '', '0s'),
        rowOf('#14', 'waiting for you', 'look at a failure', '', '0s'),
      ],
      '',
    );
    assert.deepEqual(frames[0], [
      '2 live batches',
      running,
      '  implement #1 / 0s',
      stuck,
      '  new kind: blocked at review (findings): denied Bash(curl) (foedrum stuck)',
    ]);
  });

  it('keeps the few words of a ready batch beside a running batch, the columns aligned', async () => {
    const events = [
      ...brewing(12, 'implement'),
      eventBuilders['batch.ordered'](orderOf(13)),
      eventBuilders['step.scheduled']({ ...stepOf(13, 'implement'), deadlineAt: DEADLINE }),
    ];
    const { frames } = await watched({ states: [stateOf(events)] });
    const [running, ready] = columns(
      [
        rowOf('#12', 'running', '', '', '0s'),
        rowOf('#13', 'ready', 'implement #1 is scheduled, not started yet'),
      ],
      '',
    );
    assert.deepEqual(frames[0], ['2 live batches', running, '  implement #1 / 0s', ready]);
  });
});
