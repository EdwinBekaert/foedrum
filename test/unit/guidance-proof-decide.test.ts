// The proof of a guidance change: when the step that asks a list of proposals ends, each
// guidance change that cites an attempt of the Innkeeper gets one prove attempt, which asks the
// Innkeeper again for the same order. A change cites the Innkeeper's attempt itself (a person
// switched the batch's recipe) or a later attempt of that batch (it went Stuck with its rounds used
// up): the proof runs the batch's Innkeeper attempt either way. The Innkeeper ends every attempt with
// a question, so a prove attempt that ends with one is no stop: the list is asked once all ended.
// Folded events and decide; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal, Proposed } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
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
const sha = 'c'.repeat(40);
const by = { by: 'octocat', via: 'comment' } as const;

// `learn` asks its list at `crop` and proves it at `prove`; `mash-in` is the recipe whose step
// `innkeep` chooses the recipe; `nip` is the recipe a batch goes on in.
const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    learn: fakeRecipe({
      steps: ['crop', 'prove', 'act'],
      proposes: ['crop'],
      proves: { prove: 'crop' },
      pullRequests: [],
    }),
    'mash-in': fakeRecipe({ steps: ['innkeep'], chooses: ['innkeep'], type: 'mash' }),
    nip: fakeRecipe({ steps: ['taste'] }),
  }),
};

const cite = (batch: string, step = 'innkeep', attempt = 1) => ({ batch, step, attempt });
const guidance = (id: string, sources: LearningProposal['sources']): LearningProposal => ({
  id,
  kind: 'guidance',
  text: `${id} text`,
  scope: 'recipes',
  recipe: 'deep-brew',
  field: 'bestUsed',
  sources,
});
const rule = (id: string, sources: LearningProposal['sources']): LearningProposal => ({
  id,
  kind: 'rule',
  text: `${id} text`,
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources,
});
const curation = {
  id: 'retire-the-old-rule',
  kind: 'retire',
  text: 'Retire a rule nobody needs',
  scope: 'house-yeast',
  repo: 'brewery',
  rules: ['old-rule'],
} as Proposed;

/** What the Innkeeper asked of an order: the recipe it suggests, among two. */
const innkeeperQuestion = (recommended = 'deep-brew'): Question => ({
  q: `Which recipe brews #7? Suggested: ${recommended}: the change reaches every batch`,
  options: ['deep-brew', 'nip'],
  recommended,
  whyBlocking: 'The recipe decides what runs next',
});

interface Ran {
  finished?: boolean;
  worktree?: boolean;
  read?: boolean;
  proof?: boolean;
  repo?: string;
}

/**
 * Batch `batchId`, of issue `issue`, in recipe `mash-in`, whose attempt 1 of `innkeep` asked the
 * Innkeeper's question, as far as `ran` says it got.
 */
const innkeeping = (
  batchId: string,
  issue: number,
  { finished = true, worktree = true, read = true, proof = false, repo = 'acme/web' }: Ran = {},
): Event[] => {
  const ref = { batchId, stepId: 'innkeep', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue } }),
    recipeChosenBy.label({ batchId, recipe: 'mash-in', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    ...(proof ? [proofChosenEvent(ref)] : []),
    eventBuilders['step.started']({
      ...ref,
      at: atNow,
      ...(worktree
        ? {
            worktree: {
              repo,
              path: `work/${batchId}`,
              branch: `foedrum/${batchId}`,
              commit: sha,
            },
          }
        : {}),
    }),
    ...(read ? [attemptReadEvent({ ...ref, at: atNow })] : []),
    ...(finished
      ? [
          eventBuilders['step.finished']({
            ...ref,
            at: atNow,
            outcome: { kind: 'needs_input', questions: [innkeeperQuestion()] },
          }),
        ]
      : []),
  ];
};

