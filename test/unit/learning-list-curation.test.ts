// The three kinds of curation a learning list proposes beside rules and guidance changes:
// merging duplicate rules, combining similar ones and retiring one that no attempt was given or that
// every reviewer cut. A curation names the rules it is about and no recipe or sources; it has no proof
// run, so no count of batches holds it back until a person has left it out; a person decides it by its
// number in the same answer. Parsed out docs, the check, the question and the fold's facts; no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  checkProposals,
  type LessonFacts,
  learningQuestion,
} from '../../src/engine/learning-list.ts';
import { learningListOutDocOf } from '../../src/engine/learning-list-doc.ts';
import { lessonFactsOf } from '../../src/engine/learnings.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import {
  cropperPlans,
  cropRef,
  cropResumed,
  cropResumedRef,
  holding,
  movedSince,
} from '../helpers/cropper-clones.ts';
import { eventBuilders } from '../helpers/events.ts';
import { proposalOf as ruleOf } from '../helpers/learning-store.ts';
import { ordered } from '../helpers/lens-events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { ruleText } from '../helpers/rule-file.ts';
import { WHY } from '../helpers/rule-why.ts';

const at = '2026-10-15T12:00:00.000Z';
const cite = (batch: string) => ({ batch, step: 'taste', attempt: 1 });

/** A rule proposal that `batches` cite, as a cropper writes it. */
const rule = (id: string, batches: readonly string[] = ['b1']): LearningProposal =>
  ruleOf(id, `${id} text`, batches.map(cite), { recipe: 'nip' });

/**
 * A retire or a merge as a cropper writes it: its id, its text, the one line of text that is its
 * scope, its kind, the layer whose rules it is about and those rules. The engine's proposal type has
 * no curation kind until the change adds it.
 */
interface Curation {
  id: string;
  text: string;
  scope: string;
  kind: 'retire' | 'merge';
  repo: string;
  rules: string[];
}

/**
 * A combine writes a new rule from the rules it joins, so its scope is the object of a rule and it
 * names the kind of the rule; it is written to the layer it names.
 */
interface Combine {
  id: string;
  text: string;
  scope: { globs?: string[]; language?: string; lens?: string };
  ruleKind: 'structural' | 'semantic';
  kind: 'combine';
  repo: string;
  rules: string[];
  because: string;
}

// A curation names its rules and carries no recipe and no sources. Its text states the numbers, and
// holds no rule id, so an option that shows an id shows it from `rules`.
const retire = (fields: Partial<Curation> = {}): Curation => ({
  id: 'retire-old-poll-rule',
  kind: 'retire',
  text: 'No attempt was given it in 14 attempts of 6 batches',
  scope: 'every lens',
  repo: 'brewery',
  rules: ['old-poll-rule'],
  ...fields,
});
const merge = (fields: Partial<Curation> = {}): Curation => ({
  id: 'merge-the-stub-rules',
  kind: 'merge',
  text: 'Both say a stub throws not implemented, in the same words',
  scope: 'test',
  repo: 'brewery',
  rules: ['name-the-stub', 'stub-throws'],
  ...fields,
});
const combine = (fields: Partial<Combine> = {}): Combine => ({
  id: 'combine-the-deadline-rules',
  kind: 'combine',
  text: 'Both say a wait names its deadline, for a poll and for a retry',
  scope: { globs: ['src/**'], language: 'typescript' },
  ruleKind: 'semantic',
  repo: 'brewery',
  rules: ['poll-needs-a-deadline', 'retry-needs-a-deadline'],
  because: 'Two rules on one thing drift apart.',
  ...fields,
});

/** A curation in the type the engine takes, which is one of its kinds once the change is built. */
const proposalOf = (curation: Curation | Combine): LearningProposal =>
  curation as unknown as LearningProposal;

const listing = (proposals: unknown[]) => ({
  status: 'needs_input',
  summary: 'Proposals to accept',
  proposals,
});

