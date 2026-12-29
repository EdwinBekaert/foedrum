// A prove attempt that fails for good ran no proof: its commit is gone or its source's
// inputs cannot be made again. The batch never sticks on it: its rule goes to the next source the
// rule cites that a prove attempt can run, and the list is asked once none is left. Folded events
// and decide; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { WHY } from '../helpers/rule-why.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const atNow = now.toISOString();
const ahead = '2026-10-15T13:00:00.000Z';

const recipes = fakeRecipes({
  learn: fakeRecipe({
    steps: ['crop', 'prove', 'act'],
    proposes: ['crop'],
    proves: { prove: 'crop' },
    pullRequests: [],
  }),
});
const context: Context = { now, reminderMs: 48 * hour, routingMs: hour, recipes };

const ref = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });

/** Batch `batchId` of recipe nip, whose taste#1 finished, committed and recorded what it read. */
const tasted = (batchId: string, issue: number, repo = 'acme/web'): Event[] => {
  const taste = { batchId, stepId: 'taste', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue } }),
    recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled'](taste),
    eventBuilders['step.started']({
      ...taste,
      at: atNow,
      worktree: {
        repo,
        path: `work/${batchId}`,
        branch: `foedrum/${batchId}/taste/1`,
        commit: 'c'.repeat(40),
      },
    }),
    attemptReadEvent({ ...taste, at: atNow }),
    eventBuilders['step.finished']({ ...taste, at: atNow }),
  ];
};

const cite = (batch: string) => ({ batch, step: 'taste', attempt: 1 });
// The rule cites a source of 908-1, one no batch of the store holds, then one of 909-1.
const rule: LearningProposal = {
  id: 'poll-needs-a-deadline',
  kind: 'rule',
  text: 'A poll needs a deadline',
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources: [cite('908-1'), cite('910-1'), cite('909-1')],
};

const cropping: Event[] = [
  ...tasted('908-1', 908),
  ...tasted('909-1', 909),
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
  eventBuilders['step.scheduled']({ ...ref('crop', 1), deadlineAt: ahead }),
  eventBuilders['step.started']({ ...ref('crop', 1), at: atNow }),
];

/** `events` and what decide records for `command` after them. */
const after = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...events, ...decision.events] : [];
};

const cropEnds: Command = {
  kind: 'finish',
  ...ref('crop', 1),
  ending: { kind: 'needs_input', questions: [learningQuestion([rule])] },
};
const unrun = (attempt: number): Command => ({
  kind: 'finish',
  ...ref('prove', attempt),
  ending: { kind: 'failed', retryable: false, reason: 'the commit it started at is gone' },
});
const started = (attempt: number) =>
  eventBuilders['step.started']({ ...ref('prove', attempt), at: atNow });

/** The events once the first proof, of the first source, started. */
const proving = (): Event[] => [...after(cropping, cropEnds), started(1)];

/** The events recorded after `before`. */
const added = (events: readonly Event[], before: readonly Event[]) => events.slice(before.length);

describe('decide: a prove attempt that fails for good proves nothing (ADR 1192g)', () => {
  it('proves its rule on the next source the rule cites that a prove attempt can run', () => {
    const before = proving();
    const events = added(after(before, unrun(1)), before);
    // 910-1 is in no store, so the proof goes on to 909-1's attempt.
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'proof.chosen'),
      [proofChosenEvent({ ...ref('prove', 2), proposal: rule.id, source: cite('909-1') })],
    );
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'batch.stuck'),
      [],
    );
  });

  it('asks the list instead of sticking once no source is left, naming no attempt of the prove step', () => {
    const second = [...after(proving(), unrun(1)), started(2)];
    const events = added(after(second, unrun(2)), second);
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
    const stuck = events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.equal(stuck.reason.kind, 'needs_input');
    assert.equal(stuck.reason.stepId, 'crop');
  });

  it("moves a rule on to its next source though another rule's attempt ran on that source", () => {
    // The first rule cites 908-1 then 909-1; the second cites 909-1 only, so its attempt 2 ran there.
    const other: LearningProposal = {
      ...rule,
      id: 'poll-names-its-voters',
      sources: [cite('909-1')],
    };
    const asked = after(cropping, {
      ...cropEnds,
      ending: {
        kind: 'needs_input',
        questions: [
          learningQuestion([{ ...rule, sources: [cite('908-1'), cite('909-1')] }, other]),
        ],
      },
    });
    const before = [...asked, started(1), started(2)];
    const events = added(after(before, unrun(1)), before);
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'proof.chosen'),
      [proofChosenEvent({ ...ref('prove', 3), proposal: rule.id, source: cite('909-1') })],
    );
  });

  it("never goes on to a source of another repository than the learning batch's, though none is left", () => {
    // b1 as a claimed issue of acme/web, and 910-1 in the store, of another repository.
    const claimed: Event[] = [
      ...tasted('910-1', 910, 'acme/api'),
      ...cropping.map((event) =>
        event.type === 'batch.ordered' && event.batchId === 'b1'
          ? eventBuilders['batch.ordered']({
              batchId: 'b1',
              order: { issue: 100, repo: 'acme/web' },
            })
          : event,
      ),
    ];
    const before = [...after(claimed, cropEnds), started(1)];
    const next = after(before, unrun(1));
    assert.deepStrictEqual(
      added(next, before).filter((event) => event.type === 'proof.chosen'),
      [proofChosenEvent({ ...ref('prove', 2), proposal: rule.id, source: cite('909-1') })],
    );
    const second = [...next, started(2)];
    const events = added(after(second, unrun(2)), second);
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'step.scheduled'),
      [],
    );
    const stuck = events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    assert.equal(stuck.reason.stepId, 'crop');
  });

  // A crop that asked no list: a prove attempt of the batch has no rule to move to another source.
  const cropped: Event[] = [
    ...cropping,
    eventBuilders['step.finished']({ ...ref('crop', 1), at: atNow }),
  ];
  const scheduledActs = (events: readonly Event[]) =>
    events.flatMap((event) => (event.type === 'step.scheduled' ? [event.stepId] : []));

  it('goes on to the step after the prove step when no list was asked', () => {
    const before = [
      ...cropped,
      eventBuilders['step.scheduled']({ ...ref('prove', 1), deadlineAt: ahead }),
      proofChosenEvent({ ...ref('prove', 1), proposal: rule.id, source: cite('908-1') }),
      started(1),
    ];
    const events = added(after(before, unrun(1)), before);
    assert.deepStrictEqual(scheduledActs(events), ['act']);
    assert.deepStrictEqual(
      events.filter((event) => event.type === 'proof.chosen'),
      [],
    );
  });

  it('goes on the same for an attempt of the prove step that has no proof', () => {
    const before = [
      ...cropped,
      eventBuilders['step.scheduled']({ ...ref('prove', 1), deadlineAt: ahead }),
      started(1),
    ];
    const events = added(after(before, unrun(1)), before);
    assert.deepStrictEqual(scheduledActs(events), ['act']);
  });

  it('leaves a failure that may be retried to the step, which retries it as before: regression test', () => {
    const before = proving();
    const events = added(
      after(before, {
        kind: 'finish',
        ...ref('prove', 1),
        ending: { kind: 'failed', retryable: true, reason: 'tool crashed' },
      }),
      before,
    );
    const scheduled = events.flatMap((event) =>
      event.type === 'step.scheduled' ? [[event.stepId, event.retry]] : [],
    );
    assert.deepStrictEqual(scheduled, [['prove', true]]);
  });
});
