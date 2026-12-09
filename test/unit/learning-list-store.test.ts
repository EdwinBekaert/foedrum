// What a learning list keeps in the store and what it is held to (ADR 0908e): the question keeps each
// proposal's id and sources and says how many the check left out, the fold's facts hold the batches,
// their signs and the proposals a person left out, and an attempt plan holds a list's proposals to
// `lessonRepeats`. Folded events and parsed out docs; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { wireDriver } from '../../src/cli/driver-wiring.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  checkProposals,
  type LessonFacts,
  learningQuestion,
} from '../../src/engine/learning-list.ts';
import { lessonFactsOf } from '../../src/engine/learnings.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { type LearningProposal, learningListOutDocOf } from '../../src/schemas/learning-list.ts';
import { Lesson, MOST_SOURCES } from '../../src/schemas/lesson.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const at = '2026-10-15T12:00:00.000Z';
const cite = (batch: string, attempt = 1) => ({ batch, step: 'taste', attempt });

const proposal = (id: string, batches: readonly string[]): LearningProposal => ({
  id,
  kind: 'rule',
  text: `${id} text`,
  scope: 'src',
  recipe: 'stout',
  target: 'brewery',
  change: 'new',
  replaces: [],
  ruleKind: 'semantic',
  sources: batches.map((batch) => cite(batch)),
});

