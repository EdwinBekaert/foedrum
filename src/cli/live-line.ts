// The live line of the commands that drive batches on a terminal: what the batches' attempts do,
// fitted to the terminal and redrawn each second, with a mark that turns on a timer of its own.
// `foedrum brew` draws one line; `foedrum serve` draws one line for each batch. The rules are
// docs/design/humans/brew.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import type { Doing } from '../engine/driver.ts';
import type { Batch } from '../engine/fold.ts';
import { orderEffects } from '../engine/issue-claims.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import type { LiveLinesTerminal, LiveTerminal, ServeShell } from './serve.ts';

/** `ms` as whole seconds, minutes from one and hours from one: `30s`, `1m 0s`, `17h 22m`. */
export const elapsed = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

/** An attempt of a batch that runs now: named `<step> #<n>`, and the ref the driver reports it by. */
export interface Running {
  label: string;
  ref: AttemptRef;
}

/** The attempts of `batch` that run now. */
export const runningAttempts = (batch: Batch): Running[] =>
  [...batch.steps.values()].flatMap(({ id, attempts }) =>
    [...attempts.values()]
      .filter((attempt) => attempt.phase === 'started' && attempt.abandoned !== true)
      .map(({ attempt }) => ({
        label: `${id} #${attempt}`,
        ref: { batchId: batch.id, stepId: id, attempt },
      })),
  );

/** How often the moving mark turns, as `gh`'s does. */
const MARK_MS = 120;
/** How often the live line's words are read again and redrawn, apart from the tick. */
const REDRAW_MS = 1000;
/** What holds the mark's column while a line is fitted to the terminal. */
const MARK_ROOM = '|';
/** The longest a tool's name is shown, before it is escaped. */
const TOOL_NAME_MAX = 64;
/** The width of a terminal that does not say. */
const UNKNOWN_COLUMNS = 80;

/**
 * What the live line shows of one running attempt, one part each: a line short of room drops the
 * last first.
 */
const attemptParts = (
  label: string,
  ms: number,
  progress: AttemptProgress | undefined,
): string[] => {
  const parts = [label, elapsed(ms)];
  if (progress?.settingUp === true) {
    parts.push('setup');
  } else {
    if (progress?.turn !== undefined) parts.push(`turn ${progress.turn}`);
    const tool = progress?.lastTool;
    if (tool !== undefined) {
      const name = tool.name.slice(0, TOOL_NAME_MAX);
      parts.push(tool.word === undefined ? name : `${name} ${tool.word}`);
    }
    if (progress?.denied === true) parts.push('denied');
  }
  return parts;
};

/**
 * `line` in ASCII only: the ellipsis a cut text ends with as three dots, every other
 * UTF-16 unit outside U+0020 to U+007E as a `\uXXXX` escape.
 */
