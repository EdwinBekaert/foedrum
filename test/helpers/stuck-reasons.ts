// A Stuck batch of every reason the engine records, for tests of what a person reads of a stop:
// the batch, the options its stop offers, and what its text must say of it. The options are those
// `stuckOptions` gives each reason (src/engine/decide.ts), written out here.

import type { Batch, State } from '../../src/engine/fold.ts';
import { emptyState } from '../../src/engine/fold.ts';
import type { StuckOption, StuckReason } from '../../src/schemas/events.ts';

const withoutAnswer: StuckOption[] = ['retry', 'skip', 'recipe', 'rewind', 'cancel'];
export const tip = 'c'.repeat(40);

/** A batch of Brewery issue 41 that is Stuck for `reason`, offering `options`. */
export const stuckBatch = (
  reason: StuckReason,
  options: readonly StuckOption[],
  more: Partial<Batch> = {},
): Batch => ({
  id: '41-1',
  issue: 41,
  steps: new Map(),
  rewinds: [],
  lane: { kind: 'stuck', reason, options: [...options], remindAt: '2026-11-29T20:04:00.000Z' },
  ...more,
});

/** The state of a log that holds `batches`. */
export const stateOf = (...batches: Batch[]): State => ({
  ...emptyState,
  batches: new Map(batches.map((batch) => [batch.id, batch])),
});

/** What a person reads of one reason's stop. */
export interface StuckCase {
  name: StuckReason['kind'];
  batch: Batch;
  /** What the sentence of what happened must name: the step, the facts and the why of the reason. */
  facts: string[];
  /** What the line that says Foedrum cannot tell must name to read, besides the verdict. */
  reads: string;
}

const reason = (value: StuckReason, options: readonly StuckOption[], more?: Partial<Batch>) =>
  stuckBatch(value, options, more);