describe('learningListOutDocOf: a curation in a learning list (ADR 1189)', () => {
  const schema = () => learningListOutDocOf(['nip']);

  for (const [kind, curation] of [
    ['retire', retire()],
    ['merge', merge()],
    ['combine', combine()],
  ] as const) {
    it(`reads a ${kind} proposal that names its rules and carries no recipe and no sources`, () => {
      const read = schema().safeParse(listing([curation]));
      assert.ok(read.success, JSON.stringify(read.error?.issues));
      assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
      assert.ok(read.data.questions[0]?.options[0]?.startsWith(`1. ${kind}: `), read.data.summary);
    });
  }

  it('numbers a curation among rules and guidance changes in one list, in the order it is written', () => {
    const read = schema().safeParse(listing([rule('a-rule'), retire(), merge(), combine()]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    const [question, ...more] = read.data.questions;
    assert.deepEqual(more, [], 'one question for the whole list');
    assert.deepEqual(
      question?.options.map((line) => line.split(':')[0]),
      ['1. rule', '2. retire', '3. merge', '4. combine', 'none'],
    );
  });

  it('refuses a merge that names one rule: a merge joins at least two, at its rules', () => {
    const read = schema().safeParse(listing([merge({ rules: ['name-the-stub'] })]));
    assert.equal(read.success, false);
    assert.ok(
      read.error?.issues.some(({ path }) => path.includes('rules')),
      JSON.stringify(read.error?.issues),
    );
  });

  it('refuses a combine that names one rule: a combine joins at least two, at its rules', () => {
    const read = schema().safeParse(listing([combine({ rules: ['poll-needs-a-deadline'] })]));
    assert.equal(read.success, false);
    assert.ok(
      read.error?.issues.some(({ path }) => path.includes('rules')),
      JSON.stringify(read.error?.issues),
    );
  });

  it('refuses a retire that names no rule, at its rules', () => {
    const read = schema().safeParse(listing([retire({ rules: [] })]));
    assert.equal(read.success, false);
    assert.ok(
      read.error?.issues.some(({ path }) => path.includes('rules')),
      JSON.stringify(read.error?.issues),
    );
  });

  it('reads a merge that names 20 rules and refuses one that names 21, at its rules', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, at) => `old-rule-${at + 1}`);
    assert.equal(schema().safeParse(listing([merge({ rules: ids(20) })])).success, true);
    const read = schema().safeParse(listing([merge({ rules: ids(21) })]));
    assert.equal(read.success, false);
    assert.ok(
      read.error?.issues.some(({ path }) => path.includes('rules')),
      JSON.stringify(read.error?.issues),
    );
  });

  it('refuses a curation that names a path as one of its rules: a rule is named by its id', () => {
    const read = schema().safeParse(listing([retire({ rules: ['../old-poll-rule'] })]));
    assert.equal(read.success, false);
    assert.ok(
      read.error?.issues.some(({ path }) => path.includes('rules')),
      JSON.stringify(read.error?.issues),
    );
  });

  /** The path of each issue that reading `proposal` as the one of a list raises. */
  const issuesOf = (proposal: unknown) =>
    schema()
      .safeParse(listing([proposal]))
      .error?.issues.map(({ path }) => path);
  const AT_BECAUSE = [['proposals', 0, 'because']];
  const bare = (proposal: object): object => {
    const { because: _, ...without } = proposal as { because?: string };
    return without;
  };

  it('the learning list refuses a proposed rule without because', () => {
    assert.deepEqual(issuesOf(bare(rule('a-rule'))), AT_BECAUSE);
  });

  it('refuses a combine without because, at its because', () => {
    assert.deepEqual(issuesOf(bare(combine())), AT_BECAUSE);
  });

  it('takes a because of one line up to 300 characters on a rule and a combine, and refuses a longer, a blank or a two-line one', () => {
    for (const proposal of [rule('a-rule'), combine()]) {
      assert.equal(issuesOf({ ...proposal, because: 'x'.repeat(300) }), undefined, proposal.kind);
      for (const because of ['x'.repeat(301), ' ', 'One line.\nAnd a second.']) {
        const paths = issuesOf({ ...proposal, because }) ?? [];
        assert.ok(paths.length > 0, `${proposal.kind}: ${JSON.stringify(because)} was taken`);
        for (const path of paths) assert.deepEqual([path], AT_BECAUSE);
      }
    }
  });

  it('still refuses a rule proposal that cites no source (regression test)', () => {
    const read = schema().safeParse(listing([{ ...rule('a-rule'), sources: [] }]));
    assert.equal(read.success, false);
    assert.ok(
      read.error?.issues.some(({ path }) => path.includes('sources')),
      JSON.stringify(read.error?.issues),
    );
  });
});

