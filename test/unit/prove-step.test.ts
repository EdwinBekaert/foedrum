// A prove step: the step kind the recipe schema reads, and what decide does when the step
// that asks a list of proposals ends. Each rule of the list that cites a provable source gets one
// prove attempt, named by a `proof.chosen` event, before the list is asked; the answer then goes on
// to the step after the prove step. A guidance change gets one only when it cites an attempt of the
// Innkeeper; a curation and a rule with no provable source get none. Folded events and
// decide; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal, Proposed } from '../../src/schemas/learning-list.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import {
  attemptReadEvent,
  eventBuilders,
  proofChosenEvent,
  recipeChosenBy,
} from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { WHY } from '../helpers/rule-why.ts';

describe('the recipe schema: a prove step (ADR 1192e)', () => {
  const crop = {
    id: 'crop',
    brewer: 'cropper',
    model: 'standard',
    effort: 'moderate',
    chooses: 'proposals',
  };
  const recipeOf = (steps: readonly unknown[]) => ({
    name: 'learn',
    type: 'brew',
    description: 'Propose what the Brewery learns, and prove it',
    steps,
  });
  const issuesOf = (steps: readonly unknown[]) => {
    const read = Recipe.safeParse(recipeOf(steps));
    return read.success ? [] : read.error.issues;
  };
  const problem = (steps: readonly unknown[], path: string, message: RegExp) =>
    issuesOf(steps).some((issue) => issue.path.join('.') === path && message.test(issue.message));

  it('reads a prove step that names the step before it', () => {
    const read = Recipe.safeParse(recipeOf([crop, { id: 'prove', prove: 'crop' }]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  it('refuses a prove step that names no step, at its prove field', () => {
    assert.ok(Recipe.safeParse(recipeOf([crop, { id: 'prove', prove: 'crop' }])).success);
    const steps = [crop, { id: 'prove', prove: 'nothing' }];
    assert.ok(
      problem(steps, 'steps.1.prove', /No step has the id "nothing"/),
      JSON.stringify(issuesOf(steps)),
    );
  });

  it('refuses a prove step that comes before the step it names, at its prove field', () => {
    assert.ok(Recipe.safeParse(recipeOf([crop, { id: 'prove', prove: 'crop' }])).success);
    const steps = [{ id: 'prove', prove: 'crop' }, crop];
    assert.ok(problem(steps, 'steps.0.prove', /earlier step/), JSON.stringify(issuesOf(steps)));
  });
});

const now = new Date('2026-10-15T12:00:00.000Z');
const atNow = now.toISOString();
const sha = 'c'.repeat(40);
const by = { by: 'octocat', via: 'comment' } as const;

// `learn` asks its list at `crop` and proves its rules at `prove`, before `act`; `plain` asks the
// same list and has no prove step.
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
    plain: fakeRecipe({ steps: ['crop', 'act'], proposes: ['crop'], pullRequests: [] }),
  }),
};

const cite = (batch: string, step = 'taste', attempt = 1) => ({ batch, step, attempt });
const rule = (
  id: string,
  sources: LearningProposal['sources'],
  recipe = 'nip',
): LearningProposal => ({
  id,
  kind: 'rule',
  text: `${id} text`,
  repo: 'brewery',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe,
  ...WHY,
  sources,
});
const guidance = (id: string, sources: LearningProposal['sources']): LearningProposal => ({
  id,
  kind: 'guidance',
  text: `${id} text`,
  scope: 'src',
  recipe: 'deep-brew',
  field: 'bestUsed',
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

interface Ran {
  recipe?: string;
  finished?: boolean;
  worktree?: boolean;
  read?: boolean;
  proof?: boolean;
  repo?: string;
}

/** Batch `batchId`, of issue `issue`, after attempt 1 of `stepId`, as `ran` says how far it got. */
const ran = (
  batchId: string,
  issue: number,
  stepId: string,
  {
    recipe = 'nip',
    finished = true,
    worktree = true,
    read = true,
    proof = false,
    repo = 'acme/web',
  }: Ran = {},
): Event[] => {
  const ref = { batchId, stepId, attempt: 1 };
  const where = {
    repo,
    path: `work/${batchId}`,
    branch: `foedrum/${batchId}`,
    commit: sha,
  };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue } }),
    recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    ...(proof ? [proofChosenEvent(ref)] : []),
    eventBuilders['step.started']({ ...ref, at: atNow, ...(worktree ? { worktree: where } : {}) }),
    ...(read ? [attemptReadEvent({ ...ref, at: atNow })] : []),
    ...(finished ? [eventBuilders['step.finished']({ ...ref, at: atNow })] : []),
  ];
};

