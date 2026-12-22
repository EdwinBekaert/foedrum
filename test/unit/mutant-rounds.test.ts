// The Brett attempt a later round is read from: the latest earlier attempt of the step,
// when it succeeded, or ended blocked by survivors, and a Taster's round lies between
// it and the attempt. Played on folded events.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { judgedMutant, mutantRoundBefore } from '../../src/engine/mutant-rounds.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { attemptAt, ran as attemptRan, DEADLINE_AT } from '../helpers/brett-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { notCovered } from '../helpers/not-covered.ts';

const first = 'c'.repeat(40);
const second = 'd'.repeat(40);

const ref = (attempt: number) => attemptAt('brett', attempt);

const succeeded: StepOutcome = { kind: 'succeeded', output: null };
const asksChanges: StepOutcome = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the Taster asks for changes: the clamp is off by one',
};

const killed: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  verdict: { kind: 'killed', by: 'adds two numbers' },
  durationMs: 0,
};

/** An attempt that ran (test/helpers/brett-round-events.ts); a Brett attempt judged `killed`. */
const ran = (
  stepId: string,
  attempt: number,
  outcome: StepOutcome,
  options: Parameters<typeof attemptRan>[3] = {},
): Event[] => attemptRan(stepId, attempt, outcome, { mutants: [killed], ...options });

const start: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: DEADLINE_AT }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l', source: 'label' }),
  ...ran('implement', 1, succeeded, { commit: 'a'.repeat(40) }),
];

/** What the batch did after Brett's first attempt, a Taster's round and the fix it asked for. */
const taster = (outcome: StepOutcome = asksChanges): Event[] => [
  ...ran('tasting', 1, outcome, { commit: first }),
  ...ran('implement', 2, succeeded, { route: 'findings', from: 'tasting', commit: first }),
];

const roundOf = (events: Event[], attempt: number) =>
  mutantRoundBefore(fold([...start, ...events]), ref(attempt));

