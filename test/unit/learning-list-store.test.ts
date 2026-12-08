// What a learning list keeps in the store and what it is held to (ADR 0908e): the question keeps each
// proposal's id and sources and says how many the check left out, the fold's facts hold the batches,
// their signs and the proposals a person left out, and an attempt plan holds a list's proposals to
// `lessonRepeats`. Folded events and parsed out docs; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { lessonFactsOf } from '../../src/engine/learnings.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const at = '2026-10-15T12:00:00.000Z';
const cite = (batch: string, attempt = 1) => ({ batch, step: 'taste', attempt });

const proposal = (id: string, batches: readonly string[]): LearningProposal => ({
  id,
  kind: 'rule',
  text: `${id} text`,
  scope: 'src',
  recipe: 'stout',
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

  it('lists each proposal an answered list offered and its answer left out, with the list its batch', () => {
    const { rejected } = lessonFactsOf(fold(events));
    assert.deepEqual(rejected, [
      { id: 'first', batch: 'b2', sources: [cite('b1')] },
      { id: 'third', batch: 'b2', sources: [cite('b3')] },
    ]);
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

describe('createAttemptPlans: a learning list held to lessonRepeats (ADR 0908e)', () => {
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [brewerStep('crop', 'cropper', { chooses: 'proposals' })]),
      },
      { path: 'recipes/stout.jsonc', text: recipeText('stout', [brewerStep(undefined, 'brewer')]) },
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

  const ref = { batchId: '12-1', stepId: 'crop', attempt: 1 };
  const events: Event[] = [
    ...['e1', 'e2'].flatMap((batchId, issue) => [
      eventBuilders['batch.ordered']({ batchId, order: { issue: issue + 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
    ]),
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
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

  it('offers every proposal when no lessonRepeats is given', () => {
    const read = schemaWith().safeParse(listing([wide, narrow]));
    assert.ok(read.success && read.data.status === 'needs_input', JSON.stringify(read));
    assert.equal(read.data.questions[0]?.lessons?.length, 2);
  });
});