/** Two earlier batches of the recipe nip, whose attempts a rule may cite. */
const store: Event[] = [...ran('908-1', 908, 'taste'), ...ran('909-1', 909, 'gauge')];

/** Batch b1 of recipe `recipe`, with attempt 1 of its `crop` started. */
const cropping = (recipe = 'learn'): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe, reason: 'label' }),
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

describe('decide: the end of a list chooses a proof for each rule that has a provable source (ADR 1192e)', () => {
  it('gives two rules and a guidance change two proof.chosen and two attempts, before the list is asked', () => {
    const proposals = [
      rule('poll-needs-a-deadline', [cite('908-1')]),
      guidance('say-when-the-order-is-wide', [cite('908-1')]),
      rule('name-the-stub', [cite('909-1', 'gauge')]),
    ];
    const events = decided([...store, ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [
      proofOf(1, 'poll-needs-a-deadline', cite('908-1')),
      proofOf(2, 'name-the-stub', cite('909-1', 'gauge')),
    ]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1', 'prove#2']);
    assert.deepStrictEqual(stuckIn(events), []);
    // Each attempt is scheduled before its choice is recorded.
    const at = (type: string, attempt: number) =>
      events.findIndex(
        (event) => String(event.type) === type && 'attempt' in event && event.attempt === attempt,
      );
    for (const attempt of [1, 2]) {
      assert.ok(
        at('step.scheduled', attempt) >= 0 &&
          at('step.scheduled', attempt) < at('proof.chosen', attempt),
      );
    }
  });

  it('chooses the first source a rule cites that can be proved, in the order it cites them', () => {
    const elsewhere = ran('910-1', 910, 'taste', { recipe: 'deep-brew' });
    const proposals = [rule('wide', [cite('910-1'), cite('909-1', 'gauge'), cite('908-1')])];
    const events = decided([...store, ...elsewhere, ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [proofOf(1, 'wide', cite('909-1', 'gauge'))]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
  });

  // Each case lists a rule with the source that cannot be proved beside one whose source can, so
  // that a decide that chooses nothing, or everything, fails.
  const unprovable: [string, Event[], LearningProposal['sources'][number]][] = [
    [
      'of another recipe than the rule names',
      ran('911-1', 911, 'taste', { recipe: 'deep-brew' }),
      cite('911-1'),
    ],
    ['that did not finish', ran('911-1', 911, 'taste', { finished: false }), cite('911-1')],
    ['that has no commit', ran('911-1', 911, 'taste', { worktree: false }), cite('911-1')],
    ['that recorded no attempt.read', ran('911-1', 911, 'taste', { read: false }), cite('911-1')],
    [
      'that is itself a prove attempt',
      ran('911-1', 911, 'prove', { proof: true }),
      cite('911-1', 'prove'),
    ],
    ['of a batch the store lacks', [], cite('999-1')],
    ['of a step the batch never ran', [], cite('908-1', 'nothing')],
    ['of an attempt number the step never had', [], cite('908-1', 'taste', 4)],
  ];
  for (const [what, events, source] of unprovable) {
    it(`never chooses a source ${what}`, () => {
      const proposals = [
        rule('bad-source', [source]),
        rule('name-the-stub', [cite('909-1', 'gauge')]),
      ];
      const ended = decided([...store, ...events, ...cropping()], cropEnds(proposals));
      assert.deepStrictEqual(chosenIn(ended), [
        proofOf(1, 'name-the-stub', cite('909-1', 'gauge')),
      ]);
      assert.deepStrictEqual(scheduledIn(ended), ['prove#1']);
    });
  }

  it('asks a list that holds no rule at once, as it did before the prove step (regression test)', () => {
    const proposals = [guidance('say-when-the-order-is-wide', [cite('908-1')]), curation];
    const events = decided([...store, ...cropping()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), []);
    assert.deepStrictEqual(scheduledIn(events), []);
    const [stuck] = stuckIn(events);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'needs_input',
      stepId: 'crop',
      questions: [learningQuestion(proposals)],
    });
  });

  it('asks a list at once in a recipe that has no prove step, whatever its rules cite (regression test)', () => {
    const proposals = [rule('poll-needs-a-deadline', [cite('908-1')])];
    const events = decided([...store, ...cropping('plain')], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), []);
    assert.deepStrictEqual(scheduledIn(events), []);
    assert.equal(stuckIn(events).length, 1);
  });
});

describe('decide: the list is asked once every prove attempt ended, and its answer skips the prove step (ADR 1192e)', () => {
  const proposals = [
    rule('poll-needs-a-deadline', [cite('908-1')]),
    rule('name-the-stub', [cite('909-1', 'gauge')]),
  ];
  const question = learningQuestion(proposals);
  const succeeded = { kind: 'succeeded', output: null } as const;
  const proveEnds = (attempt: number): Command => ({
    kind: 'finish',
    batchId: 'b1',
    stepId: 'prove',
    attempt,
    ending: succeeded,
  });
  /** The log once `crop` ended with `proposals` and each prove attempt it scheduled started. */
  const proving = (list: readonly Proposed[]): Event[] => {
    const before = [...store, ...cropping()];
    const ended = decided(before, cropEnds(list));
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

  it('waits while a prove attempt still runs, then asks the list at crop with its own question', () => {
    const events = proving(proposals);
    assert.deepStrictEqual(chosenIn(events).length, 2);
    const first = decided(events, proveEnds(1));
    assert.deepStrictEqual(stuckIn(first), []);
    assert.deepStrictEqual(scheduledIn(first), []);
    const last = decided([...events, ...first], proveEnds(2));
    const [stuck] = stuckIn(last);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(last));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'needs_input',
      stepId: 'crop',
      questions: [question],
    });
    assert.deepStrictEqual(scheduledIn(last), []);
  });

  it('goes on to the step after the prove step when a person answers the list it proved', () => {
    const events = proving(proposals);
    const first = decided(events, proveEnds(1));
    const last = decided([...events, ...first], proveEnds(2));
    const answer: Command = {
      kind: 'answer',
      batchId: 'b1',
      ...by,
      answers: [{ q: question.q, answer: '1' }],
    };
    const answered = decided([...events, ...first, ...last], answer);
    assert.deepStrictEqual(scheduledIn(answered), ['act#1']);
  });

  it('goes on to the step after the prove step when a list with nothing to prove is answered', () => {
    const list = [guidance('say-when-the-order-is-wide', [cite('908-1')]), curation];
    const before = [...store, ...cropping()];
    const asked = decided(before, cropEnds(list));
    const answer: Command = {
      kind: 'answer',
      batchId: 'b1',
      ...by,
      answers: [{ q: learningQuestion(list).q, answer: 'none' }],
    };
    const answered = decided([...before, ...asked], answer);
    assert.deepStrictEqual(scheduledIn(answered), ['act#1']);
  });
});

