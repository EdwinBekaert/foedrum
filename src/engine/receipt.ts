// An attempt's receipt as a person reads it: one line per attempt where a batch is shown, a line
// beside it for each part of the engine's own work in the attempt, and a batch's total. Never a
// cost: claude reports list prices, not what a user pays
// (docs/design/recipes/how-a-brewer-runs.md).

import type { Receipt, Usage } from '../schemas/events.ts';
import type { Attempt, Batch } from './fold.ts';

/** A finished attempt's receipt, with the tokens its step.finished recorded. */
export interface AttemptReceipt {
  stepId: string;
  attempt: number;
  receipt: Receipt;
  usage?: Usage;
}

export const counted = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** `2m 38s`, `45s`, `1h 2m`. */
const duration = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

/** `812 tokens`, `4.13k tokens`, `1.34M tokens`: three significant digits past a thousand. */
export const tokens = (n: number): string => {
  if (n < 1000) return counted(n, 'token');
  // Rounded first: 999,600 is 1M, not 1000k.
  const thousands = Number((n / 1000).toPrecision(3));
  if (thousands < 1000) return `${thousands}k tokens`;
  return `${Number((n / 1_000_000).toPrecision(3))}M tokens`;
};

const tokensOf = (usage: Usage): number =>
  usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

const deniedCount = (receipt: Receipt): number =>
  receipt.denied.reduce((sum, family) => sum + family.count, 0);

/**
 * The parts of one receipt's line: duration, turns, tokens and denials, each left out when
 * there is nothing to show. `told` shows a text the stream gave: a tool's name, a refused prefix.
 */
export function receiptParts(
  receipt: Receipt,
  usage: Usage | undefined,
  told: (text: string) => string = (text) => text,
): string[] {
  const denied = deniedCount(receipt);
  const families = receipt.denied.map(({ tool, refused }) =>
    refused.length === 0 ? told(tool) : `${told(tool)}: ${refused.map(told).join(', ')}`,
  );
  return [
    ...(receipt.durationMs === undefined ? [] : [duration(receipt.durationMs)]),
    counted(receipt.turns, 'turn'),
    ...(usage === undefined ? [] : [tokens(tokensOf(usage))]),
    ...(denied === 0 ? [] : [`${denied} denied (${families.join('; ')})`]),
    ...(receipt.complete ? [] : ['incomplete']),
  ];
}

/** A line of the engine's own work in an attempt, with the time it took. */
export type EngineLine =
  | { kind: 'setup' | 'checks'; stepId: string; attempt: number; durationMs: number }
  | { kind: 'mutants'; stepId: string; attempt: number; count: number; durationMs: number };

/** One line of a batch's receipts: a model session's, or a part of the engine's own work. */
export type ReceiptLine = ({ kind: 'session' } & AttemptReceipt) | EngineLine;

type Finished = Extract<Attempt, { phase: 'finished' }>;

/**
 * The test runs the engine made in a Brett attempt: each unmutated run, and each mutant's run that
 * took time. A mutant that never ran, and a verdict a later round kept, took none.
 */
export const testRunsOf = ({
  mutants = [],
  baselines = [],
}: Pick<Finished, 'mutants' | 'baselines'>): { durationMs: number }[] => [
  ...baselines,
  ...mutants.filter(({ durationMs }) => durationMs > 0),
];

/** The time the `runs` took together, in milliseconds. */
export const timeOf = (runs: readonly { durationMs: number }[]): number =>
  runs.reduce((total, { durationMs }) => total + durationMs, 0);

/**
 * The engine's own work in `ended`: its repository's setup, its other readings (a check step's
 * checks), and Brett's test runs; a check that skipped never ran, and takes no time.
 */