describe('mutantRoundBefore (ADR 0441)', () => {
  it('names the attempt before, the commit it tested and its verdicts, after a Taster asked for changes', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.deepStrictEqual(round, {
      attempt: 1,
      repo: 'acme/api',
      commit: first,
      mutants: [killed],
    });
  });

  it('names the latest attempt before, after a second Taster round', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second }),
        ...ran('tasting', 2, asksChanges, { commit: second }),
        ...ran('implement', 3, succeeded, { route: 'findings', from: 'tasting', commit: second }),
        ...ran('brett', 3, succeeded, { commit: 'e'.repeat(40), open: true }),
      ],
      3,
    );
    assert.equal(round?.attempt, 2);
    assert.equal(round?.commit, second);
  });

  const blockedBySurvivor: StepOutcome = {
    kind: 'failed',
    retryable: false,
    reason: 'blocked (findings): the tests let a mutant survive',
  };
  const survivor: MutantRecord = { ...killed, verdict: { kind: 'survived' } };
  /** Brett's first attempt, at the cap: blocked by the survivor its send-back left. */
  const capped = (): Event[] =>
    ran('brett', 1, blockedBySurvivor, { commit: first, mutants: [survivor] });

  it("tests only the lines of the Taster's round after a run that ended at the cap", () => {
    const round = roundOf(
      [...capped(), ...taster(), ...ran('brett', 2, succeeded, { commit: second, open: true })],
      2,
    );
    assert.deepStrictEqual(round, {
      attempt: 1,
      repo: 'acme/api',
      commit: first,
      mutants: [survivor],
    });
  });

  it('tests the whole change after the round the mutants step sent back', () => {
    // A Taster's round lies between the two as well: the step's own round still wins.
    const round = roundOf(
      [
        ...capped(),
        ...ran('gauge', 1, succeeded, { route: 'findings', from: 'brett', commit: first }),
        ...ran('implement', 2, succeeded, { commit: first }),
        ...ran('tasting', 1, asksChanges, { commit: first }),
        ...ran('implement', 3, succeeded, { route: 'findings', from: 'tasting', commit: first }),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none for a first attempt', () => {
    assert.equal(roundOf(ran('brett', 1, succeeded, { commit: first, open: true }), 1), undefined);
  });

  it('has none for a batch the state does not hold', () => {
    assert.equal(mutantRoundBefore(fold([]), ref(2)), undefined);
  });

  it('has none for an attempt that is on no path', () => {
    assert.equal(
      roundOf([...ran('brett', 1, succeeded, { commit: first }), ...taster()], 2),
      undefined,
    );
  });

  it("has none after the Gauger's round, which a survivor of the step sent the batch to", () => {
    // The attempt before reads as a review, so only the route from the step itself rejects it.
    const reviews: StepOutcome = { kind: 'succeeded', output: { verdict: 'changes' } };
    const round = roundOf(
      [
        ...ran('brett', 1, reviews, { commit: first }),
        ...ran('gauge', 1, succeeded, { route: 'findings', from: 'brett', commit: first }),
        ...ran('implement', 2, succeeded, { commit: first }),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the attempt before was blocked and left no survivor: regression test', () => {
    // The reason reads as the capped run's does: only the verdicts say that no mutant survived.
    const round = roundOf(
      [
        ...ran('brett', 1, blockedBySurvivor, { commit: first, mutants: [killed] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the attempt before failed for another reason, though it recorded a survivor', () => {
    const otherWall: StepOutcome = {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (environment): the suite did not run',
    };
    const round = roundOf(
      [
        ...ran('brett', 1, otherWall, { commit: first, mutants: [survivor] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the attempt before is still running', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first, open: true }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the attempt before judged none of its mutants: no line of it was tested', () => {
    const notJudged: MutantRecord = {
      ...killed,
      verdict: { kind: 'notJudged', why: 'the baseline did not run' },
    };
    const invalid: MutantRecord = {
      ...killed,
      line: 2,
      verdict: { kind: 'invalid', reason: 'line 2 is not a line the change added' },
    };
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first, mutants: [notJudged, invalid] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('names the attempt before when it recorded no mutant, as it proposed none to test', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first, mutants: [] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.deepStrictEqual(round, { attempt: 1, repo: 'acme/api', commit: first, mutants: [] });
  });

  it('does not keep a mutant no test covers, which was not judged: an attempt of only those has none (ADR 0489)', () => {
    assert.equal(judgedMutant(notCovered), false);
    const uncovered: MutantRecord = { ...killed, line: 2, verdict: notCovered };
    const only = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first, mutants: [uncovered] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(only, undefined);
    const beside = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first, mutants: [uncovered, killed] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(beside?.attempt, 1);
  });

  it('names the attempt before when one of its mutants was judged beside the rest', () => {
    const survived: MutantRecord = { ...killed, line: 3, verdict: { kind: 'survived' } };
    const notJudged: MutantRecord = {
      ...killed,
      verdict: { kind: 'notJudged', why: 'the baseline did not run' },
    };
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first, mutants: [notJudged, survived] }),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round?.attempt, 1);
  });

  it('has none when the attempt before recorded no worktree', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded),
        ...taster(),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when what came between was a failure, not findings', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first }),
        ...ran('tasting', 1, asksChanges, { commit: first }),
        ...ran('implement', 2, succeeded, { route: 'failed', from: 'tasting', commit: first }),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the step the findings came back from had not reviewed', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first }),
        ...taster({ kind: 'failed', retryable: false, reason: 'the test run failed' }),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the step the findings came back from is on no earlier path', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first }),
        ...ran('implement', 2, succeeded, { route: 'findings', from: 'tasting', commit: first }),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });

  it('has none when the step the findings came back from had not finished', () => {
    const round = roundOf(
      [
        ...ran('brett', 1, succeeded, { commit: first }),
        ...ran('tasting', 1, asksChanges, { commit: first, open: true }),
        ...ran('implement', 2, succeeded, { route: 'findings', from: 'tasting', commit: first }),
        ...ran('brett', 2, succeeded, { commit: second, open: true }),
      ],
      2,
    );
    assert.equal(round, undefined);
  });
});