describe('learningQuestion: what the store keeps of a list (ADR 0908e)', () => {
  const proposals = [proposal('wide', ['b1', 'b2']), proposal('deep', ['b3'])];

  it('keeps the id and the sources of each proposal, in the order of its options', () => {
    const { lessons } = learningQuestion(proposals);
    assert.deepEqual(lessons, [
      { id: 'wide', sources: [cite('b1'), cite('b2')] },
      { id: 'deep', sources: [cite('b3')] },
    ]);
  });

  it('says on its last line how many proposals were left out, naming each with its reason', () => {
    const left = [
      { id: 'narrow', why: '1 of 2 batches that count cite it' },
      { id: 'thin', why: '0 of 2 batches that count cite it' },
    ];
    const { whyBlocking } = learningQuestion(proposals, left);
    assert.match(whyBlocking, /; 2 of 4 proposals left out: narrow \(1 of 2 batches/);
    assert.match(whyBlocking, /; thin \(0 of 2 batches that count cite it\)$/);
    assert.doesNotMatch(learningQuestion(proposals).whyBlocking, /left out/);
  });
});

describe('checkProposals: a batch a left-out lesson cited is no new teaching (ADR 0908e)', () => {
  const batches = ['b1', 'b2', 'b3', 'b4', 'b5'].map((id) => ({ id, signed: false }));
  const leftOut = (id: string, batch: string, cited: readonly string[]) => ({
    id,
    batch,
    // Answered as soon as the batch was ordered.
    answeredAt: Number(batch.slice(1)),
    sources: cited.map((each) => cite(each)),
  });
  const refusedIds = (given: LearningProposal, rejected: LessonFacts['rejected']) =>
    checkProposals([given], { batches, rejected }, 2).refused.map(({ id }) => id);

  it('refuses a lesson whose batches the list cited although they came after the list', () => {
    const rejected = [leftOut('wide', 'b2', ['b3', 'b4'])];
    assert.deepEqual(refusedIds(proposal('wide', ['b3', 'b4']), rejected), ['wide']);
  });

  it('refuses a renamed lesson by the batches the left-out one cited, and counts a batch it did not', () => {
    const rejected = [leftOut('wide', 'b2', ['b3', 'b4'])];
    assert.deepEqual(refusedIds(proposal('wider', ['b3', 'b4', 'b5']), rejected), ['wider']);
    assert.deepEqual(
      checkProposals([proposal('wider', ['b3', 'b4', 'b5'])], { batches, rejected }, 1).kept.map(
        ({ id }) => id,
      ),
      ['wider'],
    );
  });

  it('keeps counting the batches of a lesson no left-out lesson matches', () => {
    // `other` names b3 under another step, so it shares no source with `fresh` and must not hide b3.
    const rejected: LessonFacts['rejected'] = [
      {
        id: 'other',
        batch: 'b2',
        answeredAt: 2,
        sources: [{ batch: 'b3', step: 'green', attempt: 1 }],
      },
    ];
    const checked = checkProposals([proposal('fresh', ['b3', 'b4'])], { batches, rejected }, 2);
    assert.deepEqual(checked.refused, []);
    assert.deepEqual(
      checked.kept.map(({ id }) => id),
      ['fresh'],
    );
  });
});

describe('the sources a proposal cites are capped, as the proposals of a list are (ADR 0908e)', () => {
  const many = (count: number) => Array.from({ length: count }, (_, at) => cite('b1', at + 1));

  it('takes a proposal with the most sources and refuses one more, at its sources', () => {
    const schema = learningListOutDocOf(['stout'], []);
    const listing = (count: number) => ({
      status: 'needs_input',
      summary: 'Proposals to accept',
      proposals: [{ ...proposal('wide', ['b1']), sources: many(count) }],
    });
    assert.equal(schema.safeParse(listing(MOST_SOURCES)).success, true);
    const refused = schema.safeParse(listing(MOST_SOURCES + 1));
    assert.deepEqual(
      refused.error?.issues.map(({ path }) => path),
      [['proposals', 0, 'sources']],
    );
  });

  it('takes a stored lesson with the most sources and refuses one more, at its sources', () => {
    assert.equal(Lesson.safeParse({ id: 'wide', sources: many(MOST_SOURCES) }).success, true);
    const refused = Lesson.safeParse({ id: 'wide', sources: many(MOST_SOURCES + 1) });
    assert.deepEqual(
      refused.error?.issues.map(({ path }) => path),
      [['sources']],
    );
  });
});

describe('lessonFactsOf: what the store records for the check (ADR 0908e)', () => {
  const ordered = (batchId: string, issue: number): Event[] => [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
  ];

  /** Batch `batchId`'s crop step ended asking `question`, and a person accepted `numbers`. */
  const answered = (batchId: string, question: Question, numbers: number[]): Event[] => {
    const ref = { batchId, stepId: 'crop', attempt: 1 };
    return [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at }),
      eventBuilders['step.finished']({
        ...ref,
        at,
        outcome: { kind: 'needs_input', questions: [question] },
      }),
      eventBuilders['batch.stuck']({
        batchId,
        reason: { kind: 'needs_input', stepId: 'crop', questions: [question] },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
        at,
      }),
      eventBuilders['input.received']({
        batchId,
        stepId: 'crop',
        answers: [{ q: question.q, answer: numbers.join(',') }],
      }),
      eventBuilders['batch.resumed']({ batchId, action: 'answer', accepted: numbers }),
    ];
  };

  const listed = [
    proposal('first', ['b1']),
    proposal('second', ['b1', 'b3']),
    proposal('third', ['b3']),
  ];
  // Interleaved: b3 is ordered before b2's list is answered and b1's sign comes last.
  const events = [
    ...ordered('b1', 1),
    ...ordered('b2', 2),
    ...ordered('b3', 3),
    ...answered('b2', learningQuestion(listed), [2]),
    recipeChosenBy.human({ batchId: 'b1', recipe: 'deep-brew', reason: 'a person changed it' }),
  ];

  it('lists the batches in the store order, with a sign on those a person taught about the recipe', () => {
    const { batches } = lessonFactsOf(fold(events));
    assert.deepEqual(batches, [
      { id: 'b1', signed: true },
      { id: 'b2', signed: false },
      { id: 'b3', signed: false },
    ]);
  });

  it('lists each proposal an answered list offered and its answer left out, with the list its batch and the batches the store held at its answer', () => {
    const { rejected } = lessonFactsOf(fold(events));
    assert.deepEqual(rejected, [
      { id: 'first', batch: 'b2', answeredAt: 3, sources: [cite('b1')] },
      { id: 'third', batch: 'b2', answeredAt: 3, sources: [cite('b3')] },
    ]);
  });

  it('counts the batches the store held when the list was answered, not when it was asked or at the end', () => {
    const answeredWith = (before: string[], after: string[]) => {
      const ids = (batchIds: string[]) =>
        batchIds.flatMap((id) => ordered(id, Number(id.slice(1))));
      const { rejected } = lessonFactsOf(
        fold([...ids(before), ...answered('b2', learningQuestion(listed), [2]), ...ids(after)]),
      );
      return rejected.map(({ id, answeredAt }) => `${id}@${answeredAt}`);
    };
    assert.deepEqual(answeredWith(['b1', 'b2'], ['b3', 'b4']), ['first@2', 'third@2']);
    assert.deepEqual(answeredWith(['b1', 'b2', 'b3'], ['b4']), ['first@3', 'third@3']);
    assert.deepEqual(answeredWith(['b1', 'b2', 'b3', 'b4'], []), ['first@4', 'third@4']);
  });

  it('gives each list the place of its own answer when two lists are answered among later batches', () => {
    const earlier = [proposal('fourth', ['b2']), proposal('fifth', ['b2'])];
    const { rejected } = lessonFactsOf(
      fold([
        ...ordered('b1', 1),
        ...ordered('b2', 2),
        ...answered('b1', learningQuestion(earlier), [1]),
        ...ordered('b3', 3),
        ...answered('b2', learningQuestion(listed), [2]),
        ...ordered('b4', 4),
      ]),
    );
    assert.deepEqual(
      rejected.map(({ id, batch, answeredAt }) => ({ id, batch, answeredAt })),
      [
        { id: 'fifth', batch: 'b1', answeredAt: 2 },
        { id: 'first', batch: 'b2', answeredAt: 3 },
        { id: 'third', batch: 'b2', answeredAt: 3 },
      ],
    );
  });

  it('lists none for a list whose question kept no proposal ids', () => {
    const bare = learningQuestion(listed);
    const { lessons: _, ...withoutLessons } = bare;
    const { rejected } = lessonFactsOf(
      fold([...ordered('b1', 1), ...answered('b1', withoutLessons, [1])]),
    );
    assert.deepEqual(rejected, []);
  });
});

