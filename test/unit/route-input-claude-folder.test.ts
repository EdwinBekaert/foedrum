// What the code round reads of a Taster's findings under `.claude/` (ADR 1266): a round that mixes
// them with others still goes back, and its route input lists them as left for a person, so the
// Cellarman does not try the edit Claude Code refuses; the findings it must answer leave them out,
// whether the Taster stands alone or in a parallel group.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findingsRouteOf, routeOf } from '../../src/brewers/attempt-plan.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import {
  foundFindingsAttempt,
  roundRef,
  scheduledAttempt,
  startedAttempt,
} from '../helpers/commit-round-events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

const TIP = 'c'.repeat(40);
const onClaude: OpenFinding = {
  file: '.claude/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
};
const onCode: OpenFinding = {
  file: 'src/poll.ts',
  line: 3,
  severity: 'major',
  why: 'the poll has no deadline',
  introduced: true,
  confidence: 0.9,
};
const HEAD = 'Step taste ended: blocked (findings): a poll has no deadline';
const LEFT =
  'Of its findings, these are under .claude/, which no brewer may change, so leave them as they are for a person:';
const ROUTE = { from: 'taste', why: 'findings' } as const;

const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/** The batch whose lone Taster ended with `findings` and sent the code round back. */
const lone = (findings: readonly OpenFinding[]) =>
  batchOf([
    ...findingsStopEvents().slice(0, 2),
    scheduledAttempt('taste', 1),
    startedAttempt('taste', 1, TIP),
    foundFindingsAttempt('taste', 1, findings),
    scheduledAttempt('implement', 2, ROUTE),
  ]);

describe('the route input of a round that mixes a finding under .claude/ with others (ADR 1266)', () => {
  it('lists the .claude/ finding as left for a person, and the others not', () => {
    const route = routeOf(lone([onClaude, onCode]), roundRef('implement', 2), () => undefined);
    assert.equal(
      route?.text,
      [
        HEAD,
        [LEFT, '- minor in .claude/rules/demo.md:11: the page still names four Tasters'].join('\n'),
      ].join('\n\n'),
    );
  });

  it('names none when no finding is under .claude/: regression test', () => {
    const route = routeOf(lone([onCode]), roundRef('implement', 2), () => undefined);
    assert.equal(route?.text, HEAD);
  });

  it('leaves the .claude/ finding out of the findings the round must answer', () => {
    assert.deepStrictEqual(
      findingsRouteOf(lone([onClaude, onCode]), roundRef('implement', 2), () => undefined),
      { from: 'taste', findings: [{ file: 'src/poll.ts', line: 3 }] },
    );
  });
});

describe("the findings of a parallel group's other child under .claude/ (ADR 1266)", () => {
  const groupOf = (stepId: string) =>
    stepId === 'correctness' || stepId === 'security'
      ? { group: 'tasting', lenses: [`diff/${stepId}`] }
      : undefined;
  /** Correctness found `onCode` and security `onClaude`, and the code round came back. */
  const grouped = batchOf([
    ...findingsStopEvents().slice(0, 2),
    scheduledAttempt('correctness', 1),
    scheduledAttempt('security', 1),
    startedAttempt('correctness', 1, TIP),
    startedAttempt('security', 1, TIP),
    foundFindingsAttempt('correctness', 1, [onCode]),
    foundFindingsAttempt('security', 1, [onClaude]),
    scheduledAttempt('implement', 2, { from: 'correctness', why: 'findings' }),
  ]);

  it('lists it as left for a person in the route input', () => {
    const route = routeOf(
      grouped,
      roundRef('implement', 2),
      () => undefined,
      () => undefined,
      groupOf,
    );
    assert.equal(
      route?.text,
      [
        'Step correctness ended: blocked (findings): a poll has no deadline',
        [LEFT, '- minor in .claude/rules/demo.md:11: the page still names four Tasters'].join('\n'),
      ].join('\n\n'),
    );
  });

  it('leaves it out of the findings the round must answer, and keeps the child’s others', () => {
    assert.deepStrictEqual(findingsRouteOf(grouped, roundRef('implement', 2), groupOf), {
      from: 'correctness',
      findings: [{ file: 'src/poll.ts', line: 3 }],
    });
  });
});