/** One Stuck batch of every reason, each with the options its stop offers. */
export const stuckCases: StuckCase[] = [
  {
    name: 'needs_input',
    batch: reason(
      {
        kind: 'needs_input',
        stepId: 'plan',
        questions: [
          {
            q: 'Which database should the cache use?',
            options: ['sqlite', 'redis'],
            recommended: 'sqlite',
            whyBlocking: 'the schema depends on it',
          },
          {
            q: 'Keep the old endpoint?',
            options: ['yes', 'no'],
            recommended: 'yes',
            whyBlocking: 'clients may still call it',
          },
        ],
      },
      ['answer', ...withoutAnswer],
    ),
    facts: ['plan', '2 questions'],
    reads: 'questions',
  },
  {
    name: 'blocked',
    batch: reason(
      {
        kind: 'blocked',
        stepId: 'gauge',
        blockerKind: 'divergence',
        summary: 'the Gauger says the behaviour is already built',
      },
      withoutAnswer,
    ),
    facts: ['gauge', 'divergence', 'the Gauger says the behaviour is already built'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'attempts_exhausted',
    batch: reason(
      { kind: 'attempts_exhausted', stepId: 'green', attempts: 2, lastReason: 'tests fail' },
      withoutAnswer,
    ),
    facts: ['green', '2', 'tests fail'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'deadline_passed',
    batch: reason(
      { kind: 'deadline_passed', stepId: 'plan', deadlineAt: '2026-11-27T20:04:00.000Z' },
      withoutAnswer,
    ),
    facts: ['plan', '2026-11-27 20:04 UTC', 'deadline'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'waiting_for_session',
    batch: reason({ kind: 'waiting_for_session', stepId: 'refine' }, withoutAnswer),
    facts: ['refine', 'foedrum brew 41 --take'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'failing',
    batch: reason(
      {
        kind: 'failing',
        stepId: 'plan',
        pass: 'effects',
        summary: 'the plan could not be read',
        since: '2026-11-27T19:00:00.000Z',
      },
      withoutAnswer,
    ),
    facts: ['plan', 'effects', '2026-11-27 19:00 UTC', 'the plan could not be read'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'stalled',
    batch: reason(
      {
        kind: 'stalled',
        stepId: 'implement',
        lastProgressAt: '2026-11-27T19:55:00.000Z',
        turnsWithoutProgress: 0,
      },
      withoutAnswer,
    ),
    // A stall is a hung process, with no turn count.
    facts: ['implement', '2026-11-27 19:55 UTC'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'routing',
    batch: reason({ kind: 'routing', deadlineAt: '2026-11-27T20:04:00.000Z' }, [
      'retry',
      'recipe',
      'cancel',
    ]),
    facts: ['2026-11-27 20:04 UTC', 'recipe'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'pull_request_failed',
    batch: reason(
      {
        kind: 'pull_request_failed',
        stepId: 'open-pull-request',
        pullRequest: 'https://github.com/acme/api/pull/12',
        head: tip,
        rounds: 2,
        failed: [{ name: 'ci / test', conclusion: 'failure' }],
        more: 0,
      },
      withoutAnswer,
    ),
    // The failed check leads, so a cut one line keeps it.
    facts: ['ci / test', 'https://github.com/acme/api/pull/12', 'open-pull-request', '2 rounds'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'plan_review',
    batch: reason({ kind: 'plan_review', stepId: 'plan', attempt: 1 }, [
      'approve',
      'lauter',
      'retry',
      'recipe',
      'cancel',
    ]),
    facts: ['plan', 'review'],
    reads: 'plan',
  },
  {
    name: 'stopped',
    batch: reason(
      { kind: 'stopped', stepId: 'implement', by: 'ann', via: 'terminal', why: 'lunch' },
      withoutAnswer,
    ),
    // Who stopped it is named by each surface in its own way: `foedrum stuck` by the agent a
    // command was typed `--as` (none here), the status comment by the gh login and the surface, so
    // it is not a shared fact.
    facts: ['implement', 'lunch'],
    reads: 'foedrum replay 41',
  },
  {
    name: 'order_changed',
    batch: reason(
      {
        kind: 'order_changed',
        stepId: 'plan',
        changes: [{ what: 'body', by: 'stranger', at: '2026-11-27T20:16:00.000Z' }],
        more: 0,
        upTo: '2026-11-27T20:16:00.000Z',
      },
      ['answer', 'cancel'],
      { id: 'app-7', issue: 7, repo: 'acme/app' },
    ),
    facts: ['plan', 'acme/app#7', 'body', 'stranger', '2026-11-27 20:16 UTC'],
    reads: 'https://github.com/acme/app/issues/7',
  },
  {
    name: 'sanitize',
    batch: reason(
      {
        kind: 'sanitize',
        stepId: 'plan',
        found: [
          {
            part: { what: 'comment', comment: 501 },
            by: 'stranger',
            at: '2026-11-27T20:16:00.000Z',
            line: 3,
            kind: 'GitHub token',
          },
        ],
        more: 0,
      },
      ['answer', 'cancel'],
      { id: 'app-7', issue: 7, repo: 'acme/app' },
    ),
    facts: ['plan', 'acme/app#7', 'stranger', 'GitHub token', 'line 3'],
    reads: 'https://github.com/acme/app/issues/7',
  },
  {
    name: 'push_refused',
    batch: reason(
      {
        kind: 'push_refused',
        stepId: 'open-pull-request',
        commit: tip,
        findings: [{ commit: tip, place: 'notes/aws.txt', line: 3, kind: 'AWS access key id' }],
        more: 0,
      },
      ['answer', 'cancel'],
    ),
    facts: ['open-pull-request', 'cccccccc', 'refused'],
    reads: 'findings',
  },
  {
    name: 'guest_brief',
    batch: reason({ kind: 'guest_brief', stepId: 'taste' }, ['answer', 'cancel'], {
      id: 'web-12',
      issue: 12,
      repo: 'acme/web',
    }),
    // The step the tasting ended at, and the brief that waits for the person's say.
    facts: ['taste', 'brief'],
    reads: 'brief',
  },
];

/** The case of `name`. */
export const caseOf = (name: StuckReason['kind']): StuckCase => {
  const found = stuckCases.find((each) => each.name === name);
  if (found === undefined) throw new Error(`no case of ${name}`);
  return found;
};

/** What a stop's text says, by part, as the lines of one surface give it. */
export interface StuckParts {
  /** The sentence after `what happened:`. */
  happened: string | undefined;
  /** The text after `you decide:`. */
  decide: string | undefined;
  /** The lines of the options, each a command: `foedrum retry 41` and what it does. */
  options: string[];
  /** The line that says Foedrum cannot tell which option is right. */
  cannotTell: string | undefined;
  /** The line numbers of the four parts, to read their order: -1 for one that is missing. */
  at: { happened: number; decide: number; firstOption: number; cannotTell: number };
}

/** A line of the comment or the terminal without its bullet, bold marks and code marks. */
const bare = (line: string): string =>
  line
    .trim()
    .replace(/^[-*] /, '')
    .replace(/\*\*|`/g, '')
    .replace(/\\([\\`*_[\]#|~!])/g, '$1');

/** The parts of the text of one stop, from its lines: those of the batch's block in the terminal. */
export const partsOf = (lines: readonly string[]): StuckParts => {
  const read = lines.map(bare);
  const labelled = (label: string): number =>
    read.findIndex((line) => line.toLowerCase().startsWith(`${label}:`));
  const happened = labelled('what happened');
  const decide = labelled('you decide');
  const options = labelled('options');
  const cannot = read.findIndex((line) => line.startsWith('Foedrum cannot tell'));
  const firstOption = read.findIndex(
    (line, i) => options >= 0 && i > options && line.startsWith('foedrum '),
  );
  const commands = read.filter(
    (line, i) => options >= 0 && i > options && line.startsWith('foedrum '),
  );
  const after = (i: number, label: string): string | undefined =>
    i < 0 ? undefined : (read[i] ?? '').slice(label.length + 1).trim();
  return {
    happened: after(happened, 'what happened'),
    decide: after(decide, 'you decide'),
    options: commands,
    cannotTell: cannot < 0 ? undefined : read[cannot],
    at: { happened, decide, firstOption, cannotTell: cannot },
  };
};

/** The lines of the block of the batch `id` in `foedrum stuck`'s text: its head and what is indented under it. */
export const blockOf = (text: string, id: string): string[] => {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith(id));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !line.startsWith('  '));
  return [lines[start] ?? '', ...(end < 0 ? rest : rest.slice(0, end))];
};

/** The one line a Stuck batch gets on the row, the board and serve: its sentence, cut, and where the rest is. */
export const ONE_LINE_END = ' (foedrum stuck)';
/** How long the sentence of the one line is, about. */
export const ONE_LINE_AROUND = 120;
/** How far a cut sentence, with its ellipsis, may be from it: a cut at a word, or one character over. */
const ONE_LINE_ROOM = { below: 8, above: 2 };

/**
 * Whether `line` is `sentence` as the one line shows it: whole with `(foedrum stuck)` after it when
 * it fits, else its start cut at about 120 characters with an ellipsis before `(foedrum stuck)`.
 */
export const isOneLineOf = (line: string, sentence: string): string | undefined => {
  if (!line.endsWith(ONE_LINE_END)) return `${line} does not end with (foedrum stuck)`;
  const body = line.slice(0, -ONE_LINE_END.length);
  // "About 120": a sentence a few characters over may be cut or kept.
  if (sentence.length <= ONE_LINE_AROUND + ONE_LINE_ROOM.above && body === sentence)
    return undefined;
  if (sentence.length <= ONE_LINE_AROUND) return `${body} is not ${sentence}`;
  if (!body.endsWith('…')) return `${body} is cut without an ellipsis`;
  const kept = body.slice(0, -1).trimEnd();
  if (!sentence.startsWith(kept)) return `${kept} is not the start of ${sentence}`;
  if (
    body.length < ONE_LINE_AROUND - ONE_LINE_ROOM.below ||
    body.length > ONE_LINE_AROUND + ONE_LINE_ROOM.above
  ) {
    return `${body} is ${body.length} characters, not about ${ONE_LINE_AROUND}`;
  }
  return undefined;
};
