// A step that chooses proposals: its cropper's out doc holds the proposals and no
// question, the engine builds the numbered question, and a person's answer, `1,3` or `none`, is
// recorded as the numbers accepted, with the batch going on to the step after. Through the schema,
// the settled attempt, the event, decide and `foedrum answer`; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { runCli } from '../../src/cli/run.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { learningListOutDocOf } from '../../src/engine/learning-list-doc.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { Event } from '../../src/schemas/events.ts';
import { type LearningProposal, MAX_PROPOSAL_LINE } from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { proposalOf } from '../helpers/learning-store.ts';
import { WHY } from '../helpers/rule-why.ts';

const recipes = ['nip', 'deep-brew', 'mash'];
const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proposal = (fields: Record<string, unknown> = {}) => ({
  id: 'poll-needs-a-deadline',
  kind: 'rule',
  text: 'A poll names its deadline',
  repo: 'brewery',
  scope: { globs: ['src/engine/**'] },
  ruleKind: 'semantic',
  recipe: 'nip',
  ...WHY,
  sources: [source],
  ...fields,
});
// A guidance change names the line of the recipe's guidance it changes, and none of a rule's fields.
const guidance = (fields: Record<string, unknown> = {}) => ({
  id: 'say-when-the-order-is-wide',
  kind: 'guidance',
  text: 'Choose deep-brew for an order that changes a public interface',
  scope: 'recipes',
  recipe: 'deep-brew',
  field: 'chooseWhen',
  sources: [source],
  ...fields,
});
const proposed: LearningProposal[] = [
  proposalOf('poll-needs-a-deadline', 'A poll names its deadline', [source], { recipe: 'nip' }),
  proposalOf(
    'say-when-the-order-is-wide',
    'Choose deep-brew for an order that changes a public interface',
    [source],
    { kind: 'guidance', recipe: 'deep-brew' },
  ),
  proposalOf('name-the-stub', 'A stub throws not implemented', [source], {
    recipe: 'nip',
    scope: { globs: ['test/**'] },
  }),
];
const listed = (proposals: unknown[]) => ({
  status: 'needs_input',
  summary: 'Three proposals to accept',
  proposals,
});
const ownQuestion = {
  q: 'Which proposals do you accept?',
  options: ['1', 'none'],
  recommended: 'none',
  whyBlocking: 'A person accepts what the Brewery learns',
};

