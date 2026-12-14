// What a person's answer to the open findings of a findings stop leaves for the runs and the rounds
// after it: the same after a rewind and after a recipe choice, and the fix
// round's note and findings for the attempt a resume schedules in its place. Pure: the events the
// engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-notes.ts';
import { earlierFindingsInput, earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { findingsRouteOf } from '../../src/brewers/attempt-routes.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { ORDER_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answerFindings } from '../helpers/answer-findings.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { findingsStopEvents, longName, noDeadline } from '../helpers/findings-stop.ts';
import { stored } from '../helpers/stored-finding.ts';

const at = '2026-10-15T12:00:00.000Z';
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    stout: fakeRecipe({
      steps: ['implement', 'taste', 'tidy'],
      routes: { taste: { findings: 'implement' } },
      maxRounds: 1,
      pullRequests: [],
    }),
  }),
};
const by = { by: 'octocat', via: 'comment' } as const;
const note = 'Start with the poll';

/** `events` and what `command` adds to them; the decision must be accepted. */
const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold(events), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};
/** The findings stop answered with finding 1 to fix, with `text`, and finding 2 ignored: implement#3 is the fix round. */
const fixRound = (text = note): Event[] =>
  decided(findingsStopEvents({ at }), answerFindings([1], [2], { note: text }));
const batchOf = (events: readonly Event[]) => {
  const batch = fold(events).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};
const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });
const started = (stepId: string, attempt: number) =>
  eventBuilders['step.started']({ at, ...ref(stepId, attempt) });
const finished = (
  stepId: string,
  attempt: number,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
) => eventBuilders['step.finished']({ at, ...ref(stepId, attempt), outcome });

describe('a recipe choice after a mixed answer keeps what a rewind keeps (ADR 0491)', () => {
  const choice = recipeChosenBy.label({
    batchId: 'b1',
    recipe: 'stout',
    reason: 'a person chose',
  });

  it('shows the Taster the finding a person ignored as ignored in the run after it', () => {
    const batch = batchOf([...fixRound(), choice]);
    const { text } = earlierFindingsInput('taste', earlierRoundsOf(batch, ref('taste', 3)));
    // Both rounds of the stop held both findings.
    assert.equal(
      text.match(/the helper has a long name\n {2}ignored by octocat/g)?.length,
      2,
      text,
    );
  });

  it('keeps the fix list with its note and the round it sent back', () => {
    const batch = batchOf([...fixRound(), choice]);
    assert.deepStrictEqual(batch.fixing, {
      stepId: 'taste',
      findings: [stored(noDeadline)],
      note,
      scheduled: { stepId: 'implement', attempt: 3 },
    });
    assert.match(rewindNoteOf(batch, ref('implement', 3))?.text ?? '', /Start with the poll/);
  });
});

describe('a rewind after a mixed answer (ADR 0469, regression tests)', () => {
  const rewound = eventBuilders['batch.rewound']({
    batchId: 'b1',
    toStepId: 'implement',
    by: 'octocat',
    via: 'terminal',
    shas: { 'acme/api': 'a'.repeat(40) },
  });

  it('keeps the findings a person ignored', () => {
    assert.deepStrictEqual(batchOf([...fixRound(), rewound]).ignored, [
      { stepId: 'taste', by: 'octocat', finding: stored(longName) },
    ]);
  });

  it('keeps the fix list', () => {
    assert.deepStrictEqual(batchOf([...fixRound(), rewound]).fixing?.findings, [
      stored(noDeadline),
    ]);
  });
});

describe('a retry after the fix round failed (ADR 0469, regression test)', () => {
  it('reads the same fix, its findings and its note, in the retried round', () => {
    const failed = decided([...fixRound(), started('implement', 3)], {
      kind: 'finish',
      ...ref('implement', 3),
      ending: { kind: 'failed', retryable: true, reason: 'the build broke' },
    });
    const batch = batchOf(failed);
    assert.equal(batch.steps.get('implement')?.attempts.get(4)?.retry, true);
    assert.deepStrictEqual(batch.fixing?.scheduled, { stepId: 'implement', attempt: 3 });
    assert.deepStrictEqual(
      findingsRouteOf(batch, ref('implement', 4), () => undefined),
      {
        from: 'taste',
        findings: [{ file: 'src/a.ts', line: 3 }],
      },
    );
    assert.match(rewindNoteOf(batch, ref('implement', 4))?.text ?? '', /Start with the poll/);
  });
});

describe('the attempt a resume schedules in place of the fix round (ADR 0491, amending ADR 0481)', () => {
  /** The fix round's implement#3 parked for an issue change, and a person's continue after it. */
  const continued = (): Event[] => {
    const parked = decided(fixRound(), {
      kind: 'order_changed',
      ...ref('implement', 3),
      changes: [{ what: 'body', by: 'stranger', at: '2026-10-15T11:00:00Z' }],
      more: 0,
      upTo: '2026-10-15T11:00:00Z',
    });
    return decided(parked, {
      kind: 'answer',
      batchId: 'b1',
      answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
      ...by,
    });
  };

  it('is scheduled as implement#4 on the route of the fix round, as a regression test', () => {
    const resumed = continued().filter(
      (event) => event.type === 'step.scheduled' && event.attempt === 4,
    );
    assert.deepStrictEqual(
      resumed.map((event) => event.type === 'step.scheduled' && [event.stepId, event.route]),
      [['implement', { from: 'taste', why: 'findings' }]],
    );
  });

  it('reads the note of the fix', () => {
    const batch = batchOf(continued());
    assert.match(rewindNoteOf(batch, ref('implement', 4))?.text ?? '', /Start with the poll/);
  });

  it('answers only the findings marked fix', () => {
    const batch = batchOf(continued());
    assert.deepStrictEqual(
      findingsRouteOf(batch, ref('implement', 4), () => undefined),
      {
        from: 'taste',
        findings: [{ file: 'src/a.ts', line: 3 }],
      },
    );
  });
});

describe('the note of a fix answer (ADR 0469, ADR 0481, regression tests)', () => {
  it('is not read by a findings round that a later review sends back', () => {
    const batch = batchOf([
      ...fixRound(),
      started('implement', 3),
      finished('implement', 3, { kind: 'succeeded', output: null }),
      eventBuilders['step.scheduled']({ ...ref('taste', 3), deadlineAt: at }),
      started('taste', 3),
      finished('taste', 3, {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (findings): the Taster asks for changes',
      }),
      eventBuilders['step.scheduled']({
        ...ref('implement', 4),
        deadlineAt: at,
        route: { from: 'taste', why: 'findings' },
      }),
    ]);
    assert.equal(rewindNoteOf(batch, ref('implement', 4)), undefined);
  });

  it('keeps a commit hash, as a rewind note does', () => {
    const sha = 'a'.repeat(40);
    const batch = batchOf(fixRound(`Start from ${sha}`));
    assert.match(rewindNoteOf(batch, ref('implement', 3))?.text ?? '', new RegExp(sha));
  });

  it('leaves out a line that looks like a secret, and keeps the others', () => {
    const leak = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
    const batch = batchOf(fixRound(`Log in with ${leak}\nThen the poll`));
    const text = rewindNoteOf(batch, ref('implement', 3))?.text ?? '';
    assert.ok(!text.includes(leak), text);
    assert.match(text, /\[left out: a line that looks like a secret\]\nThen the poll/);
  });
});