const engineLines = (
  stepId: string,
  ended: Finished,
): { before: EngineLine[]; after: EngineLine[] } => {
  const ran = (ended.readings ?? []).flatMap((reading) =>
    reading.result === 'skipped' ? [] : [reading],
  );
  const setup = ran.filter((reading) => reading.setup === true);
  const checks = ran.filter((reading) => reading.setup !== true);
  const mutants = ended.mutants ?? [];
  const at = { stepId, attempt: ended.attempt };
  return {
    before: setup.length === 0 ? [] : [{ kind: 'setup', ...at, durationMs: timeOf(setup) }],
    after: [
      ...(checks.length === 0
        ? []
        : [{ kind: 'checks', ...at, durationMs: timeOf(checks) } as const]),
      ...(mutants.length === 0
        ? []
        : [
            {
              kind: 'mutants',
              ...at,
              count: mutants.length,
              durationMs: timeOf(testRunsOf(ended)),
            } as const,
          ]),
    ],
  };
};

/**
 * The lines of `batch`'s receipts in the order its attempts ran: each
 * attempt's setup, then its model session, then its checks and Brett's mutant runs.
 */
export function receiptLinesOf(batch: Batch): ReceiptLine[] {
  return (batch.path ?? []).flatMap(({ stepId, attempt }): ReceiptLine[] => {
    const found = batch.steps.get(stepId)?.attempts.get(attempt);
    if (found?.phase !== 'finished') return [];
    const { before, after } = engineLines(stepId, found);
    const { receipt, usage } = found;
    const session: ReceiptLine[] =
      receipt === undefined
        ? []
        : [
            {
              kind: 'session',
              stepId,
              attempt,
              receipt,
              ...(usage === undefined ? {} : { usage }),
            },
          ];
    return [...before, ...session, ...after];
  });
}

/** The model sessions' receipts of `batch`'s attempts, in the order they ran. */
export const receiptsOf = (batch: Batch): AttemptReceipt[] =>
  receiptLinesOf(batch).flatMap(({ kind, ...line }) =>
    kind === 'session' && 'receipt' in line ? [line] : [],
  );

/** The parts of a line of the engine's own work, after its name. */
export const engineParts = (line: EngineLine): string[] =>
  line.kind === 'mutants'
    ? [counted(line.count, 'mutant'), duration(line.durationMs)]
    : [duration(line.durationMs)];

/** `78k`, `1.26M`, `4`: an amount of tokens without the word. */
const amount = (n: number): string => tokens(n).replace(/ tokens?$/, '');

/**
 * Whether an attempt of `batch` runs now: only while it brews, since a cancel abandons no attempt
 * and an ended batch's wall time stops at its last time.
 */
const running = (batch: Batch): boolean =>
  batch.lane.kind === 'brewing' &&
  [...batch.steps.values()].some((step) =>
    [...step.attempts.values()].some(
      (attempt) => attempt.phase === 'started' && attempt.abandoned !== true,
    ),
  );

/**
 * The latest time an attempt of `batch` started or ended at, or the batch last went Stuck or was
 * cancelled, which ends an attempt that never finishes, as its events said.
 */
const lastTime = (batch: Batch): number | undefined => {
  const times = [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt) => {
      if (attempt.phase === 'started') return [Date.parse(attempt.startedAt)];
      if (attempt.phase === 'finished') return [Date.parse(attempt.finishedAt)];
      return [];
    }),
  );
  if (batch.stoppedAt !== undefined) times.push(Date.parse(batch.stoppedAt));
  return times.length === 0 ? undefined : Math.max(...times);
};

/**
 * How long `batch` has taken: from its order to `now` while an attempt runs, else to the last time
 * an attempt started or ended at, or its last Stuck, reminder or cancel when that is later, so a text
 * without `now` changes only when an event comes; none for a batch whose order has no time.
 */
const wallMs = (batch: Batch, now: Date | undefined): number | undefined => {
  if (batch.orderedAt === undefined) return undefined;
  const end = now !== undefined && running(batch) ? now.getTime() : lastTime(batch);
  return end === undefined ? undefined : Math.max(0, end - Date.parse(batch.orderedAt));
};

/** The model sessions among `lines`. */
const sessionsIn = (lines: readonly ReceiptLine[]) =>
  lines.flatMap((line) => (line.kind === 'session' ? [line] : []));

/** The usages `sessions` recorded. */
const usagesIn = (sessions: readonly AttemptReceipt[]): Usage[] =>
  sessions.flatMap(({ usage }) => (usage === undefined ? [] : [usage]));