/** Batch b1 of recipe `recipe`, a claimed issue of acme/web, with attempt 1 of `crop` started. */
const croppingClaimed = (recipe = 'learn'): Event[] => [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100, repo: 'acme/web' } }),
  ...cropping(recipe).slice(1),
];

/**
 * Batch `batchId` of recipe nip, whose taste#2 resumed the session of its taste#1: only taste#1 had
 * a worktree, of `repo`, and only taste#2 is one a prove attempt can run again.
 */
const resumed = (batchId: string, issue: number, repo: string): Event[] => {
  const ref = { batchId, stepId: 'taste', attempt: 2 };
  const session = { id: `session-${batchId}`, agent: 'claude', worktree: `work/${batchId}` };
  const [ordered, chosen, scheduled] = ran(batchId, issue, 'taste');
  assert.ok(ordered !== undefined && chosen !== undefined && scheduled !== undefined);
  return [
    ordered,
    chosen,
    scheduled,
    eventBuilders['step.started']({
      ...ref,
      attempt: 1,
      at: atNow,
      session,
      worktree: { repo, path: `work/${batchId}`, branch: `foedrum/${batchId}`, commit: sha },
    }),
    eventBuilders['step.finished']({
      ...ref,
      attempt: 1,
      at: atNow,
      outcome: { kind: 'failed', retryable: true, reason: 'tool crashed' },
    }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({
      ...ref,
      at: atNow,
      session: { ...session, resumes: session.id },
    }),
    attemptReadEvent({ ...ref, at: atNow }),
    eventBuilders['step.finished']({ ...ref, at: atNow }),
  ];
};

describe('decide: a learning batch of one repository proves only sources that ran in it', () => {
  // Sources that ran in another repository than the learning batch's acme/web.
  const elsewhere: Event[] = [
    ...ran('910-1', 910, 'taste', { repo: 'acme/api' }),
    ...ran('911-1', 911, 'taste', { repo: 'acme/web-tools' }),
  ];
  const marking: Context = { ...context, lessonRepeats: 2 };
  const askedIn = (events: readonly Event[]): readonly string[] => {
    const [stuck] = stuckIn(events);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    return stuck.reason.questions[0]?.options ?? [];
  };
  const marked = (events: readonly Event[], command: Command): Event[] => {
    const decision = decide(fold([...events]), command, marking);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? [...decision.events] : [];
  };

  it('proves a rule of a claimed issue by its first cited source of that repository, in any letter case', () => {
    const own = ran('912-1', 912, 'taste', { repo: 'Acme/Web' });
    const proposals = [rule('wide', [cite('910-1'), cite('911-1'), cite('912-1'), cite('908-1')])];
    const events = decided(
      [...store, ...elsewhere, ...own, ...croppingClaimed()],
      cropEnds(proposals),
    );
    assert.deepStrictEqual(chosenIn(events), [proofOf(1, 'wide', cite('912-1'))]);
    assert.deepStrictEqual(scheduledIn(events), ['prove#1']);
  });

  it('takes the repository of a learning batch that brews a sub-order from that sub-order', () => {
    const subOrder: Event[] = [
      eventBuilders['batch.ordered']({ batchId: 'p1', order: { issue: 99 } }),
      eventBuilders['order.decomposed']({
        batchId: 'p1',
        subOrders: [{ issue: 100, repo: 'acme/web' }],
      }),
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, parentBatchId: 'p1' }),
      ...cropping().slice(1),
    ];
    const proposals = [rule('wide', [cite('910-1'), cite('908-1')])];
    const events = decided([...store, ...elsewhere, ...subOrder], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [proofOf(1, 'wide', cite('908-1'))]);
  });

  it('reads the repository of a source that resumed a session from the worktree it resumed', () => {
    const sources = [...resumed('913-1', 913, 'acme/api'), ...resumed('914-1', 914, 'acme/web')];
    const proposals = [rule('wide', [cite('913-1', 'taste', 2), cite('914-1', 'taste', 2)])];
    const events = decided([...sources, ...croppingClaimed()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), [proofOf(1, 'wide', cite('914-1', 'taste', 2))]);
  });

  it('asks a list whose sources all ran elsewhere at once, saying there is no source to prove', () => {
    const proposals = [rule('wide', [cite('910-1'), cite('911-1')])];
    const events = marked([...elsewhere, ...croppingClaimed()], cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(events), []);
    assert.deepStrictEqual(scheduledIn(events), []);
    const [option, none] = askedIn(events);
    assert.match(option ?? '', /^1\. rule: .*proof: no provable source$/);
    assert.equal(none, 'none');
  });

  it('says there is no source to prove of the one proposal whose sources ran elsewhere, beside a proved one', () => {
    const proposals = [rule('here', [cite('908-1')]), rule('there', [cite('910-1')])];
    const before = [...store, ...elsewhere, ...croppingClaimed()];
    const ended = marked(before, cropEnds(proposals));
    assert.deepStrictEqual(chosenIn(ended), [proofOf(1, 'here', cite('908-1'))]);
    const proving = [
      ...before,
      ...ended,
      eventBuilders['step.started']({ batchId: 'b1', stepId: 'prove', attempt: 1, at: atNow }),
    ];
    const events = marked(proving, {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'prove',
      attempt: 1,
      ending: { kind: 'succeeded', output: null },
    });
    const [here, there] = askedIn(events);
    assert.match(here ?? '', /proof: mistake gone/);
    assert.doesNotMatch(here ?? '', /no provable source/);
    assert.match(there ?? '', /^2\. rule: .*proof: no provable source$/);
  });

  it('proves sources of any repository for a Brewery order with no repository of its own', () => {
    const proposals = [rule('there', [cite('910-1')]), rule('here', [cite('908-1')])];
    const state = fold([...store, ...elsewhere, ...cropping()]);
    // The Brewery lists one repository, which is still not the order's own.
    const decision = decide(state, cropEnds(proposals), {
      ...context,
      repositories: [{ repo: 'acme/web' }],
    });
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    assert.deepStrictEqual(chosenIn(decision.events), [
      proofOf(1, 'there', cite('910-1')),
      proofOf(2, 'here', cite('908-1')),
    ]);
  });

  it('asks a list of a recipe with no prove step as its crop made it, whatever repository its sources ran in', () => {
    const proposals = [rule('there', [cite('910-1')])];
    const decision = decide(
      fold([...elsewhere, ...croppingClaimed('plain')]),
      cropEnds(proposals),
      { ...context, lessonRepeats: 1 },
    );
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const [stuck] = stuckIn(decision.events);
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(decision.events));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'needs_input',
      stepId: 'crop',
      questions: [learningQuestion(proposals)],
    });
  });
});

describe('fold: a proof.chosen (ADR 1192e)', () => {
  const ref = { batchId: 'b1', stepId: 'prove', attempt: 1 };
  const scheduled: Event[] = [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
  ];
  const started = eventBuilders['step.started']({ ...ref, at: atNow });

  it('is kept for an attempt that was scheduled', () => {
    assert.doesNotThrow(() => fold([...scheduled, proofChosenEvent(ref)]));
  });

  it('is refused for an attempt that was never scheduled', () => {
    assert.doesNotThrow(() => fold([...scheduled, proofChosenEvent(ref)]));
    assert.throws(() => fold([...scheduled, proofChosenEvent({ ...ref, attempt: 2 })]), {
      name: 'InvalidLogError',
      message: /attempt prove#2 of batch b1 was never scheduled/,
    });
  });

  it('is refused for an attempt that already started', () => {
    assert.doesNotThrow(() => fold([...scheduled, proofChosenEvent(ref)]));
    assert.throws(() => fold([...scheduled, started, proofChosenEvent(ref)]), {
      name: 'InvalidLogError',
      message: /attempt prove#1 of batch b1 is not scheduled/,
    });
  });
});