/** Batch `batchId` goes on in recipe nip, which a person chose, and ran its `taste` once. */
const switched = (batchId: string): Event[] => {
  const ref = { batchId, stepId: 'taste', attempt: 1 };
  return [
    recipeChosenBy.human({ batchId, recipe: 'nip' }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({ ...ref, at: atNow }),
    eventBuilders['step.finished']({ ...ref, at: atNow }),
  ];
};

/** Batch `batchId` of recipe nip that never had an Innkeeper attempt, and ran its `taste` once. */
const plain = (batchId: string, issue: number): Event[] => {
  const ref = { batchId, stepId: 'taste', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue } }),
    recipeChosenBy.label({ batchId, recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({
      ...ref,
      at: atNow,
      worktree: {
        repo: 'acme/web',
        path: `work/${batchId}`,
        branch: `foedrum/${batchId}`,
        commit: sha,
      },
    }),
    attemptReadEvent({ ...ref, at: atNow }),
    eventBuilders['step.finished']({ ...ref, at: atNow }),
  ];
};

/** The batch of a guidance change's source whose recipe a person switched to nip, as `ran` says. */
const switchedBatch = (batchId: string, issue: number, ran: Ran = {}): Event[] => [
  ...innkeeping(batchId, issue, ran),
  ...switched(batchId),
];

/** Brewery batch b1, of recipe `learn`, with attempt 1 of its `crop` started. */
const cropping = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1 }),
  eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: atNow }),
];

/** The end of `crop` with the list of `proposals`, as the engine builds its question. */
const cropEnds = (proposals: readonly Proposed[]): Command => ({
  kind: 'finish',
  batchId: 'b1',
  stepId: 'crop',
  attempt: 1,
  ending: { kind: 'needs_input', questions: [learningQuestion(proposals)] },
});

const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};

const chosenIn = (events: readonly Event[]) =>
  events.filter((event) => String(event.type) === 'proof.chosen');
const scheduledIn = (events: readonly Event[]): string[] =>
  events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );
const stuckIn = (events: readonly Event[]) =>
  events.filter((event) => event.type === 'batch.stuck');
const proofOf = (attempt: number, proposal: string, source: LearningProposal['sources'][number]) =>
  proofChosenEvent({ batchId: 'b1', stepId: 'prove', attempt, proposal, source });