/** The tokens `usages` add up to. */
const tokensIn = (usages: readonly Usage[]): number =>
  usages.reduce((total, usage) => total + tokensOf(usage), 0);

/** How many attempts `lines` belong to, each counted once. */
const attemptsIn = (lines: readonly ReceiptLine[]): number =>
  new Set(lines.map(({ stepId, attempt }) => `${stepId} #${attempt}`)).size;

/** What the pull request's one-line "How this was brewed" counts of a batch. */
export interface Brewed {
  /** The attempts with a receipt line, as `totalParts` counts them. */
  attempts: number;
  /** The time of the brewers' model sessions; none when no session recorded a duration. */
  brewersMs?: number;
  /** The tokens of every session that recorded its usage; none when none did. */
  tokens?: number;
}

/** What `batch` took, for the pull request's one line; none when no attempt has a receipt line. */
export function brewedOf(batch: Batch): Brewed | undefined {
  const lines = receiptLinesOf(batch);
  if (lines.length === 0) return undefined;
  const sessions = sessionsIn(lines);
  const usages = usagesIn(sessions);
  const timed = sessions.flatMap(({ receipt }) =>
    receipt.durationMs === undefined ? [] : [receipt.durationMs],
  );
  return {
    attempts: attemptsIn(lines),
    ...(timed.length === 0 ? {} : { brewersMs: timed.reduce((total, ms) => total + ms, 0) }),
    ...(usages.length === 0 ? {} : { tokens: tokensIn(usages) }),
  };
}

/** `3 attempts, 4m 5s of brewers' time, 1.23k tokens`: what `brewed` counts, for the one line. */
export const brewedText = ({ attempts, brewersMs, tokens: used }: Brewed): string =>
  [
    counted(attempts, 'attempt'),
    ...(brewersMs === undefined ? [] : [`${duration(brewersMs)} of brewers' time`]),
    ...(used === undefined ? [] : [tokens(used)]),
  ].join(', ');

/**
 * The parts of `batch`'s total over its receipt lines: its attempts; its wall time split
 * into the brewers' sessions and the engine's own work, the rest being waiting (for a slot, CI or
 * a person); its turns; its tokens by kind; and its denials. None when no attempt has a line, and
 * a part with nothing to show is left out. `short` leaves the splits out, for a narrow column.
 */
export function totalParts(batch: Batch, now?: Date, short = false): string[] {
  const lines = receiptLinesOf(batch);
  if (lines.length === 0) return [];
  const sessions = sessionsIn(lines);
  const sum = (of: (each: AttemptReceipt) => number): number =>
    sessions.reduce((total, each) => total + of(each), 0);
  const attempts = attemptsIn(lines);
  const engineMs = lines.reduce(
    (total, line) => total + (line.kind === 'session' ? 0 : line.durationMs),
    0,
  );
  const split = `(brewers ${duration(sum(({ receipt }) => receipt.durationMs ?? 0))}, engine ${duration(engineMs)})`;
  const wall = wallMs(batch, now);
  const usages = usagesIn(sessions);
  const of = (kind: keyof Usage): number => usages.reduce((total, each) => total + each[kind], 0);
  const kinds = [
    `output ${amount(of('outputTokens'))}`,
    `cache read ${amount(of('cacheReadTokens'))}`,
    `cache write ${amount(of('cacheWriteTokens'))}`,
    `fresh input ${amount(of('inputTokens'))}`,
  ].join(', ');
  const used = tokensIn(usages);
  const denied = sum(({ receipt }) => deniedCount(receipt));
  return [
    counted(attempts, 'attempt'),
    ...(wall === undefined ? [] : [`${duration(wall)} wall${short ? '' : ` ${split}`}`]),
    ...(sessions.length === 0
      ? []
      : [
          counted(
            sum(({ receipt }) => receipt.turns),
            'turn',
          ),
        ]),
    ...(usages.length === 0 ? [] : [`${tokens(used)}${short ? '' : ` (${kinds})`}`]),
    ...(denied === 0 ? [] : [`${denied} denied`]),
  ];
}
