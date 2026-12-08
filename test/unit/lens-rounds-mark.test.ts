// Which findings of a round only a Taster's own mark leaves as there before the change, and which
// a disposition answered; the pull request lists the first as pre-existing and the
// second as open. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { answeredAt, leftByMark, lensRounds } from '../../src/engine/lens-rounds.ts';
import { pullRequestText, stepReports } from '../../src/engine/pull-request.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const deadlineAt = '2026-11-08T13:00:00.000Z';
const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label', source: 'label' }),
];

/** One attempt of `stepId`, from schedule to its `outcome`. */
const attempt = (
  stepId: string,
  number: number,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
  route?: { from: string; why: 'findings' },
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt,
      ...(route === undefined ? {} : { route }),
    }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      worktree: {
        repo: 'acme/api',
        path: `/work/${stepId}-${number}`,
        branch: `foedrum/12-1/${stepId}/${number}`,
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({ at: '2026-10-15T12:00:00.000Z', ...ref, outcome }),
  ];
};

const old = {
  file: 'src/old.ts',
  line: 9,
  severity: 'minor',
  why: 'The loop has no jitter',
  introduced: false,
  confidence: 0.5,
} as const;
const made = {
  file: 'src/new.ts',
  line: 3,
  severity: 'minor',
  why: 'The name is long',
  introduced: true,
  confidence: 0.9,
} as const;

const major = { ...made, severity: 'major', line: 4, why: 'The loop never ends' } as const;

type Finding = typeof old | typeof made | typeof major;

const tasted = (verdict: 'approve' | 'changes', findings: readonly Finding[]) => ({
  kind: 'succeeded' as const,
  output: { status: 'done', summary: 'Tasted', assumptions: [], verdict, findings: [...findings] },
});

const done = (dispositions: readonly Record<string, string | number>[]) => ({
  kind: 'succeeded' as const,
  output: { status: 'done', summary: 'Answered', assumptions: [], dispositions: [...dispositions] },
});

/**
 * Acceptance approved with `findings` and security asked for changes in one round, and the
 * Cellarman's route from security answered with `dispositions`.
 */
const group = (
  findings: readonly Finding[],
  dispositions: readonly Record<string, string | number>[],
  verdict: 'approve' | 'changes' = 'approve',
) =>
  fold([
    ...ordered,
    ...attempt('implement', 1, { kind: 'succeeded', output: null }),
    ...attempt('acceptance', 1, tasted(verdict, findings)),
    ...attempt('security', 1, {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the Taster asks for changes: Open port',
    }),
    ...attempt('implement', 2, done(dispositions), { from: 'security', why: 'findings' }),
  ]).batches.get('12-1');

const acceptanceRound = (batch: ReturnType<typeof group>) => {
  assert.ok(batch !== undefined);
  const [round] = lensRounds(batch, 'acceptance');
  assert.ok(round !== undefined);
  return round;
};

const answeredOld = [{ step: 'acceptance', file: 'src/old.ts', line: 9, disposition: 'fixed' }];

describe('leftByMark (#1434, ADR 1434)', () => {
  it('marks the finding an approval says was there before the change, and not one it introduced', () => {
    const round = acceptanceRound(group([made, old], []));
    assert.deepEqual(leftByMark(round), [false, true]);
  });

  it('leaves out a finding a disposition answered, which wins over the mark', () => {
    const batch = group([made, old], answeredOld);
    const round = acceptanceRound(batch);
    assert.deepEqual(answeredAt(round), [1]);
    assert.deepEqual(leftByMark(round), [false, false]);
  });

  it('leaves out a finding of a round that succeeded without approving', () => {
    // Advisory: a step that does not block succeeds with the verdict `changes`.
    const round = acceptanceRound(group([major, old], [], 'changes'));
    assert.deepEqual(leftByMark(round), [false, false]);
  });
});

describe('the pull request lists what an approval left (#1434, ADR 1434)', () => {
  const closes = { repo: 'acme/brewery', issue: 12 };
  const leftOf = (batch: NonNullable<ReturnType<typeof group>>) =>
    pullRequestText({ title: 'T', closes, reports: stepReports(batch) }).body;

  it('lists a finding no disposition answered as pre-existing, and records none as answered', () => {
    const batch = group([old], []);
    assert.ok(batch !== undefined);
    const report = stepReports(batch).find(({ stepId }) => stepId === 'acceptance');
    assert.equal(report?.answered, undefined);
    assert.match(leftOf(batch), /acceptance: pre-existing: minor in src\/old\.ts:9, there before/);
  });

  it('lists a finding a sibling route answered as open, never as pre-existing', () => {
    const batch = group([old], answeredOld);
    assert.ok(batch !== undefined);
    const report = stepReports(batch).find(({ stepId }) => stepId === 'acceptance');
    assert.deepEqual(report?.answered, [0]);
    const body = leftOf(batch);
    assert.match(body, /acceptance: open: minor in src\/old\.ts:9, there before/);
    assert.doesNotMatch(body, /acceptance: pre-existing/);
  });
});