describe('decide: the end of a list chooses a proof for a guidance change that cites an Innkeeper attempt (ADR 1193)', () => {
  it('runs the Innkeeper attempt a guidance change cites, before the list is asked', () => {
    const proposals = [guidance('say-when-the-order-is-wide', [cite('7-1')])];
    const events = decided([...switchedBatch('7-1', 7), ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [
      proofOf(1, 'say-when-the-order-is-wide', cite('7-1')),
    ]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
    assert.deepStrictEqual(stuckIn(events), []);
  });

  it("runs the batch's Innkeeper attempt when the change cites a later attempt of that batch", () => {
    const proposals = [guidance('say-when-the-order-is-wide', [cite('7-1', 'taste')])];
    const events = decided([...switchedBatch('7-1', 7), ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [
      proofOf(1, 'say-when-the-order-is-wide', cite('7-1')),
    ]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
  });

  it('chooses the first batch it cites that has an Innkeeper attempt, in the order it cites them', () => {
    const proposals = [guidance('wide', [cite('9-1', 'taste'), cite('8-1'), cite('7-1')])];
    const store = [...plain('9-1', 9), ...switchedBatch('7-1', 7), ...switchedBatch('8-1', 8)];
    const events = decided([...store, ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [proofOf(1, 'wide', cite('8-1'))]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
  });

  it('gives a rule and a guidance change one proof each, in the order of the list', () => {
    const proposals = [
      guidance('say-when-the-order-is-wide', [cite('7-1')]),
      rule('poll-needs-a-deadline', [cite('9-1', 'taste')]),
    ];
    const store = [...plain('9-1', 9), ...switchedBatch('7-1', 7)];
    const events = decided([...store, ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [
      proofOf(1, 'say-when-the-order-is-wide', cite('7-1')),
      proofOf(2, 'poll-needs-a-deadline', cite('9-1', 'taste')),
    ]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1', 'prove#2']);
  });

  // Each case lists a guidance change whose source cannot be proved beside one whose source can, so
  // that a decide that chooses nothing, or everything, fails.
  const unprovable: [string, Event[], LearningProposal['sources'][number]][] = [
    ['that did not finish', switchedBatch('11-1', 11, { finished: false }), cite('11-1')],
    ['that has no commit', switchedBatch('11-1', 11, { worktree: false }), cite('11-1')],
    ['that recorded no attempt.read', switchedBatch('11-1', 11, { read: false }), cite('11-1')],
    ['that is itself a prove attempt', switchedBatch('11-1', 11, { proof: true }), cite('11-1')],
    ['of a batch that had no Innkeeper attempt', plain('11-1', 11), cite('11-1', 'taste')],
    ['of a batch the store lacks', [], cite('999-1')],
  ];
  for (const [what, events, source] of unprovable) {
    it(`never proves a guidance change by a source ${what}`, () => {
      const proposals = [guidance('bad-source', [source]), guidance('good-source', [cite('7-1')])];
      const ended = decided(
        [...switchedBatch('7-1', 7), ...events, ...cropping()],
        cropEnds(proposals),
      );
      assert.deepStrictEqual(chosenIn(ended), [proofOf(1, 'good-source', cite('7-1'))]);
      assert.deepStrictEqual(scheduledIn(ended), ['prove#1']);
    });
  }

  it('gives the rule beside a guidance change with no Innkeeper attempt its proof, as before (regression test)', () => {
    const proposals = [
      guidance('say-when-the-order-is-wide', [cite('9-1', 'taste')]),
      rule('poll-needs-a-deadline', [cite('9-1', 'taste')]),
      curation,
    ];
    const events = decided([...plain('9-1', 9), ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [
      proofOf(1, 'poll-needs-a-deadline', cite('9-1', 'taste')),
    ]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
  });
});

describe('decide: a learning batch of one repository proves a guidance change by its own sources', () => {
  /** Brewery batch b1 as `cropping` has it, but a claimed issue of acme/web. */
  const claimed = (): Event[] => [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100, repo: 'acme/web' } }),
    ...cropping().slice(1),
  ];
  const elsewhere = switchedBatch('8-1', 8, { repo: 'acme/api' });

  it('runs the first cited Innkeeper attempt that ran in that repository, not one of another', () => {
    const proposals = [guidance('wide', [cite('8-1'), cite('7-1')])];
    const events = decided(
      [...elsewhere, ...switchedBatch('7-1', 7), ...claimed()],
      cropEnds(proposals),
    );
    assert.deepStrictEqual(chosenIn(events), [proofOf(1, 'wide', cite('7-1'))]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
  });

  it('asks a change whose Innkeeper attempts all ran elsewhere, saying there is nothing to prove', () => {
    const proposals = [guidance('wide', [cite('8-1')])];
    const decision = decide(fold([...elsewhere, ...claimed()]), cropEnds(proposals), {
      ...context,
      lessonRepeats: 2,
    });
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    assert.deepStrictEqual(chosenIn(decision.events), []);
    const [stuck] = stuckIn(decision.events);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(decision.events));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    assert.match(
      stuck.reason.questions[0]?.options[0] ?? '',
      /^1\. guidance: .*proof: no Innkeeper attempt to compare$/,
    );
  });
});

describe('decide: a list whose prove step is skipped is asked at once', () => {
  it('records the skip, schedules no prove attempt and asks the list', () => {
    const skipping: Context = {
      ...context,
      recipes: fakeRecipes({
        learn: fakeRecipe({
          steps: ['crop', 'prove', 'act'],
          proposes: ['crop'],
          proves: { prove: 'crop' },
          skips: { prove: 'the Brewery proves nothing' },
          pullRequests: [],
        }),
        'mash-in': fakeRecipe({ steps: ['innkeep'], chooses: ['innkeep'], type: 'mash' }),
        nip: fakeRecipe({ steps: ['taste'] }),
      }),
    };
    const proposals = [guidance('wide', [cite('7-1')])];
    const decision = decide(
      fold([...switchedBatch('7-1', 7), ...cropping()]),
      cropEnds(proposals),
      skipping,
    );
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    assert.ok(
      decision.events.some((event) => event.type === 'step.skipped' && event.stepId === 'prove'),
      JSON.stringify(decision.events),
    );
    assert.deepStrictEqual(chosenIn(decision.events), []);
    assert.deepStrictEqual(scheduledIn(decision.events), []);
    assert.equal(stuckIn(decision.events).length, 1);
  });
});

describe('decide: the Innkeeper ends its proof with a question, which is no stop (ADR 1193)', () => {
  const proposals = [
    guidance('say-when-the-order-is-wide', [cite('7-1')]),
    guidance('say-when-the-fix-is-small', [cite('8-1')]),
  ];
  const store = [...switchedBatch('7-1', 7), ...switchedBatch('8-1', 8)];
  const asks: Command = {
    kind: 'finish',
    batchId: 'b1',
    stepId: 'prove',
    attempt: 1,
    ending: { kind: 'needs_input', questions: [innkeeperQuestion('nip')] },
  };
  const askedBy = (attempt: number): Command => ({ ...asks, attempt });

  /** The log once `crop` ended with `proposals` and each prove attempt it scheduled started. */
  const proving = (): Event[] => {
    const before = [...store, ...cropping()];
    const ended = decided(before, cropEnds(proposals));
    assert.equal(chosenIn(ended).length, 2, 'the two guidance changes get one proof each');
    const started = scheduledIn(ended).map((place) =>
      eventBuilders['step.started']({
        batchId: 'b1',
        stepId: 'prove',
        attempt: Number(place.split('#')[1]),
        at: atNow,
      }),
    );
    return [...before, ...ended, ...started];
  };

  it('waits for the other proof while one still runs, and sticks on no question of the Innkeeper', () => {
    const events = proving();
    const first = decided(events, askedBy(1));
    assert.deepStrictEqual(stuckIn(first), []);
    assert.deepStrictEqual(scheduledIn(first), []);
  });

  it("asks the list at crop with its own question once every proof ended, never the Innkeeper's", () => {
    const events = proving();
    const first = decided(events, askedBy(1));
    const last = decided([...events, ...first], askedBy(2));
    const [stuck] = stuckIn(last);
    assert.equal(stuckIn(last).length, 1, JSON.stringify(last));
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(last));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'needs_input',
      stepId: 'crop',
      questions: [learningQuestion(proposals)],
    });
    assert.deepStrictEqual(scheduledIn(last), []);
  });

  it('goes on to the step after the prove step when a person answers a list of guidance changes the Innkeeper proved', () => {
    const events = proving();
    const first = decided(events, askedBy(1));
    const last = decided([...events, ...first], askedBy(2));
    const answer: Command = {
      kind: 'answer',
      batchId: 'b1',
      ...by,
      answers: [{ q: learningQuestion(proposals).q, answer: 'none' }],
    };
    const answered = decided([...events, ...first, ...last], answer);
    assert.deepStrictEqual(scheduledIn(answered), ['act#1']);
  });
});

describe("decide: a finished guidance proof is not run again by another proof's stop", () => {
  const proposals = [
    guidance('say-when-the-order-is-wide', [cite('7-1')]),
    rule('poll-needs-a-deadline', [cite('9-1', 'taste')]),
  ];
  const ruleQuestion: Question = {
    q: 'Which path does the poll take?',
    options: ['a', 'b'],
    recommended: 'a',
    whyBlocking: 'The path decides the deadline',
  };

  it("schedules only the rule's proof again when a person answers its question", () => {
    const before = [...plain('9-1', 9), ...switchedBatch('7-1', 7), ...cropping()];
    const ended = decided(before, cropEnds(proposals));
    assert.deepStrictEqual(scheduledIn(ended), ['prove#1', 'prove#2']);
    const started = [1, 2].map((attempt) =>
      eventBuilders['step.started']({ batchId: 'b1', stepId: 'prove', attempt, at: atNow }),
    );
    const events = [...before, ...ended, ...started];
    const innkeeper = decided(events, {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'prove',
      attempt: 1,
      ending: { kind: 'needs_input', questions: [innkeeperQuestion('nip')] },
    });
    const asked = decided([...events, ...innkeeper], {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'prove',
      attempt: 2,
      ending: { kind: 'needs_input', questions: [ruleQuestion] },
    });
    assert.equal(stuckIn(asked).length, 1, JSON.stringify(asked));
    const answered = decided([...events, ...innkeeper, ...asked], {
      kind: 'answer',
      batchId: 'b1',
      ...by,
      answers: [{ q: ruleQuestion.q, answer: 'a' }],
    });
    assert.deepStrictEqual(scheduledIn(answered), ['prove#3']);
  });
});
