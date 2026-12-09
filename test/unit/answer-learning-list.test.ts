// A step that chooses proposals (ADR 0908a): its cropper's out doc holds the proposals and no
// question, the engine builds the numbered question, and a person's answer, `1,3` or `none`, is
// recorded as the numbers accepted, with the batch going on to the step after. Through the schema,
// the settled attempt, the event, decide and `foedrum answer`; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptLimits } from '../../src/brewers/attempt-plan.ts';
import { runCli } from '../../src/cli/run.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { Event } from '../../src/schemas/events.ts';
import {
  type LearningProposal,
  learningListOutDocOf,
  MAX_PROPOSAL_LINE,
} from '../../src/schemas/learning-list.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const recipes = ['nip', 'deep-brew', 'mash'];
// The Brewery's repositories, by owner/name: the targets a proposal may name besides the Brewery.
const repositories = ['acme/web', 'acme/api'];
const source = { batch: '908-1', step: 'taste', attempt: 1 };
const proposal = (fields: Record<string, unknown> = {}) => ({
  id: 'poll-needs-a-deadline',
  kind: 'rule',
  ruleKind: 'semantic',
  text: 'A poll names its deadline',
  scope: 'src/engine',
  recipe: 'nip',
  target: 'brewery',
  change: 'new',
  replaces: [],
  sources: [source],
  ...fields,
});
// A guidance proposal: the fields only a rule has are left out.
const guidance = (fields: Record<string, unknown> = {}) => {
  const { ruleKind: _, ...rest } = proposal({ kind: 'guidance', recipe: 'deep-brew', ...fields });
  return rest;
};
const omit = (fields: Record<string, unknown>, field: string) =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => key !== field));
const proposed: LearningProposal[] = [
  {
    id: 'poll-needs-a-deadline',
    kind: 'rule',
    ruleKind: 'semantic',
    text: 'A poll names its deadline',
    scope: 'src/engine',
    recipe: 'nip',
    target: 'brewery',
    change: 'new',
    replaces: [],
    sources: [source],
  },
  {
    id: 'say-when-the-order-is-wide',
    kind: 'guidance',
    text: 'Choose deep-brew for an order that changes a public interface',
    scope: 'recipes',
    recipe: 'deep-brew',
    target: 'brewery',
    change: 'new',
    replaces: [],
    sources: [source],
  },
  {
    id: 'name-the-stub',
    kind: 'rule',
    ruleKind: 'structural',
    text: 'A stub throws not implemented',
    scope: 'test',
    recipe: 'nip',
    target: 'brewery',
    change: 'new',
    replaces: [],
    sources: [source],
  },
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
  const schema = () => learningListOutDocOf(recipes, repositories);

  it('reads proposals of both kinds, each with a recipe the Brewery has, and no question', () => {
    const read = schema().safeParse(listed([proposal(), guidance({ id: 'wide' })]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  describe('where a proposal lands and what it changes', () => {
    const reads: [string, unknown][] = [
      ['a new rule for the Brewery', proposal()],
      ['a new rule for a listed repository', proposal({ target: 'acme/web' })],
      ['a structural rule', proposal({ ruleKind: 'structural' })],
      ['a rule with a lens and a language', proposal({ lens: 'security', language: 'typescript' })],
      ['a merge of one rule', proposal({ change: 'merge', replaces: ['old-rule'] })],
      ['a combine of two rules', proposal({ change: 'combine', replaces: ['old-a', 'old-b'] })],
      ['a combine of three rules', proposal({ change: 'combine', replaces: ['a', 'b', 'c'] })],
      ['a retire of one rule', proposal({ change: 'retire', replaces: ['old-rule'] })],
      ['a guidance change for a listed repository', guidance({ target: 'acme/api' })],
    ];
    for (const [what, one] of reads) {
      it(`reads ${what}`, () => {
        const read = schema().safeParse(listed([one]));
        assert.ok(read.success, JSON.stringify(read.error?.issues));
      });
    }

    it('reads the Brewery as a target when the Brewery lists no repository', () => {
      const read = learningListOutDocOf(recipes, []).safeParse(listed([proposal()]));
      assert.ok(read.success, JSON.stringify(read.error?.issues));
    });

    /** The paths of the issues a read of `doc` has, as dotted names. */
    const issuePaths = (given: ReturnType<typeof schema>, doc: unknown) => {
      const read = given.safeParse(doc);
      assert.equal(read.success, false);
      return (read.error?.issues ?? []).map(({ path }) => path.join('.'));
    };

    // Each is refused at the field named, not as an unknown key of the proposal.
    const refusedFields: [string, unknown, string, RegExp?][] = [
      ['a target that is not listed', proposal({ target: 'acme/ghost' }), 'target', /acme\/ghost/],
      [
        'a target that is not listed, though a repository of its owner is',
        proposal({ target: 'acme/web2' }),
        'target',
        /acme\/web2/,
      ],
      ['a target that is a path', proposal({ target: '../outside' }), 'target', /outside/],
      ['a target of a listed repository in capitals', proposal({ target: 'Acme/Web' }), 'target'],
      ['a change that is not one of the four', proposal({ change: 'rewrite' }), 'change'],
      ['a proposal without its change', omit(proposal(), 'change'), 'change'],
      ['a proposal without its target', omit(proposal(), 'target'), 'target'],
      ['a proposal without its replaces', omit(proposal(), 'replaces'), 'replaces'],
      [
        'a combine with one replaces',
        proposal({ change: 'combine', replaces: ['old-a'] }),
        'replaces',
      ],
      ['a combine with no replaces', proposal({ change: 'combine', replaces: [] }), 'replaces'],
      ['a merge with no replaces', proposal({ change: 'merge', replaces: [] }), 'replaces'],
      [
        'a merge with two replaces',
        proposal({ change: 'merge', replaces: ['old-a', 'old-b'] }),
        'replaces',
      ],
      ['a retire with no replaces', proposal({ change: 'retire', replaces: [] }), 'replaces'],
      [
        'a retire with two replaces',
        proposal({ change: 'retire', replaces: ['old-a', 'old-b'] }),
        'replaces',
      ],
      ['a new proposal that replaces a rule', proposal({ replaces: ['old-rule'] }), 'replaces'],
      [
        'a replaces id that climbs out of its folder',
        proposal({ change: 'merge', replaces: ['../old'] }),
        'replaces.0',
        /lower-case/,
      ],
      [
        'a replaces id of a combine that climbs out of its folder',
        proposal({ change: 'combine', replaces: ['old-a', '../../old-b'] }),
        'replaces.1',
        /lower-case/,
      ],
      [
        'a replaces id with a slash',
        proposal({ change: 'retire', replaces: ['acme/old'] }),
        'replaces.0',
        /lower-case/,
      ],
      [
        'a replaces id with a capital',
        proposal({ change: 'retire', replaces: ['Old'] }),
        'replaces.0',
        /lower-case/,
      ],
      [
        'a rule kind that is neither structural nor semantic',
        proposal({ ruleKind: 'syntactic' }),
        'ruleKind',
      ],
      ['a lens that climbs out of its folder', proposal({ lens: '../../outside' }), 'lens'],
      ['a language that is a path', proposal({ language: '../c' }), 'language'],
      ['a rule kind on a guidance proposal', { ...guidance(), ruleKind: 'semantic' }, 'ruleKind'],
      ['a lens on a guidance proposal', { ...guidance(), lens: 'security' }, 'lens'],
      ['a language on a guidance proposal', { ...guidance(), language: 'typescript' }, 'language'],
    ];
    for (const [what, one, field, reason] of refusedFields) {
      it(`refuses ${what}, naming the ${field}`, () => {
        const read = schema().safeParse(listed([one]));
        assert.equal(read.success, false);
        const at = `proposals.0.${field}`;
        const issues = (read.error?.issues ?? []).filter(({ path }) =>
          path.join('.').startsWith(at),
        );
        assert.ok(issues.length > 0, issuePaths(schema(), listed([one])).join(', '));
        if (reason !== undefined) assert.match(JSON.stringify(issues), reason);
      });
    }

    it('refuses a repository of the Brewery as a target when the Brewery lists none', () => {
      const paths = issuePaths(
        learningListOutDocOf(recipes, []),
        listed([proposal({ target: 'acme/web' })]),
      );
      assert.ok(paths.includes('proposals.0.target'), paths.join(', '));
    });

    it('names the place of the proposal that is refused, among proposals that are not', () => {
      const paths = issuePaths(
        schema(),
        listed([proposal(), proposal({ id: 'other', target: 'acme/ghost' })]),
      );
      assert.ok(paths.includes('proposals.1.target'), paths.join(', '));
      assert.ok(!paths.some((path) => path.startsWith('proposals.0')), paths.join(', '));
    });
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
    ['a scope of two lines', listed([proposal({ scope: 'src\nengine' })]), /one line/],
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
    ['a proposal without its sources', listed([omit(proposal(), 'sources')]), /sources/],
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
      tools: { allow: ['Read', 'Grep', 'Glob', 'Edit(crop.md)'] },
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
      attemptLimits(cropper(), undefined, false, undefined, recipes, undefined, repositories),
    );

  it('ends needing input with the question the engine builds from the proposals', () => {
    assert.deepEqual(ended(listed(proposed)), {
      kind: 'needs_input',
      questions: [learningQuestion(proposed)],
    });
  });

  it('shows where a valid proposal lands and what it changes in its option', () => {
    const merge = proposal({
      id: 'one-rule-for-deadlines',
      text: 'Wait with a deadline',
      target: 'acme/web',
      change: 'merge',
      replaces: ['poll-deadline'],
    });
    const ending = ended(listed([merge]));
    assert.ok(ending.kind === 'needs_input', JSON.stringify(ending));
    const option = ending.questions[0]?.options[0] ?? '';
    assert.ok(option.includes('acme/web') && option.includes('merge'), option);
  });

  it('fails a crop.md that names a target the Brewery does not list retryably, naming it', () => {
    const ending = ended(listed([proposal({ target: 'acme/ghost' })]));
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /^the out doc crop\.md is invalid: /);
    assert.match(ending.reason, /acme\/ghost/);
  });

  it('fails a combine of one replaces retryably, naming it', () => {
    const combine = (replaces: string[]) => proposal({ change: 'combine', replaces });
    // Two replaces is a combine; the one the proposal names is not.
    assert.equal(ended(listed([combine(['old-a', 'old-b'])])).kind, 'needs_input');
    const ending = ended(listed([combine(['old-a'])]));
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /replaces/);
  });

  it('fails a replaces id that climbs out of its folder retryably, naming it', () => {
    const merge = (replaces: string[]) => proposal({ change: 'merge', replaces });
    assert.equal(ended(listed([merge(['old'])])).kind, 'needs_input');
    const ending = ended(listed([merge(['../old'])]));
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /replaces/);
  });

  it('fails a rule field on a guidance proposal retryably, naming it', () => {
    assert.equal(ended(listed([guidance()])).kind, 'needs_input');
    const ending = ended(listed([{ ...guidance(), ruleKind: 'structural' }]));
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /ruleKind/);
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
