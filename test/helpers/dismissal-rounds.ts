// The events of a batch whose mutant step left survivors and a Gauger's round dismissed them, for
// tests that fold it (#1965).

import type { Event, MutantRecord, ScheduleRoute } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { deadlineAt } from './rewind-events.ts';

/** A survivor of `src/add.mjs` at `line`, whose edit is told apart by its `replacement`. */
export const survivorAt = (line: number, replacement = `replacement at ${line}`): MutantRecord => ({
  file: 'src/add.mjs',
  line,
  description: `edit at ${line}`,
  original: 'export const add = (a, b) => a + b;',
  replacement,
  verdict: { kind: 'survived' },
  durationMs: 0,
});

/** A `dismissed` disposition at `src/add.mjs:line`, with a reason that names the line. */
export const dismissalAt = (line: number) => ({
  disposition: 'dismissed',
  file: 'src/add.mjs',
  line,
  why: `line ${line} gives the same sum`,
});

/** The out doc of a round that answered with `dispositions` and committed nothing. */
export const answering = (...dispositions: ReturnType<typeof dismissalAt>[]) => ({
  status: 'done',
  summary: 'Answered',
  dispositions,
});

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];

/** An attempt of `stepId` that ends as `outcome`, scheduled under `route` when it has one. */
const attempt = (
  stepId: string,
  n: number,
  outcome: Outcome,
  { route, mutants }: { route?: ScheduleRoute; mutants?: MutantRecord[] } = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: n };
  const worktree = {
    repo: 'acme/api',
    path: `/work/acme.api/attempts/12-1/${stepId}/${n}`,
    branch: `foedrum/12-1/${stepId}/${n}`,
    commit: 'a'.repeat(40),
  };
  return [
    eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt,
      ...(route === undefined ? {} : { route }),
    }),
    eventBuilders['step.started']({ ...ref, worktree }),
    eventBuilders['step.finished']({
      ...ref,
      outcome,
      ...(mutants === undefined ? {} : { mutants }),
    }),
  ];
};

const done = (output: unknown): Outcome => ({
  kind: 'succeeded',
  output: output as Extract<Outcome, { kind: 'succeeded' }>['output'],
});

/**
 * The mutant step `mutants` blocked on `survivors`, the Gauger's round it sent back with out doc
 * `first`, and, when `second` is given, red's refusal of that round and the round its failure sent
 * back with out doc `second`.
 */
export const dismissalRounds = (
  survivors: MutantRecord[],
  first: unknown,
  second?: unknown,
): Event[] => [
  ...attempt(
    'mutants',
    1,
    {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the tests let a mutant survive',
    },
    { mutants: survivors },
  ),
  ...attempt('gauge', 1, done(first), { route: { from: 'mutants', why: 'findings' } }),
  ...(second === undefined
    ? []
    : [
        ...attempt('red', 1, {
          kind: 'failed',
          retryable: false,
          reason: 'the red proof of step gauge failed: no test fails',
        }),
        ...attempt('gauge', 2, done(second), { route: { from: 'red', why: 'failed' } }),
      ]),
];