/** A Brewery whose recipe `cropping` has a crop step that chooses proposals, and a recipe `other`. */
const croppingBrewery = (cropping: string, other: string) => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: `recipes/${cropping}.jsonc`,
        text: recipeText(cropping, [brewerStep('crop', 'cropper', { chooses: 'proposals' })]),
      },
      {
        path: `recipes/${other}.jsonc`,
        text: recipeText(other, [brewerStep(undefined, 'brewer')]),
      },
    ],
    brewers: [
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
      },
      { path: 'brewers/brewer.md', text: brewerText('brewer') },
    ],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

describe('createAttemptPlans: a learning list held to lessonRepeats (ADR 0908e)', () => {
  const loaded = croppingBrewery('pale', 'stout');

  const ref = { batchId: '12-1', stepId: 'crop', attempt: 1 };
  const events: Event[] = [
    ...['e1', 'e2'].flatMap((batchId, issue) => [
      eventBuilders['batch.ordered']({ batchId, order: { issue: issue + 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
    ]),
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    // The store records the taste attempts the proposals cite: attempt 1 of e1 and e2.
    ...['e1', 'e2'].map((batchId) =>
      eventBuilders['step.scheduled']({ batchId, stepId: 'taste', attempt: 1, deadlineAt: at }),
    ),
  ];

  /** The out doc schema of the crop step, with `lessonRepeats` or without it. */
  const schemaWith = (lessonRepeats?: number) =>
    createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: join('/root'),
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => 'Propose what the Brewery learned.',
      orderComments: async () => [],
      ...(lessonRepeats === undefined ? {} : { lessonRepeats }),
    }).limits(ref).outDoc.schema;

  const listing = (proposals: LearningProposal[]) => ({
    status: 'needs_input',
    summary: 'Proposals to accept',
    proposals,
  });
  const wide = proposal('wide', ['e1', 'e2']);
  const narrow = proposal('narrow', ['e1']);

  const questionOf = (parsed: unknown) => {
    const read = schemaWith(2).safeParse(parsed);
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    return read.data.questions[0];
  };

  it('offers the proposals that lessonRepeats batches of the store cite, and says how many it left out', () => {
    const question = questionOf(listing([wide, narrow]));
    assert.deepEqual(
      question?.options.slice(0, -1).map((line) => line.slice(0, 2)),
      ['1.'],
    );
    assert.match(question?.options[0] ?? '', /wide text/);
    assert.deepEqual(
      question?.lessons?.map(({ id }) => id),
      ['wide'],
    );
    assert.match(question?.whyBlocking ?? '', /1 of 2 proposals left out: narrow \(/);
  });

  it('reads the setting it is given: a lessonRepeats of 1 keeps the proposal one batch cites', () => {
    const read = schemaWith(1).safeParse(listing([wide, narrow]));
    assert.ok(read.success && read.data.status === 'needs_input', JSON.stringify(read));
    assert.deepEqual(
      read.data.questions[0]?.lessons?.map(({ id }) => id),
      ['wide', 'narrow'],
    );
    assert.doesNotMatch(read.data.questions[0]?.whyBlocking ?? '', /left out/);
  });

  it('ends done, saying why, when the check leaves out every proposal', () => {
    const read = schemaWith(2).safeParse(listing([narrow]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.equal(read.data.status, 'done');
    assert.match(read.data.summary, /^1 of 1 proposals left out: narrow \(/);
  });

  it('counts a source only when the store records that step and attempt of its batch', () => {
    const cited = (sources: LearningProposal['sources']) => ({
      ...wide,
      id: 'cited',
      sources,
    });
    const read = (sources: LearningProposal['sources']) => {
      const parsed = schemaWith(2).safeParse(listing([cited(sources)]));
      assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
      return parsed.data.status;
    };
    // The same two batches, each cited as the store records it: kept.
    assert.equal(read([cite('e1'), cite('e2')]), 'needs_input');
    // An attempt of a step that never ran in e2, or a step e2 never had, counts for nothing.
    assert.equal(read([cite('e1'), { batch: 'e2', step: 'taste', attempt: 7 }]), 'done');
    assert.equal(read([cite('e1'), { batch: 'e2', step: 'green', attempt: 1 }]), 'done');
    // A batch the store lacks counts for nothing, as before.
    assert.equal(read([cite('e1'), cite('e9')]), 'done');
  });

  it('keeps a proposal only with the sources the store records, so a cited step that never ran is not stored', () => {
    const forged = { batch: 'e2', step: 'green', attempt: 7 };
    const question = questionOf(
      listing([{ ...proposal('real', ['e1', 'e2']), sources: [cite('e1'), cite('e2'), forged] }]),
    );
    assert.deepEqual(question?.lessons, [{ id: 'real', sources: [cite('e1'), cite('e2')] }]);
  });

  it('offers every proposal when no lessonRepeats is given', () => {
    const read = schemaWith().safeParse(listing([wide, narrow]));
    assert.ok(read.success && read.data.status === 'needs_input', JSON.stringify(read));
    assert.equal(read.data.questions[0]?.lessons?.length, 2);
  });
});

describe('wireDriver: the setup lessonRepeats reaches the attempt plans (ADR 0908e)', () => {
  const f = serveFixture();

  it('holds the list a crop attempt writes to it: a proposal one batch cites is left out', async () => {
    const loaded = croppingBrewery('stout', 'pale');
    const setup = {
      ...f.setup,
      recipes: loaded.recipes,
      brewers: loaded.brewers,
      lessonRepeats: 2,
    };
    // A batch routed to the recipe that crops: a batch keeps the steps of the recipe it was routed to.
    const log = createCommandLog({ store: f.store, recipes: loaded.recipes });
    log.issue({ kind: 'order', batchId: '13-1', order: { issue: 13 } }, t0);
    log.issue(
      { kind: 'route', batchId: '13-1', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    let status: string | undefined;
    const runner: BrewerRunner = {
      start: ({ ref, limits }) => {
        if (ref.stepId === 'crop') {
          const read = limits.outDoc.schema.safeParse({
            status: 'needs_input',
            summary: 'Proposals to accept',
            // The recipe that crops is never offered, so the proposal names the other.
            proposals: [{ ...proposal('narrow', ['13-1']), recipe: 'pale' }],
          });
          status = read.success ? read.data.status : JSON.stringify(read.error.issues);
        }
        return {
          ended: Promise.resolve({ ending: { kind: 'failed', retryable: false, reason: 'stop' } }),
          stop: () => {},
        };
      },
      progress: () => undefined,
    };
    const wired = await wireDriver(
      setup,
      f.shell({ runner: () => runner }),
      { lock: f.lock },
      { takes: () => true, say: () => {}, report: () => {} },
    );
    await wired.driver.tick();
    assert.equal(status, 'done');
  });
});