describe('learningListOutDocOf: a combine writes a new rule, so it names its scope and kind (ADR 1190a)', () => {
  const schema = () => learningListOutDocOf(['nip'], undefined, ['EdwinBekaert/foedrum']);
  /** The path of each issue that reading `proposal` as the one of a list raises. */
  const refusedAt = (proposal: unknown) => {
    const read = schema().safeParse(listing([proposal]));
    assert.equal(read.success, false, JSON.stringify(proposal));
    return read.error?.issues.map(({ path }) => path);
  };

  it('reads a combine whose scope has globs, a language and a lens, each alone or together', () => {
    const scopes = [
      { globs: ['src/**'] },
      { language: 'typescript' },
      { lens: 'diff/security' },
      { globs: ['src/**', 'test/**'], language: 'python', lens: 'security' },
    ];
    for (const scope of scopes) {
      const read = schema().safeParse(listing([combine({ scope })]));
      assert.ok(read.success, `${JSON.stringify(scope)}: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  it('reads a combine of either rule kind, and refuses another, at its ruleKind', () => {
    for (const ruleKind of ['structural', 'semantic'] as const) {
      const read = schema().safeParse(listing([combine({ ruleKind })]));
      assert.ok(read.success, `${ruleKind}: ${JSON.stringify(read.error?.issues)}`);
    }
    const syntactic = { ...combine(), ruleKind: 'syntactic' };
    assert.deepEqual(refusedAt(syntactic), [['proposals', 0, 'ruleKind']]);
  });

  it('refuses a combine that names no kind of rule, at its ruleKind', () => {
    const { ruleKind: _, ...without } = combine();
    assert.deepEqual(refusedAt(without), [['proposals', 0, 'ruleKind']]);
  });

  it('refuses a combine that names no scope, at its scope', () => {
    const { scope: _, ...without } = combine();
    assert.deepEqual(refusedAt(without), [['proposals', 0, 'scope']]);
  });

  it('refuses a combine whose scope is one line of text, at its scope', () => {
    assert.deepEqual(refusedAt({ ...combine(), scope: 'src' }), [['proposals', 0, 'scope']]);
  });

  it('refuses a combine whose lens is a path, at the lens of its scope', () => {
    const scope = { globs: ['src/**'], lens: '../../outside' };
    assert.deepEqual(refusedAt(combine({ scope })), [['proposals', 0, 'scope', 'lens']]);
  });

  it('reads a retire, a merge and a combine that name a repository the Brewery lists', () => {
    const repo = 'EdwinBekaert/foedrum';
    for (const curation of [retire({ repo }), merge({ repo }), combine({ repo })]) {
      const read = schema().safeParse(listing([curation]));
      assert.ok(read.success, `${curation.kind}: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  it('refuses a curation of a repository the Brewery does not list, at its repo', () => {
    for (const curation of [retire(), merge(), combine()]) {
      const unlisted = { ...curation, repo: 'acme/unknown' };
      assert.deepEqual(refusedAt(unlisted), [['proposals', 0, 'repo']], curation.kind);
    }
  });

  it('refuses a curation that names no layer, at its repo', () => {
    for (const curation of [retire(), merge(), combine()]) {
      const { repo: _, ...without } = curation;
      assert.deepEqual(refusedAt(without), [['proposals', 0, 'repo']], curation.kind);
    }
  });

  it('keeps the scope of a merge to one line of text, and refuses a scope object', () => {
    const scope = { globs: ['src/**'] };
    assert.deepEqual(refusedAt({ ...merge(), scope }), [['proposals', 0, 'scope']]);
  });

  it('keeps the scope of a retire to one line of text, and refuses a scope object', () => {
    const scope = { globs: ['src/**'] };
    assert.deepEqual(refusedAt({ ...retire(), scope }), [['proposals', 0, 'scope']]);
  });

  it('refuses a kind of rule on a merge, since only a combine writes a rule (regression test)', () => {
    assert.deepEqual(refusedAt({ ...merge(), ruleKind: 'semantic' }), [['proposals', 0]]);
  });
});

describe('learningQuestion: the option of a curation (ADR 1189)', () => {
  const curations = [retire(), merge(), combine()];
  const proposals = curations.map((curation) => proposalOf(curation));

  it('numbers each curation as one line that starts with its kind, then shows its text, its scope and every rule it is about', () => {
    const { options } = learningQuestion(proposals);
    assert.equal(options.length, proposals.length + 1);
    // The text of each holds none of its rules' ids, so an id on the line comes from its `rules`.
    const rulesOf = [
      ['old-poll-rule'],
      ['name-the-stub', 'stub-throws'],
      ['poll-needs-a-deadline', 'retry-needs-a-deadline'],
    ];
    // What each shows of its scope: the line of a retire and a merge, the parts of a combine's object.
    const scopeOf = [['every lens'], ['test'], ['globs src/**', 'language typescript']];
    for (const [at, kind] of ['retire', 'merge', 'combine'].entries()) {
      const line = options[at] ?? '';
      const curation = curations[at];
      assert.ok(line.startsWith(`${at + 1}. ${kind}: `), line);
      assert.doesNotMatch(line, /[\r\n]/);
      assert.ok(line.includes(curation?.text ?? 'no text'), line);
      for (const shown of scopeOf[at] ?? [])
        assert.ok(line.includes(shown), `${shown} in: ${line}`);
      for (const id of rulesOf[at] ?? []) assert.ok(line.includes(id), `${id} in: ${line}`);
    }
    assert.equal(options.at(-1), 'none');
  });

  it('shows the person the because of a rule and of a combine on their options', () => {
    const [first = '', second = ''] = learningQuestion([
      rule('a-rule'),
      proposalOf(combine()),
    ]).options;
    assert.ok(first.includes(`because: ${WHY.because}`), first);
    assert.ok(second.includes(`because: ${combine().because}`), second);
  });

  it('shows the scope of a combine as parts, never as the text of an object', () => {
    const lens = combine({ scope: { lens: 'diff/security' } });
    const everywhere = combine({ scope: {} });
    const [first = '', second = ''] = learningQuestion([
      proposalOf(lens),
      proposalOf(everywhere),
    ]).options;
    assert.ok(first.includes('lens diff/security'), first);
    assert.ok(second.includes('everywhere'), second);
    for (const line of [first, second]) assert.doesNotMatch(line, /\[object Object\]/);
  });

  it('shows in the option of each curation the layer whose rules it is about', () => {
    const { options } = learningQuestion([
      proposalOf(retire()),
      proposalOf(merge({ repo: 'acme/api' })),
      proposalOf(combine({ repo: 'acme/web' })),
    ]);
    for (const [at, repo] of ['brewery', 'acme/api', 'acme/web'].entries()) {
      assert.ok(options[at]?.includes(repo), `${repo} in: ${options[at]}`);
    }
  });

  it('keeps the kind, the text and the rules of a retire and a merge, and no sources, in the order of the options', () => {
    const { lessons } = learningQuestion([
      rule('a-rule'),
      proposalOf(retire()),
      proposalOf(merge()),
    ]);
    assert.deepEqual(lessons?.slice(1), [
      {
        id: 'retire-old-poll-rule',
        kind: 'retire',
        text: retire().text,
        repo: 'brewery',
        rules: ['old-poll-rule'],
      },
      {
        id: 'merge-the-stub-rules',
        kind: 'merge',
        text: merge().text,
        repo: 'brewery',
        rules: ['name-the-stub', 'stub-throws'],
      },
    ]);
  });

  it('keeps the kind, the text, the rules, the scope, the rule kind and the repository of a combine', () => {
    const { lessons } = learningQuestion([proposalOf(combine())]);
    assert.deepEqual(lessons, [
      {
        id: 'combine-the-deadline-rules',
        kind: 'combine',
        text: combine().text,
        repo: 'brewery',
        rules: ['poll-needs-a-deadline', 'retry-needs-a-deadline'],
        scope: { globs: ['src/**'], language: 'typescript' },
        ruleKind: 'semantic',
        because: combine().because,
      },
    ]);
  });

  it('keeps a rule beside the curations with its own text, recipe, place and sources', () => {
    const { lessons } = learningQuestion([rule('a-rule'), proposalOf(retire())]);
    assert.deepEqual(lessons?.slice(0, 1), [
      {
        id: 'a-rule',
        kind: 'rule',
        text: 'a-rule text',
        sources: [cite('b1')],
        repo: 'brewery',
        scope: { globs: ['src/engine/**'] },
        ruleKind: 'semantic',
        recipe: 'nip',
        ...WHY,
      },
    ]);
  });

  it('is a question a step may end with, as it is for rules', () => {
    const read = Question.safeParse(learningQuestion(proposals));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });
});

describe('checkProposals: a curation needs no batch that cites it (ADR 1189)', () => {
  const facts = (rejected: LessonFacts['rejected'] = []): LessonFacts => ({
    batches: ['b1', 'b2', 'b3', 'b4', 'b5'].map((id) => ({ id, signed: false })),
    rejected,
  });
  const keptIds = (curations: (Curation | Combine)[], given: LessonFacts, lessonRepeats: number) =>
    checkProposals(
      curations.map((curation) => proposalOf(curation)),
      given,
      lessonRepeats,
    ).kept.map(({ id }) => id);

  it('keeps a curation that cites nothing at a lessonRepeats of 2, and still refuses a rule one batch cites', () => {
    const result = checkProposals([rule('narrow'), proposalOf(retire())], facts(), 2);
    assert.deepEqual(
      result.kept.map(({ id }) => id),
      ['retire-old-poll-rule'],
    );
    assert.deepEqual(
      result.refused.map(({ id }) => id),
      ['narrow'],
    );
  });

  it('keeps each of the three kinds, in the order they were written', () => {
    assert.deepEqual(keptIds([merge(), retire(), combine()], facts(), 3), [
      'merge-the-stub-rules',
      'retire-old-poll-rule',
      'combine-the-deadline-rules',
    ]);
  });

  /** A curation the list of b2 left out, answered once `answeredAt` batches were in the store. */
  const leftOut = (answeredAt: number, id = 'retire-old-poll-rule') => [
    { id, batch: 'b2', answeredAt, sources: [] },
  ];

  it('holds a curation a person left out to the batches the store gained after that answer: two are enough at a lessonRepeats of 2', () => {
    assert.deepEqual(keptIds([retire()], facts(leftOut(3)), 2), ['retire-old-poll-rule']);
  });

  it('refuses a curation a person left out when only one batch came after that answer, saying how many count', () => {
    const result = checkProposals([proposalOf(retire())], facts(leftOut(4)), 2);
    assert.deepEqual(result.kept, []);
    assert.deepEqual(
      result.refused.map(({ id }) => id),
      ['retire-old-poll-rule'],
    );
    assert.notEqual(result.refused[0]?.why, '');
  });

  it('counts the batch just after the answer for one and the batches before it for nothing, as for a rule', () => {
    assert.deepEqual(keptIds([retire()], facts(leftOut(4)), 1), ['retire-old-poll-rule']);
    assert.deepEqual(keptIds([retire()], facts(leftOut(5)), 1), []);
  });

  it('leaves a curation alone when the one a person left out has another id', () => {
    assert.deepEqual(keptIds([retire()], facts(leftOut(5, 'retire-another-rule')), 2), [
      'retire-old-poll-rule',
    ]);
  });
});

describe('lessonFactsOf: a person decides a curation by its number in the same answer (ADR 1189)', () => {
  /** Batch `batchId`'s crop step asked `question`, and a person accepted `numbers`. */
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

  const question = learningQuestion([rule('a-rule'), proposalOf(retire()), proposalOf(merge())]);
  const left = (numbers: number[]) =>
    lessonFactsOf(
      fold([
        ...ordered('b1', 1, 'pint'),
        ...ordered('b2', 2, 'pint'),
        ...answered('b2', question, numbers),
      ]),
    ).rejected;

  it('lists a curation the answer left out, with no sources, as it lists a rule', () => {
    assert.deepEqual(left([1]), [
      { id: 'retire-old-poll-rule', batch: 'b2', answeredAt: 2, sources: [] },
      { id: 'merge-the-stub-rules', batch: 'b2', answeredAt: 2, sources: [] },
    ]);
  });

  it('lists no curation the answer accepted by its number, beside a rule and a curation it left out', () => {
    assert.deepEqual(left([2]), [
      { id: 'a-rule', batch: 'b2', answeredAt: 2, sources: [cite('b1')] },
      { id: 'merge-the-stub-rules', batch: 'b2', answeredAt: 2, sources: [] },
    ]);
  });

  it('lists every proposal, curation included, when the answer is none', () => {
    assert.deepEqual(left([]), [
      { id: 'a-rule', batch: 'b2', answeredAt: 2, sources: [cite('b1')] },
      { id: 'retire-old-poll-rule', batch: 'b2', answeredAt: 2, sources: [] },
      { id: 'merge-the-stub-rules', batch: 'b2', answeredAt: 2, sources: [] },
    ]);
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

describe('createAttemptPlans: a curation in a list held to lessonRepeats (ADR 1189)', () => {
  const loaded = croppingBrewery('pale', 'nip');
  const ref = { batchId: '12-1', stepId: 'crop', attempt: 1 };
  const events: Event[] = [
    ...['e1', 'e2'].flatMap((batchId, issue) => ordered(batchId, issue + 1, 'nip')),
    ...ordered('12-1', 12, 'pale'),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    ...['e1', 'e2'].map((batchId) =>
      eventBuilders['step.scheduled']({ batchId, stepId: 'taste', attempt: 1, deadlineAt: at }),
    ),
  ];

  const schema = () =>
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
      lessonRepeats: 2,
      // The Brewery holds the rules the curations here are about.
      houseYeast: {
        files: ['old-poll-rule', 'name-the-stub', 'stub-throws'].map((id) => ({
          path: `house-yeast/${id}.md`,
          text: ruleText(id, `${id} body`),
        })),
        keptIn: () => 'repo',
      },
    }).limits(ref).outDoc.schema;

  it('offers a curation that no batch cites, and leaves out the rule one batch cites', () => {
    const read = schema().safeParse(listing([rule('narrow', ['e1']), retire()]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    const [question] = read.data.questions;
    assert.ok(question?.options[0]?.startsWith('1. retire: '), question?.options[0]);
    assert.deepEqual(question?.lessons, [
      {
        id: 'retire-old-poll-rule',
        kind: 'retire',
        text: retire().text,
        repo: 'brewery',
        rules: ['old-poll-rule'],
      },
    ]);
    assert.match(question?.whyBlocking ?? '', /1 of 2 proposals left out: narrow \(/);
  });

  it('asks the question of a list that holds only a curation, and does not end it done', () => {
    const read = schema().safeParse(listing([merge()]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.equal(read.data.status, 'needs_input');
  });
});

describe('createAttemptPlans: a curation is about rules of the one layer it names (ADR 1189)', () => {
  const named = (ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, ruleText(id, `${id} body`)]));

  interface Reading {
    /** `moved`: its base gained a commit without the held rule after the cropper's checkout. */
    web?: 'held' | 'moved' | 'unreadable';
    /** Read the second attempt, in plans that never planned the first, as after a restart. */
    resumed?: boolean;
  }

  /** The crop attempt's out doc with `curation` as its one proposal, read after its plan. */
  const readAfterPlan = async (curation: Curation, { web = 'held', resumed }: Reading = {}) => {
    const webClones = {
      held: holding(named(['form-rule'])),
      moved: movedSince(named(['form-rule']), named(['later-rule'])),
      unreadable: 'unreadable' as const,
    };
    const plans = cropperPlans({
      files: [{ path: 'house-yeast/brew-rule.md', text: ruleText('brew-rule', 'brew body') }],
      clones: {
        'acme/api': holding(named(['own-rule', 'other-rule'])),
        'acme/web': webClones[web],
      },
      ...(resumed ? { events: cropResumed() } : {}),
    });
    const ref = resumed ? cropResumedRef : cropRef;
    const limits = plans.limits(ref);
    const plan = await plans.plan({ ref, limits });
    assert.equal(plan.call.session.kind === 'resume', resumed === true);
    return limits.outDoc.schema.safeParse(listing([curation]));
  };

  /** What the reading says of `curation`, which it must not offer to a person. */
  const refusalOf = async (curation: Curation, reading?: Reading): Promise<string> => {
    const read = await readAfterPlan(curation, reading);
    if (!read.success) return read.error.issues.map(({ message }) => message).join('\n');
    const doc = read.data;
    if (doc.status !== 'needs_input') return doc.summary;
    const [question] = doc.questions;
    assert.ok(!question?.lessons?.some(({ id }) => id === curation.id), question?.options[0]);
    return question?.whyBlocking ?? '';
  };

  it('offers a merge of rules the layer it names holds', async () => {
    const curation = merge({ repo: 'acme/api', rules: ['own-rule', 'other-rule'] });
    const read = await readAfterPlan(curation);
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    assert.deepEqual(read.data.questions[0]?.lessons, [
      {
        id: curation.id,
        kind: 'merge',
        text: curation.text,
        repo: 'acme/api',
        rules: ['own-rule', 'other-rule'],
      },
    ]);
  });

  it("refuses a merge that mixes a repository's rule with one of the Brewery, naming that one", async () => {
    const curation = merge({ repo: 'acme/api', rules: ['own-rule', 'brew-rule'] });
    assert.match(await refusalOf(curation), /brew-rule/);
  });

  it('refuses a retire of the Brewery layer that names a rule only a repository holds', async () => {
    const curation = retire({ repo: 'brewery', rules: ['own-rule'] });
    assert.match(await refusalOf(curation), /own-rule/);
  });

  it('refuses a curation of a repository whose rules the input left out', async () => {
    const curation = retire({ repo: 'acme/web', rules: ['form-rule'] });
    assert.match(await refusalOf(curation, { web: 'unreadable' }), /acme\/web|form-rule/);
  });

  it("offers a retire of a repository's rule in a resumed attempt, which reads no inputs", async () => {
    const curation = retire({ repo: 'acme/web', rules: ['form-rule'] });
    const read = await readAfterPlan(curation, { resumed: true });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    assert.deepEqual(read.data.questions[0]?.lessons, [
      {
        id: curation.id,
        kind: 'retire',
        text: curation.text,
        repo: 'acme/web',
        rules: ['form-rule'],
      },
    ]);
  });

  it("holds a resumed attempt's curation to the rules at its checkout's commit, though the base has moved", async () => {
    const curation = retire({ repo: 'acme/web', rules: ['form-rule'] });
    const read = await readAfterPlan(curation, { web: 'moved', resumed: true });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    assert.deepEqual(
      read.data.questions[0]?.lessons?.map(({ id }) => id),
      [curation.id],
    );
  });

  it('refuses in a resumed attempt a retire of a rule the layer it names lacks, naming it', async () => {
    const curation = retire({ repo: 'acme/web', rules: ['own-rule'] });
    assert.match(await refusalOf(curation, { resumed: true }), /own-rule/);
  });
});