describe('learningListOutDocOf: the out doc of a step that chooses proposals (ADR 0908a)', () => {
  const schema = () => learningListOutDocOf(recipes);

  it('reads proposals of both kinds, each with a recipe the Brewery has, and no question', () => {
    const read = schema().safeParse(listed([proposal(), guidance({ id: 'wide' })]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  it('reads blocked and failed of a cropper as for any brewer', () => {
    for (const doc of [
      { status: 'blocked', summary: 'No batch to learn from', blockerKind: 'environment' },
      { status: 'failed', summary: 'Could not read the batches' },
    ]) {
      assert.ok(schema().safeParse(doc).success, JSON.stringify(doc));
    }
  });

  const refused: [string, unknown, RegExp][] = [
    ['a question of its own', { ...listed([proposal()]), questions: [ownQuestion] }, /questions/],
    ['a text of two lines', listed([proposal({ text: 'A poll\nnames its deadline' })]), /one line/],
    [
      'a scope of two lines, in a guidance change',
      listed([guidance({ scope: 'src\nengine' })]),
      /one line/,
    ],
    [
      'a text past its limit',
      listed([proposal({ text: 'x'.repeat(MAX_PROPOSAL_LINE + 1) })]),
      new RegExp(String(MAX_PROPOSAL_LINE)),
    ],
    ['an id with a capital', listed([proposal({ id: 'Poll-Deadline' })]), /lower-case/],
    ['an id that climbs out of its folder', listed([proposal({ id: '../poll' })]), /lower-case/],
    ['an id with a slash', listed([proposal({ id: 'poll/deadline' })]), /lower-case/],
    ['a guidance recipe the Brewery lacks', listed([guidance({ recipe: 'stoutt' })]), /stoutt/],
    [
      'a guidance recipe that is a path',
      listed([guidance({ recipe: '../../outside' })]),
      /outside/,
    ],
    [
      'a proposal without its sources',
      listed([Object.fromEntries(Object.entries(proposal()).filter(([key]) => key !== 'sources'))]),
      /sources/,
    ],
  ];
  for (const [what, doc, reason] of refused) {
    it(`refuses ${what}, naming it`, () => {
      const read = schema().safeParse(doc);
      assert.equal(read.success, false);
      assert.match(JSON.stringify(read.error?.issues), reason);
    });
  }
});

describe("attemptLimits: a learning list's question (ADR 0908a)", () => {
  const cropper = (): BrewerFrontmatter => {
    const read = BrewerFrontmatter.safeParse({
      name: 'cropper',
      description: 'Proposes what the Brewery learned.',
      version: 1,
      inputs: [{ name: 'order', from: 'order' }],
      output: { doc: 'crop.md', schema: 'learningList' },
      produces: 'report',
      tools: { allow: ['read', 'search', 'find', 'edit(crop.md)'] },
      access: 'read',
      tree: 'task',
      deadline: '10m',
      maxAttempts: 2,
    });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    return read.data;
  };
  const ended = (frontmatter: Record<string, unknown>) =>
    settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc(frontmatter),
        denials: 0,
        deniedTools: [],
        turns: 3,
      },
      attemptLimits({ brewer: cropper(), choices: recipes }),
    );

  it('ends needing input with the question the engine builds from the proposals', () => {
    assert.deepEqual(ended(listed(proposed)), {
      kind: 'needs_input',
      questions: [learningQuestion(proposed)],
    });
  });

  it('fails a doc with a question of its own and no proposals retryably, naming the out doc', () => {
    // Valid for any brewer's contract: only a learning list's schema refuses it.
    const ending = ended({
      status: 'needs_input',
      summary: 'Which proposals do you accept?',
      questions: [ownQuestion],
    });
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /^the out doc crop\.md is invalid: /);
  });
});

describe('batch.resumed: the numbers accepted (ADR 0908a)', () => {
  const answered = eventBuilders['batch.resumed']({ action: 'answer' });
  const read = (fields: Record<string, unknown>) => Event.safeParse({ ...answered, ...fields });

  it('records the numbers an answer accepted, none as an empty list', () => {
    for (const accepted of [[1, 3], []]) {
      const result = read({ accepted });
      assert.ok(
        result.success,
        `${JSON.stringify(accepted)}: ${JSON.stringify(result.error?.issues)}`,
      );
    }
  });

  it('refuses accepted numbers on anything but an answer, naming why', () => {
    const result = Event.safeParse({
      ...eventBuilders['batch.resumed']({ action: 'retry' }),
      accepted: [1],
    });
    assert.equal(result.success, false);
    assert.match(JSON.stringify(result.error?.issues), /Only an answer takes accepted/);
  });

  it('refuses a number that is not a place in a list, at its place in the event', () => {
    const result = read({ accepted: [0] });
    assert.equal(result.success, false);
    const paths = (result.error?.issues ?? []).map(({ path }) => path.join('.'));
    assert.ok(paths.includes('accepted.0'), paths.join(', '));
  });
});

/** The events of batch `batchId` of issue 100 Stuck at its first step, `stepId` of `recipe`, on `question`. */
const stuckAt = (
  recipe: string,
  stepId: string,
  question: Partial<Question>,
  batchId = 'b1',
): Event[] => {
  const at = '2026-10-15T12:00:00.000Z';
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 100 }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId, stepId, attempt: 1, deadlineAt: at }),
    eventBuilders['step.started']({ batchId, stepId, attempt: 1, at }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'needs_input', stepId, questions: [{ ...ownQuestion, ...question }] },
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: '2026-10-17T12:00:00.000Z',
      at,
    }),
  ];
};
const learning = (batchId = 'b1'): Event[] =>
  stuckAt('learn', 'crop', learningQuestion(proposed), batchId);
const learnRecipes = fakeRecipes({
  learn: fakeRecipe({ steps: ['crop', 'act'], proposes: ['crop'], pullRequests: [] }),
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
});

/** What an event holds beyond its type's fields as the schema has them. */
const acceptedOf = (events: readonly Event[]): unknown => {
  const resumed = events.find((event) => event.type === 'batch.resumed');
  return resumed !== undefined && 'accepted' in resumed ? resumed.accepted : undefined;
};
const scheduledOf = (events: readonly Event[]): string[] =>
  events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );

