// A round the red step's failure sent back is the round red refused, so a dismissal written in it
// answers the survivors Brett's findings route sent the first round for: the next Brett attempt
// keeps it, as red proves it (#1965).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { dismissedSurvivorsBefore } from '../../src/engine/mutant-rounds.ts';
import type { Event, MutantRecord, ScheduleRoute } from '../../src/schemas/events.ts';
import { brettEvents, T0 } from '../helpers/brett-mutated.ts';
import { eventBuilders } from '../helpers/events.ts';
import { deadlineAt, survivedAdd } from '../helpers/survivor-claims.ts';

const at = (stepId: string, attempt: number): AttemptRef => ({ batchId: '12-1', stepId, attempt });

const second: MutantRecord = {
  ...survivedAdd,
  line: 7,
  replacement: 'export const add = (a, b) => a * b;',
};

const dismissing = (...lines: number[]) => ({
  status: 'done',
  summary: 'Answered',
  dispositions: lines.map((line) => ({
    disposition: 'dismissed',
    file: 'src/add.mjs',
    line,
    why: `line ${line} gives the same sum`,
  })),
});

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];

/** An attempt of `stepId` that ends as `outcome` says, scheduled by `route`. */
const attempt = (
  stepId: string,
  n: number,
  outcome: Outcome,
  { route, mutants }: { route?: ScheduleRoute; mutants?: MutantRecord[] } = {},
): Event[] => [
  eventBuilders['step.scheduled']({
    ...at(stepId, n),
    deadlineAt,
    ...(route === undefined ? {} : { route }),
  }),
  eventBuilders['step.started']({ ...at(stepId, n), at: T0 }),
  eventBuilders['step.finished']({
    ...at(stepId, n),
    at: T0,
    outcome,
    ...(mutants === undefined ? {} : { mutants }),
  }),
];

const done = (output: Extract<Outcome, { kind: 'succeeded' }>['output']): Outcome => ({
  kind: 'succeeded',
  output,
});
const blocked: Outcome = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the tests let a mutant survive',
};

/**
 * Brett's attempt blocked on two survivors; the Gauger's round `sender` sent back dismissed
 * `firstRound`, red refused that round, the Gauger's round red sent back dismissed `secondRound`,
 * and red passed it.
 */
const afterRedRefusal = (
  firstRound: number[],
  secondRound: number[],
  sender = 'brett',
): Event[] => [
  ...brettEvents.slice(0, 5),
  ...attempt('brett', 1, blocked, { mutants: [survivedAdd, second] }),
  ...attempt('gauge', 1, done(dismissing(...firstRound)), {
    route: { from: sender, why: 'findings' },
  }),
  ...attempt('red', 1, blocked),
  ...attempt('gauge', 2, done(dismissing(...secondRound)), {
    route: { from: 'red', why: 'failed' },
  }),
  ...attempt('red', 2, done(null)),
  eventBuilders['step.scheduled']({ ...at('brett', 2), deadlineAt }),
  eventBuilders['step.started']({ ...at('brett', 2), at: T0 }),
];

const kept = (events: Event[]) =>
  dismissedSurvivorsBefore(fold(events), at('brett', 2)).map(({ line }) => line);

describe('dismissedSurvivorsBefore, a round red’s failure sent back', () => {
  it('keeps a survivor only the round red sent back dismissed', () => {
    assert.deepStrictEqual(kept(afterRedRefusal([1], [1, 7])), [1, 7]);
  });

  it('keeps a survivor only the round red refused dismissed', () => {
    assert.deepStrictEqual(kept(afterRedRefusal([1, 7], [])), [1, 7]);
  });

  it('keeps nothing from a round red sent back when another step’s findings sent the first', () => {
    assert.deepStrictEqual(kept(afterRedRefusal([1], [1, 7], 'taste-tests')), []);
  });
});