const ascii = (line: string): string =>
  line
    .replaceAll('…', '...')
    .replace(/[^ -~]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** `line` in ASCII only, cut from the end to one character less than the terminal's width. */
export const fit = (line: string, columns: number | undefined): string =>
  ascii(line).slice(0, Math.max(0, (columns ?? UNKNOWN_COLUMNS) - 1));

/**
 * A cell that leads a batch's line: words, or an amount and its unit, which serve's lines
 * right-align so that the units of a column line up.
 */
export type LeadCell = string | { amount: string; unit: string };

const cellText = (cell: LeadCell): string =>
  typeof cell === 'string' ? cell : `${cell.amount} ${cell.unit}`;

/** What the live line says of one batch: the cells that lead it, and its attempts, each in its parts. */
interface BatchParts {
  lead: readonly LeadCell[];
  attempts: readonly (readonly string[])[];
}

/**
 * The live line: a column for the mark, then each batch's lead and its attempts, fitted to the
 * terminal. Side by side, the attempts of every batch of the line give up their last parts together
 * before any of them is cut off.
 */
const liveLine = (batches: readonly BatchParts[], columns: number | undefined) => {
  const joined = (keep: number): string =>
    `${MARK_ROOM} ${batches
      .map(
        ({ lead, attempts }) =>
          `${lead.map(cellText).join(' ')} / ${attempts.map((parts) => parts.slice(0, keep).join(' / ')).join(' ; ')}`,
      )
      .join(' ; ')}`;
  const attempts = batches.flatMap((batch) => batch.attempts);
  let keep = Math.max(...attempts.map((parts) => parts.length));
  while (
    attempts.length > 1 &&
    keep > 1 &&
    ascii(joined(keep)).length > (columns ?? UNKNOWN_COLUMNS) - 1
  ) {
    keep--;
  }
  return fit(joined(keep), columns);
};

/** How the batches become the lines drawn, each fitted to `columns` and led by a column for the mark. */
type Layout = (
  batches: readonly BatchParts[],
  leading: string | undefined,
  columns: number | undefined,
) => string[];

/** All the batches on one line; brew has no wind-down to lead them, so `leading` is only for no batch. */
const oneLine: Layout = (batches, _leading, columns) => [liveLine(batches, columns)];

/**
 * The batches' lines in columns: each batch's lead cells and its step, each column as wide as its
 * widest on the lines drawn, an amount right-aligned so its unit lines up, a column no line has a
 * value for left out; then what its attempts do now. A line longer than `columns` less one drops
 * its parts from the end until it fits, its number last, and is cut only past that.
 */
const columned = (batches: readonly BatchParts[], columns: number | undefined): string[] => {
  const rows = batches.map(({ lead, attempts }) => {
    const [[step = '', ...now] = [], ...others] = attempts.map((parts) => parts.map(ascii));
    const told = others.flatMap(([label = '', ...parts]) => [`; ${label}`, ...parts]);
    const cells = lead.map((cell) =>
      typeof cell === 'string'
        ? ascii(cell)
        : { amount: ascii(cell.amount), unit: ascii(cell.unit) },
    );
    return { cells, step, now: [...now, ...told] };
  });
  const count = Math.max(...rows.map(({ cells }) => cells.length));
  const widths = Array.from({ length: count }, (_, i) => {
    const column = rows.map(({ cells }) => cells[i] ?? '');
    const amount = Math.max(
      ...column.map((cell) => (typeof cell === 'string' ? 0 : cell.amount.length)),
    );
    const unit = Math.max(
      ...column.map((cell) => (typeof cell === 'string' ? 0 : cell.unit.length)),
    );
    const words = Math.max(...column.map((cell) => (typeof cell === 'string' ? cell.length : 0)));
    return { amount, unit, width: Math.max(words, unit === 0 ? 0 : amount + 1 + unit) };
  });
  const stepWidth = Math.max(...rows.map(({ step }) => step.length));
  const room = (columns ?? UNKNOWN_COLUMNS) - 1;
  return rows.map(({ cells, step, now }) => {
    const padded = widths.flatMap(({ amount, unit, width }, i) => {
      if (width === 0) return [];
      const cell = cells[i] ?? '';
      return [
        typeof cell === 'string'
          ? cell.padEnd(width)
          : `${cell.amount.padStart(amount)} ${cell.unit.padEnd(unit)}`.padEnd(width),
      ];
    });
    const parts = [...padded, step.padEnd(stepWidth)];
    const joined = (keep: number): string => {
      const doing = now.slice(0, Math.max(0, keep - parts.length)).join(' ');
      return `${MARK_ROOM} ${parts.slice(0, keep).join('  ')}  ${doing}`.trimEnd();
    };
    let keep = parts.length + now.length;
    while (keep > 1 && joined(keep).length > room) keep--;
    return joined(keep);
  });
};

/**
 * One line for each batch, after a line of its own for `leading`, each fitted on its own. The
 * terminal's last row stays free: when the lines are more than its height less one, the last is
 * how many batches more there are.
 */
const lineEach =
  (rows: () => number | undefined): Layout =>
  (batches, leading, columns) => {
    const lead = leading === undefined ? [] : [`${MARK_ROOM} ${leading}`];
    const lines = columned(batches, columns);
    const height = rows();
    const free = height === undefined ? lines.length : Math.max(1, height - 1) - lead.length;
    const shown = Math.max(0, free - 1);
    const kept =
      lines.length > free
        ? [...lines.slice(0, shown), `${MARK_ROOM} and ${lines.length - shown} more batches`]
        : lines;
    return [...lead, ...kept].map((line) => fit(line, columns));
  };

/**
 * The columns a line is fitted to on `terminal`: its width, less one where a mark is not ASCII. A
 * braille frame can take two columns, as in Windows Terminal drawing it from a fallback font, and a
 * line that filled the width would wrap, so each redraw would land on a new row.
 */
const room = (terminal: Pick<LiveTerminal, 'marks' | 'columns'>): number | undefined => {
  const columns = terminal.columns();
  if (!terminal.marks.some((mark) => /[^ -~]/.test(mark))) return columns;
  return (columns ?? UNKNOWN_COLUMNS) - 1;
};

/** What the live line shows of one batch it reads. */
export interface LiveBatch {
  /**
   * The batch's id, which what the driver does for one batch is told by; without it, the line says
   * only what the command does for every batch.
   */
  id?: string;
  /** The cells that lead the batch's line at `at`, its Brewery number as the line says it first: `#34`. */
  lead: (at: number) => readonly LeadCell[];
  /**
   * The evaluation issue the batch's order waits for, which the line says in place of anything the
   * batch does.
   */
  waitsFor?: number | undefined;
  /** The attempts of the batch that run now. */
  running: Running[];
  /** What the driver reports of one of them. */
  progressOf: (ref: AttemptRef) => AttemptProgress | undefined;
}

/**
 * How brew's line leads its batch: `number` and the time its attempts brewed at `at`, from
 * `brewedMs`, which stands still between attempts: `#34 brewed 24m 54s`.
 */
export const brewedLead =
  (number: string, brewedMs: (at: number) => number) =>
  (at: number): LeadCell[] => [`${number} brewed ${elapsed(brewedMs(at))}`];

/** What the live line needs: the shell's, and the batches it shows each time it is drawn. */
interface LiveLineOptions extends Pick<ServeShell, 'clock' | 'wait' | 'signal'> {
  /** The terminal it is drawn on; none, and nothing is drawn. */
  terminal: LiveTerminal | undefined;
  /** The batches the line shows now: one part each, and none while nothing is driven. */
  batches: () => LiveBatch[];
  /** What the line says before its batches, such as that the Brewery winds down. */
  lead?: () => string | undefined;
}

/** What the live lines need: the live line's, on a terminal that draws one line for each batch. */
export interface LiveLinesOptions extends Omit<LiveLineOptions, 'terminal'> {
  /** The terminal they are drawn on; none, and nothing is drawn. */
  terminal: LiveLinesTerminal | undefined;
}

/** A turn of the event loop, so a call that needs no time ends before the live line waits beside it. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The batch the driver spends time on in `what`. */
export const doingBatch = (what: Doing): string =>
  what.kind === 'clean' ? what.batchId : what.key.batchId;

/** What the live line says while the driver spends time on `what`. */
export const doingWords = (what: Doing): string => {
  if (what.kind === 'clean') return 'cleaning up the worktrees of the batch';
  const { effect } = what.key;
  if (effect.startsWith('status.')) return 'writing the status comment';
  if (effect === orderEffects.open) return 'opening the Brewery issue';
  if (/^(?:push|pull_request|body)(?:\.|$)/.test(effect)) return 'opening the pull request';
  return `applying ${effect}`;
};

/**
 * The live lines of `options.terminal`, drawn from `start` to `stop`: one line for each batch, as
 * `createLiveLine` returns its one line; with no terminal, nothing is drawn.
 */
export const createLiveLines = ({ terminal, ...options }: LiveLinesOptions) =>
  createLive(
    terminal,
    lineEach(() => terminal?.rows()),
    options,
  );

/** The live line of `options.terminal`, drawn from `start` to `stop`; with no terminal, nothing is. */
export const createLiveLine = ({ terminal, ...options }: LiveLineOptions) =>
  createLive(
    terminal && {
      ...terminal,
      redraw: (lines) => {
        for (const line of lines) terminal.rewrite(line);
      },
    },
    oneLine,
    options,
  );

/** What `createLive` draws on: the lines it is given, in place over the last ones it drew. */
type Surface = Pick<LiveLinesTerminal, 'marks' | 'columns' | 'onResize' | 'clear' | 'redraw'>;

const createLive = (
  terminal: Surface | undefined,
  layout: Layout,
  {
    signal,
    clock,
    wait,
    batches,
    lead: leadLine = () => undefined,
  }: Omit<LiveLineOptions, 'terminal'>,
) => {
  // When this driver first saw each running attempt run, and what the command does while a call
  // takes time, which its words say in place of the attempts' on the line of the batch it is done
  // for, or on every line when it names none.
  const seenAt = new Map<string, number>();
  let doing: { words: string; batchId?: string } | undefined;
  let frame = 0;
  // The lines last fitted to the terminal, each with the column its mark goes in, and whether they show.
  let fitted: string[] | undefined;
  let onScreen = false;
  const clearLive = (): void => {
    if (!onScreen) return;
    terminal?.clear();
    onScreen = false;
  };
  /**
   * When this driver first saw the attempt run: `at` when it sees it now for the first time. Kept by
   * the attempt's ref, not its label, which two batches of a serve can share.
   */
  const firstSeen = ({ ref }: Running, at: number): number => {
    const key = attemptKey.encode(ref);
    const first = seenAt.get(key);
    if (first !== undefined) return first;
    seenAt.set(key, at);
    return at;
  };
  const noticed = (attempts: readonly Running[], at: number): void => {
    for (const attempt of attempts) firstSeen(attempt, at);
  };
  /** The lines last fitted, with the mark's frame now in the first column of each. */
  const show = (): void => {
    if (terminal === undefined || fitted === undefined) return;
    const mark = terminal.marks[frame % terminal.marks.length] ?? MARK_ROOM;
    terminal.redraw(fitted.map((line) => line.replace(/^./, () => mark)));
    onScreen = true;
  };
  /**
   * The live line reads the store and writes to a terminal, and is for display: one that cannot be
   * drawn changes no call, no exit code and no effect. What read the store for the
   * command's own work fails there and says so.
   */
  const drawn = (): void => {
    if (terminal === undefined) return;
    const at = clock().getTime();
    const held = batches();
    // An attempt that no longer runs is forgotten, so a serve that runs for days keeps no more
    // than the attempts that run now.
    const running = new Set(
      held.flatMap((batch) => batch.running.map(({ ref }) => attemptKey.encode(ref))),
    );
    for (const key of seenAt.keys()) if (!running.has(key)) seenAt.delete(key);
    const shown = held.map(({ id, lead, waitsFor, running, progressOf }) => {
      noticed(running, at);
      // What the order waits for, else what it does for the batch now, else the attempts that run
      // now, else that nothing runs between two steps.
      const said =
        waitsFor !== undefined
          ? `waits for #${waitsFor}`
          : doing !== undefined && (doing.batchId === undefined || doing.batchId === id)
            ? doing.words
            : undefined;
      const attempts =
        said !== undefined
          ? [[said]]
          : running.length === 0
            ? [['between steps']]
            : running.map((attempt) =>
                attemptParts(attempt.label, at - firstSeen(attempt, at), progressOf(attempt.ref)),
              );
      return { lead: lead(at), attempts };
    });
    // With no batch to drive, it says what it does, else that it waits for one.
    const leading = leadLine();
    const columns = room(terminal);
    fitted =
      shown.length === 0
        ? [
            fit(
              `${MARK_ROOM} ${leading === undefined ? '' : `${leading} ; `}${doing?.words ?? 'waiting for work'}`,
              columns,
            ),
          ]
        : layout(shown, leading, columns);
    show();
  };
  const draw = (): void => {
    try {
      drawn();
    } catch {}
  };
  /** Calls `step` every `ms` on the shell's wait until `until` aborts, a turn of the loop before each. */
  const beat = async (ms: number, until: AbortSignal, step: () => void): Promise<void> => {
    while (!until.aborted) {
      await turn();
      if (until.aborted) break;
      await wait(ms, until);
      if (!until.aborted) step();
    }
  };
  // The mark turns on a timer of its own, writing the fitted line again: no state is read and no
  // tick is moved for it.
  const marksEnd = new AbortController();
  const turning = AbortSignal.any([signal, marksEnd.signal]);
  let stopResize: (() => void) | undefined;
  let marks: Promise<void> | undefined;
  return {
    firstSeen,
    noticed,
    /**
     * Says what the command does while a call takes time, and draws it: on the line of the batch
     * `batchId` when it is given, else on every line.
     */
    doing: (words: string, batchId?: string): void => {
      doing = batchId === undefined ? { words } : { words, batchId };
      draw();
    },
    /** Starts the mark's timer and the redraw on a resize. */
    start: (): void => {
      if (terminal === undefined) return;
      stopResize = terminal.onResize(draw);
      marks = beat(MARK_MS, turning, () => {
        frame++;
        try {
          show();
        } catch {}
      });
    },
    /** Stops them and takes the line off the screen, so the last lines on screen are lasting ones. */
    stop: async (): Promise<void> => {
      stopResize?.();
      stopResize = undefined;
      marksEnd.abort();
      await marks;
      clearLive();
    },
    /** Prints a lasting line over the live line: clears it, prints, and draws it again. */
    over: (print: () => void): void => {
      const wasOnScreen = onScreen;
      clearLive();
      print();
      if (wasOnScreen) draw();
    },
    /**
     * Awaits `call` with the live line moving beside it: `words` say what it does (the driver's own
     * `doing` may say more), redrawn each second on the shell's wait, which a call that takes no
     * time never reaches. Plain, it only awaits.
     */
    lively: async <T>(words: string | undefined, call: () => Promise<T>): Promise<T> => {
      if (terminal === undefined) return call();
      doing = words === undefined ? undefined : { words };
      const stop = new AbortController();
      const redraws = AbortSignal.any([signal, stop.signal]);
      if (words !== undefined || !onScreen) draw();
      const moving = beat(REDRAW_MS, redraws, draw);
      try {
        return await call();
      } finally {
        stop.abort();
        await moving;
        doing = undefined;
      }
    },
    /**
     * Until the next tick, `intervalMs` away: plain, one wait; on a terminal, a redraw each second
     * counted rather than read off the clock, so a clock set back cannot hold the tick off.
     */
    pause: async (intervalMs: number): Promise<void> => {
      if (terminal === undefined) return wait(intervalMs, signal);
      const redraws = Math.max(1, Math.ceil(intervalMs / REDRAW_MS));
      for (let each = 0; each < redraws && !signal.aborted; each++) {
        draw();
        await wait(Math.min(REDRAW_MS, intervalMs), signal);
      }
    },
  };
};