describe('decide answer: the answer to a step that chooses proposals (ADR 0908a)', () => {
  const context: Context = {
    now: new Date('2026-10-15T12:00:00.000Z'),
    reminderMs: 48 * hour,
    routingMs: hour,
    recipes: learnRecipes,
  };
  const by = { by: 'octocat', via: 'comment' } as const;
  const answer = (text: string, q = learningQuestion(proposed).q): Command => ({
    kind: 'answer',
    batchId: 'b1',
    ...by,
    answers: [{ q, answer: text }],
  });
  const decided = (text: string) => {
    const decision = decide(fold(learning()), answer(text), context);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };

  it('records 1,3 as the numbers accepted, and goes on to the step after', () => {
    const events = decided('1,3');
    assert.deepEqual(acceptedOf(events), [1, 3]);
    assert.deepEqual(scheduledOf(events), ['act#1']);
  });

  it('records none as no number accepted, and goes on to the step after', () => {
    const events = decided('none');
    assert.deepEqual(acceptedOf(events), []);
    assert.deepEqual(scheduledOf(events), ['act#1']);
  });

  it('records one number as it is', () => {
    assert.deepEqual(acceptedOf(decided('2')), [2]);
  });

  it('records the answer as received at the step that asked', () => {
    const received = decided('1,3').find((event) => event.type === 'input.received');
    assert.ok(received?.type === 'input.received');
    assert.equal(received.stepId, 'crop');
    assert.deepEqual(received.answers, [{ q: learningQuestion(proposed).q, answer: '1,3' }]);
  });

  const refused: [string, string][] = [
    ['a number past the last proposal', '4'],
    ['a number given twice', '1,1'],
    ['a word', 'one'],
    ['a number in hexadecimal', '0x1'],
    ['a number with a leading zero', '01'],
  ];
  for (const [what, text] of refused) {
    it(`refuses ${what}, naming the answer, so the batch still asks`, () => {
      const decision = decide(fold(learning()), answer(text), context);
      assert.equal(decision.kind, 'refused', JSON.stringify(decision));
      assert.ok(
        decision.kind === 'refused' && decision.reason.includes(text),
        JSON.stringify(decision),
      );
    });
  }

  it('reads the numbers of a step that chooses proposals only: regression test', () => {
    // An ordinary question whose answer looks like numbers is an answer as ever: the step asks again.
    const ordinary = stuckAt('pint', 'plan', { q: 'Which endpoints stay?' });
    const decision = decide(
      fold(ordinary),
      {
        kind: 'answer',
        batchId: 'b1',
        ...by,
        answers: [{ q: 'Which endpoints stay?', answer: '1,3' }],
      },
      context,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const events = decision.kind === 'accepted' ? decision.events : [];
    assert.equal(acceptedOf(events), undefined);
    assert.deepEqual(scheduledOf(events), ['plan#2']);
  });
});

describe('foedrum answer: the numbers of a list of proposals (ADR 0908a)', () => {
  const seeded = () => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of learning('100-1')) tx.append(event);
    });
    return store;
  };
  const run = (store: ReturnType<typeof seeded>, argv: string[]) =>
    runCli(argv, storeCliContext(store, learnRecipes));

  it('records 1,3 as the numbers accepted, and schedules the step after', async () => {
    const store = seeded();
    try {
      const before = store.lastEventId();
      const result = await run(store, ['answer', '100', '1,3']);
      assert.equal(result.exitCode, 0, result.stderr);
      const events = store.eventsAfter(before).map(({ event }) => event);
      assert.deepEqual(acceptedOf(events), [1, 3]);
      assert.deepEqual(scheduledOf(events), ['act#1']);
    } finally {
      store.close();
    }
  });

  it('records none as no number accepted', async () => {
    const store = seeded();
    try {
      const before = store.lastEventId();
      const result = await run(store, ['answer', '100', 'none']);
      assert.equal(result.exitCode, 0, result.stderr);
      const events = store.eventsAfter(before).map(({ event }) => event);
      assert.deepEqual(acceptedOf(events), []);
    } finally {
      store.close();
    }
  });

  it('refuses a number past the last proposal, naming it, appending nothing', async () => {
    const store = seeded();
    try {
      const before = store.lastEventId();
      const result = await run(store, ['answer', '100', '7']);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /7/);
      assert.equal(store.lastEventId(), before);
    } finally {
      store.close();
    }
  });
});
