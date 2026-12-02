// The last disposition of a remark when two findings rounds follow its review round (#1323, ADR 0508):
// a Taster contested the dismissal twice, and the newest round's answer is the one the reply and the
// next Taster read. Pure: events folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { reviewAnswers } from '../../src/engine/review-remarks.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { answeredRound, doneWith, reviewRoute, reviewsRead } from '../helpers/answered-round.ts';
import { openedOnTap, secondHead } from '../helpers/open-pull-request.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';
const findings: ScheduleRoute = { from: 'taste', why: 'findings' };

/** Attempt `attempt` of `plan` along `route`, finished with `output`, before any push. */
const finishedPlan = (attempt: number, route: ScheduleRoute, output: unknown): Event[] => [
  { type: 'step.scheduled', batchId: 'b1', stepId: 'plan', attempt, deadlineAt, route },
  { type: 'step.started', at, batchId: 'b1', stepId: 'plan', attempt },
  {
    type: 'step.finished',
    at,
    batchId: 'b1',
    stepId: 'plan',
    attempt,
    outcome: { kind: 'succeeded', output: output as null },
  },
];

/** Review 81's round answers `first`, findings round 3 answers `middle`, findings round 4 `newest`. */
const lastDispositionOf = (
  first: unknown[],
  middle: unknown[],
  newest: unknown[],
): string | undefined => {
  const events: Event[] = [
    ...openedOnTap(),
    reviewsRead(),
    ...finishedPlan(2, reviewRoute([81]), doneWith(first)),
    ...finishedPlan(3, findings, doneWith(middle)),
    ...answeredRound(findings, doneWith(newest), secondHead, 4),
  ];
  const batch = fold(events).batches.get('b1');
  assert.ok(batch, 'the events fold to no batch b1');
  const answers = reviewAnswers(batch);
  assert.equal(answers.length, 1);
  return answers[0]?.remarks.find(({ remark }) => remark.file === 'src/old.ts')?.disposition
    ?.disposition;
};

const dismissed = (why: string) => ({ file: 'src/old.ts', disposition: 'dismissed', why });
const fixed = { file: 'src/old.ts', disposition: 'fixed' };

describe('the last disposition of a remark with two later findings rounds (#1323, ADR 0508)', () => {
  it('gives the fix of the newest round after an earlier round dismissed the remark again', () => {
    assert.equal(
      lastDispositionOf([dismissed('the demo')], [dismissed('still the demo')], [fixed]),
      'fixed',
    );
  });

  it('gives the dismissal of the newest round after an earlier round fixed the remark', () => {
    assert.equal(
      lastDispositionOf([dismissed('the demo')], [fixed], [dismissed('it is the demo')]),
      'dismissed',
    );
  });
});
