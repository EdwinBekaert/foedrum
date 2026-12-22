// What a Taster of a parallel group is shown of the findings a person ignored at the group's stop:
// the stop is recorded at the group's first child, and every child's rounds read it. Pure: the
// events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  earlierFindingsInput,
  earlierFindingsText,
  earlierRoundsOf,
} from '../../src/brewers/attempt-rounds.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, OpenFinding } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { longName, noDeadline } from '../helpers/findings-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const at = '2026-10-15T12:00:00.000Z';
const batchId = 'b1';

/** A finding about the change as a whole, which has no place. */
const asAWhole = {
  severity: 'minor',
  why: 'the change has no summary',
  introduced: true,
  confidence: 0.9,
} as const;

/** Security's round 1: it raised the helper's name, the same place for another defect, and one about the whole. */
const securityRound = [
  longName,
  { ...longName, why: 'the helper shadows a global' },
  { ...asAWhole, why: 'the change has no tests' },
  asAWhole,
];

const events = (): Event[] => {
  const blocked = (stepId: string, findings: readonly OpenFinding[]): Event[] => [
    eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ at, batchId, stepId, attempt: 1 }),
    eventBuilders['step.finished']({
      at,
      batchId,
      stepId,
      attempt: 1,
      outcome: { kind: 'failed', retryable: false, reason: 'blocked (findings): changes' },
      findings: { kept: [...findings], more: 0 },
    }),
  ];
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
    ...blocked('correctness', [noDeadline]),
    ...blocked('security', securityRound),
    // The stop of the group is at its first child, with the findings of both children open.
    eventBuilders['batch.stuck']({
      at,
      batchId,
      reason: {
        kind: 'blocked',
        stepId: 'correctness',
        blockerKind: 'findings',
        summary: 'changes',
        roundsOut: { rounds: 1, open: [noDeadline, longName, asAWhole], more: 0 },
      },
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
    }),
    eventBuilders['batch.resumed']({
      batchId,
      by: 'octocat',
      via: 'terminal',
      action: 'answer',
      findings: { fix: [1], ignore: [2, 3] },
    }),
    eventBuilders['step.scheduled']({ batchId, stepId: 'security', attempt: 2, deadlineAt: at }),
  ];
};

describe('what a Taster of a parallel group is shown of the ignored findings (ADR 0469)', () => {
  const security = (): string => {
    const batch = fold(events()).batches.get(batchId);
    assert.ok(batch !== undefined);
    return earlierFindingsInput(
      'security',
      earlierRoundsOf(batch, { batchId, stepId: 'security', attempt: 2 }),
    ).text;
  };

  it('shows a Taster that is not the first child the finding ignored at the stop as ignored', () => {
    assert.match(security(), /the helper has a long name\n {2}ignored by octocat/);
  });

  it('shows a finding about the whole change as ignored only when its why is the same', () => {
    const text = security();
    assert.match(text, /the change has no summary\n {2}ignored by octocat/);
    assert.match(text, /the change has no tests\n {2}open/);
  });

  it('shows another finding at the place of an ignored one as open', () => {
    assert.match(security(), /the helper shadows a global\n {2}open/);
  });

  it('shows an ignored finding that a round held, sending nothing back, as ignored', () => {
    const held = { batchId, stepId: 'design', attempt: 1 };
    const batch = fold([
      ...events(),
      eventBuilders['step.scheduled']({ ...held, deadlineAt: at }),
      eventBuilders['step.started']({ at, ...held }),
      eventBuilders['step.finished']({
        at,
        ...held,
        outcome: {
          kind: 'succeeded',
          output: {
            status: 'done',
            summary: 'Done',
            assumptions: [],
            verdict: 'approve',
            findings: [{ ...longName }],
          },
        },
        findings: { kept: [stored(longName)], more: 0, held: true },
      }),
    ]).batches.get(batchId);
    assert.ok(batch !== undefined);
    const { text } = earlierFindingsInput(
      'security',
      earlierRoundsOf(batch, { batchId, stepId: 'security', attempt: 2 }),
    );
    assert.match(
      text,
      /Round design#1:\n- [^\n]*the helper has a long name\n {2}ignored by octocat/,
    );
  });
});

describe("how a later Taster's earlier findings are introduced", () => {
  it("says they also hold other Tasters' rounds that sent nothing back", () => {
    assert.match(
      earlierFindingsText('change'),
      /\{earlierFindings\} holds the findings of the earlier rounds of this step, and of any other Taster's round that sent nothing back, in the order they ran/,
    );
  });
});

describe('what makes a finding of the round the one a person ignored (ADR 0469)', () => {
  /** What security's round shows of `finding`, the stop's findings being the ones of `events()`. */
  const shownOf = (finding: OpenFinding): string => {
    const all = events().map((event) =>
      event.type === 'step.finished' && event.stepId === 'security'
        ? { ...event, findings: { kept: [finding], more: 0 } }
        : event,
    );
    const batch = fold(all).batches.get(batchId);
    assert.ok(batch !== undefined);
    return earlierFindingsInput(
      'security',
      earlierRoundsOf(batch, { batchId, stepId: 'security', attempt: 2 }),
    ).text;
  };

  it('shows the finding itself as ignored, the control of the cases below', () => {
    assert.match(shownOf(longName), /the helper has a long name\n {2}ignored by octocat/);
  });

  it('shows the same place and why under another lens as open', () => {
    assert.match(
      shownOf({ ...longName, lens: 'security' }),
      /the helper has a long name\n {2}open/,
    );
  });

  it('shows the same place and why under another severity as open', () => {
    assert.match(
      shownOf({ ...longName, severity: 'major' }),
      /the helper has a long name\n {2}open/,
    );
  });

  it('shows the same file and why at another line as open', () => {
    assert.match(shownOf({ ...longName, line: 10 }), /the helper has a long name\n {2}open/);
  });

  it('shows a why with a line break, once cut as the stop cut it, as ignored', () => {
    assert.match(
      shownOf({ ...longName, why: 'the helper has\n a  long name ' }),
      /the helper has a long name\n {2}ignored by octocat/,
    );
  });

  it('shows a file with blanks around it, once cut as the stop cut it, as ignored', () => {
    assert.match(
      shownOf({ ...longName, file: ' src/b.ts\n' }),
      /the helper has a long name\n {2}ignored by octocat/,
    );
  });

  it('shows the same why in another file as open', () => {
    assert.match(
      shownOf({ ...longName, file: 'src/c.ts' }),
      /the helper has a long name\n {2}open/,
    );
  });
});
