// What a learning list keeps in the store and what it is held to: the question
// keeps each proposal whole, by its kind, and says how many the check left out, the fold's facts hold the batches,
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
import { learningListOutDocOf } from '../../src/engine/learning-list-doc.ts';
import { lessonFactsOf } from '../../src/engine/learnings.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { Lesson, MOST_SOURCES } from '../../src/schemas/lesson.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { citedBy, proposalOf } from '../helpers/learning-store.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { WHY } from '../helpers/rule-why.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const at = '2026-10-15T12:00:00.000Z';
const cite = (batch: string, attempt = 1) => ({ batch, step: 'taste', attempt });

const proposal = (
  id: string,
  batches: readonly string[],
  more: Record<string, unknown> = {},
): LearningProposal =>
  proposalOf(
    id,
    `${id} text`,
    batches.map((batch) => cite(batch)),
    more,
  );

describe('learningQuestion: what the store keeps of a list (ADR 0908e)', () => {
  const proposals = [proposal('wide', ['b1', 'b2']), proposal('deep', ['b3'])];

  it('keeps the id and the sources of each proposal, in the order of its options', () => {
    const { lessons } = learningQuestion(proposals);
    assert.deepEqual(citedBy(lessons), [
      { id: 'wide', sources: [cite('b1'), cite('b2')] },
      { id: 'deep', sources: [cite('b3')] },
    ]);
  });

  it('keeps the repository, the scope and the kind of a rule, beside its id and sources', () => {
    const scoped = proposal('scoped', ['b1'], {
      repo: 'EdwinBekaert/foedrum',
      scope: { globs: ['src/**', 'test/**'], language: 'typescript', lens: 'diff/security' },
      ruleKind: 'structural',
    });
    const [lesson] = learningQuestion([scoped]).lessons ?? [];
    assert.deepEqual(lesson, {
      id: 'scoped',
      kind: 'rule',
      text: 'scoped text',
      sources: [cite('b1')],
      repo: 'EdwinBekaert/foedrum',
      scope: { globs: ['src/**', 'test/**'], language: 'typescript', lens: 'diff/security' },
      ruleKind: 'structural',
      recipe: 'stout',
      ...WHY,
    });
  });

  it('keeps each rule with its own repository, scope and kind, in the order of its options', () => {
    const brewery = proposal('own', ['b1'], { ruleKind: 'semantic' });
    const repository = proposal('theirs', ['b2'], {
      repo: 'EdwinBekaert/foedrum',
      scope: { language: 'python' },
      ruleKind: 'structural',
    });
    assert.deepEqual(learningQuestion([brewery, repository]).lessons, [
      {
        id: 'own',
        kind: 'rule',
        text: 'own text',
        sources: [cite('b1')],
        repo: 'brewery',
        scope: { globs: ['src/engine/**'] },
        ruleKind: 'semantic',
        recipe: 'stout',
        ...WHY,
      },
      {
        id: 'theirs',
        kind: 'rule',
        text: 'theirs text',
        sources: [cite('b2')],
        repo: 'EdwinBekaert/foedrum',
        scope: { language: 'python' },
        ruleKind: 'structural',
        recipe: 'stout',
        ...WHY,
      },
    ]);
  });

  it('keeps the text, the recipe and the guidance line of a guidance change, and no repository, scope or rule kind', () => {
    const changed = proposal('say-it', ['b3'], {
      kind: 'guidance',
      recipe: 'deep-brew',
      field: 'notWhen',
    });
    const [lesson] = learningQuestion([changed]).lessons ?? [];
    assert.deepEqual(lesson, {
      id: 'say-it',
      kind: 'guidance',
      text: 'say-it text',
      sources: [cite('b3')],
      recipe: 'deep-brew',
      field: 'notWhen',
    });
  });

  it('keeps the kind, the text and the rules of a curation, and no sources', () => {
    const curation = {
      id: 'retire-old-rule',
      kind: 'retire',
      text: 'No attempt was given it',
      scope: 'every lens',
      repo: 'brewery',
      rules: ['old-rule'],
    } as unknown as LearningProposal;
    assert.deepEqual(learningQuestion([curation]).lessons, [
      {
        id: 'retire-old-rule',
        kind: 'retire',
        text: 'No attempt was given it',
        repo: 'brewery',
        rules: ['old-rule'],
      },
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
    const schema = learningListOutDocOf(['stout']);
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
    const lesson = (count: number) => ({
      id: 'wide',
      kind: 'rule',
      text: 'wide text',
      sources: many(count),
      repo: 'brewery',
      scope: { globs: ['src/**'] },
      ruleKind: 'semantic',
      recipe: 'stout',
      ...WHY,
    });
    assert.equal(Lesson.safeParse(lesson(MOST_SOURCES)).success, true);
    const refused = Lesson.safeParse(lesson(MOST_SOURCES + 1));
    assert.deepEqual(
      refused.error?.issues.map(({ path }) => path),
      [['sources']],
    );
  });
});

describe('learningListOutDocOf: where a rule is written, and how (ADR 1190a)', () => {
  const repositories = ['EdwinBekaert/foedrum', 'EdwinBekaert/other'];
  const schema = () => learningListOutDocOf(['stout'], undefined, repositories);
  const listing = (proposals: unknown[]) => ({
    status: 'needs_input',
    summary: 'Proposals to accept',
    proposals,
  });
  const rule = (fields: Record<string, unknown> = {}) => proposal('wide', ['b1'], fields);
  /** The path of each issue that reading `proposals` raises. */
  const refusedAt = (proposals: unknown[], parse = schema()) => {
    const read = parse.safeParse(listing(proposals));
    assert.equal(read.success, false, JSON.stringify(proposals));
    return read.error?.issues.map(({ path }) => path);
  };

  it('reads a rule of the Brewery and a rule of each repository the Brewery has', () => {
    for (const repo of ['brewery', ...repositories]) {
      const read = schema().safeParse(listing([rule({ repo })]));
      assert.ok(read.success, `${repo}: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  const notRepositories = [
    ['a repository the Brewery does not have', 'EdwinBekaert/unknown'],
    ['a name that starts like a repository the Brewery has', 'EdwinBekaert/foedrum-evil'],
    ['a repository followed by a path out of it', 'EdwinBekaert/foedrum/../../outside'],
    ['a repository followed by a line break', 'EdwinBekaert/foedrum\nbrewery'],
    ['a name without its owner', 'foedrum'],
    ['brewery in capitals', 'BREWERY'],
    ['a path', '../../outside'],
    ['an empty text', ''],
  ] as const;
  for (const [what, repo] of notRepositories) {
    it(`refuses ${what} as the repository of a rule, at its repo`, () => {
      assert.deepEqual(refusedAt([rule({ repo })]), [['proposals', 0, 'repo']]);
    });
  }

  it('names the repositories the Brewery has when it refuses one', () => {
    const read = schema().safeParse(listing([rule({ repo: 'EdwinBekaert/unknown' })]));
    const message = read.error?.issues.map(({ message: said }) => said).join('\n') ?? '';
    for (const named of ['brewery', ...repositories, 'EdwinBekaert/unknown']) {
      assert.ok(message.includes(named), `${named} in: ${message}`);
    }
  });

  it('takes only brewery as a repository when the Brewery has none', () => {
    const bare = learningListOutDocOf(['stout']);
    assert.equal(bare.safeParse(listing([rule({ repo: 'brewery' })])).success, true);
    assert.deepEqual(refusedAt([rule({ repo: 'EdwinBekaert/foedrum' })], bare), [
      ['proposals', 0, 'repo'],
    ]);
  });

  it('refuses a rule that names no repository, no scope or no kind, at the field it lacks', () => {
    for (const field of ['repo', 'scope', 'ruleKind']) {
      const { [field]: _, ...without } = rule() as unknown as Record<string, unknown>;
      assert.deepEqual(refusedAt([without]), [['proposals', 0, field]], field);
    }
  });

  it('reads a rule of either kind, and refuses another, at its ruleKind', () => {
    for (const ruleKind of ['structural', 'semantic']) {
      const read = schema().safeParse(listing([rule({ ruleKind })]));
      assert.ok(read.success, `${ruleKind}: ${JSON.stringify(read.error?.issues)}`);
    }
    assert.deepEqual(refusedAt([rule({ ruleKind: 'syntactic' })]), [['proposals', 0, 'ruleKind']]);
  });

  it('reads a scope of globs, a language and a lens, each alone or together', () => {
    const scopes = [
      { globs: ['src/**'] },
      { language: 'typescript' },
      { lens: 'security' },
      { lens: 'diff/security' },
      { globs: ['src/**', 'test/**'], language: 'c++', lens: 'plan/design' },
      { globs: ['x'.repeat(300)] },
    ];
    for (const scope of scopes) {
      const read = schema().safeParse(listing([rule({ scope })]));
      assert.ok(read.success, `${JSON.stringify(scope)}: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  const notScopes: [string, unknown, (string | number)[]][] = [
    ['the one line of text a rule had', 'src/engine', []],
    ['a scope with a key of its own', { globs: ['src/**'], repo: 'brewery' }, []],
    ['a list of no glob', { globs: [] }, ['globs']],
    ['a glob of two lines', { globs: ['src/**\nbrewery'] }, ['globs', 0]],
    ['a glob past 300 characters', { globs: ['x'.repeat(301)] }, ['globs', 0]],
    ['an empty glob', { globs: [''] }, ['globs', 0]],
    ['a language in capitals', { language: 'TypeScript' }, ['language']],
    ['a language of two words', { language: 'type script' }, ['language']],
    ['a lens that is a path', { lens: '../../outside' }, ['lens']],
    ['a lens of a third folder', { lens: 'other/security' }, ['lens']],
  ];
  for (const [what, scope, inside] of notScopes) {
    it(`refuses ${what} as the scope of a rule, at the part it is`, () => {
      assert.deepEqual(refusedAt([rule({ scope })]), [['proposals', 0, 'scope', ...inside]]);
    });
  }

  it('reads a guidance change to each of the three lines of a recipe, and refuses another, at its field', () => {
    const change = (field: string) => proposal('say-it', ['b1'], { kind: 'guidance', field });
    for (const field of ['chooseWhen', 'notWhen', 'bestUsed']) {
      const read = schema().safeParse(listing([change(field)]));
      assert.ok(read.success, `${field}: ${JSON.stringify(read.error?.issues)}`);
    }
    assert.deepEqual(refusedAt([change('description')]), [['proposals', 0, 'field']]);
  });

  it('refuses a guidance change that names no line of the guidance, at its field', () => {
    const { field: _, ...without } = proposal('say-it', ['b1'], {
      kind: 'guidance',
    }) as unknown as Record<string, unknown>;
    assert.deepEqual(refusedAt([without]), [['proposals', 0, 'field']]);
  });

  it('keeps the scope text of a guidance change to one line of at most 300 characters', () => {
    const change = (scope: string) => proposal('say-it', ['b1'], { kind: 'guidance', scope });
    assert.equal(schema().safeParse(listing([change('S'.repeat(300))])).success, true);
    assert.deepEqual(refusedAt([change('S'.repeat(301))]), [['proposals', 0, 'scope']]);
  });
});

describe('Lesson: each kind of proposal as the store keeps it (ADR 1190a)', () => {
  const stored = {
    id: 'wide',
    kind: 'rule',
    text: 'wide text',
    sources: [cite('b1')],
    repo: 'EdwinBekaert/foedrum',
    scope: { globs: ['src/**'], language: 'typescript', lens: 'diff/security' },
    ruleKind: 'structural',
    recipe: 'stout',
    ...WHY,
  };
  const guidance = {
    id: 'say-it',
    kind: 'guidance',
    text: 'say-it text',
    sources: [cite('b3')],
    recipe: 'deep-brew',
    field: 'bestUsed',
  };
  const retire = {
    id: 'retire-old-rule',
    kind: 'retire',
    text: 'No attempt was given it',
    repo: 'brewery',
    rules: ['old-rule'],
  };
  const combine = {
    id: 'combine-the-rules',
    kind: 'combine',
    text: 'Both say a wait names its deadline',
    repo: 'EdwinBekaert/foedrum',
    rules: ['poll-needs-a-deadline', 'retry-needs-a-deadline'],
    scope: { globs: ['src/**'], language: 'typescript' },
    ruleKind: 'semantic',
    ...WHY,
  };
  const refusedAt = (lesson: unknown) =>
    Lesson.safeParse(lesson).error?.issues.map(({ path }) => path);
  /** `lesson` as it stands is taken, so a refusal of it with one more part is for that part. */
  const taken = (lesson: unknown) => {
    const read = Lesson.safeParse(lesson);
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  };

  it('takes a rule with its repository, scope and kind, as a rule of the Brewery or of a repository', () => {
    assert.equal(Lesson.safeParse(stored).success, true);
    assert.equal(Lesson.safeParse({ ...stored, repo: 'brewery' }).success, true);
    assert.equal(Lesson.safeParse({ ...stored, scope: { language: 'rust' } }).success, true);
  });

  it('takes a guidance change with its recipe and the line it changes', () => {
    const read = Lesson.safeParse(guidance);
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  it('takes a retire, a merge and a combine with the rules they are about', () => {
    for (const lesson of [retire, { ...retire, kind: 'merge' }, combine]) {
      const read = Lesson.safeParse(lesson);
      assert.ok(read.success, `${lesson.kind}: ${JSON.stringify(read.error?.issues)}`);
    }
  });

  it('refuses a lesson that names no kind, or a kind there is none of, at its kind', () => {
    const { kind: _, ...without } = stored;
    assert.deepEqual(refusedAt(without), [['kind']]);
    assert.deepEqual(refusedAt({ ...stored, kind: 'guess' }), [['kind']]);
  });

  it('refuses a rule that lacks a field of its own, at that field', () => {
    for (const field of ['text', 'repo', 'scope', 'ruleKind', 'recipe', 'sources']) {
      const { [field]: _, ...without } = stored as Record<string, unknown>;
      assert.deepEqual(refusedAt(without), [[field]], field);
    }
  });

  it('refuses a stored rule and a stored combine that do not say why the rule exists, at because', () => {
    for (const lesson of [stored, combine]) {
      const { because: _, ...without } = lesson;
      assert.deepEqual(refusedAt(without), [['because']], lesson.kind);
    }
  });

  it('refuses a guidance change that lacks its text, its recipe or its line, at that field', () => {
    for (const field of ['text', 'recipe', 'field', 'sources']) {
      const { [field]: _, ...without } = guidance as Record<string, unknown>;
      assert.deepEqual(refusedAt(without), [[field]], field);
    }
  });

  it('refuses a curation that lacks its text, its rules or its layer, at that field', () => {
    for (const field of ['text', 'rules', 'repo']) {
      const { [field]: _, ...without } = retire as Record<string, unknown>;
      assert.deepEqual(refusedAt(without), [[field]], field);
    }
  });

  it('refuses a combine that lacks its scope or its rule kind, at that field', () => {
    for (const field of ['scope', 'ruleKind', 'repo']) {
      const { [field]: _, ...without } = combine as Record<string, unknown>;
      assert.deepEqual(refusedAt(without), [[field]], field);
    }
  });

  it("refuses a curation's repo that is neither brewery nor owner/name, at its repo", () => {
    for (const lesson of [retire, combine]) {
      for (const repo of ['../outside', 'foedrum', 'EdwinBekaert/..', '']) {
        assert.deepEqual(refusedAt({ ...lesson, repo }), [['repo']], `${lesson.kind} ${repo}`);
      }
    }
  });

  it('refuses a retire that keeps sources or a scope: only a rule or a combine has them', () => {
    taken(retire);
    for (const more of [{ sources: [cite('b1')] }, { scope: {} }]) {
      assert.deepEqual(refusedAt({ ...retire, ...more }), [[]], Object.keys(more).join());
    }
  });

  it('refuses a guidance change that keeps a repository, a scope or a rule kind', () => {
    taken(guidance);
    for (const more of [{ repo: 'brewery' }, { scope: {} }, { ruleKind: 'semantic' }]) {
      assert.deepEqual(refusedAt({ ...guidance, ...more }), [[]], Object.keys(more).join());
    }
  });

  it('refuses a combine whose rule kind is neither structural nor semantic, at its ruleKind', () => {
    taken(combine);
    assert.deepEqual(refusedAt({ ...combine, ruleKind: 'syntactic' }), [['ruleKind']]);
  });

  it('refuses a combine whose lens is a path, at the lens of its scope', () => {
    taken(combine);
    assert.deepEqual(refusedAt({ ...combine, scope: { lens: '../outside' } }), [['scope', 'lens']]);
  });

  it('refuses a repository that is neither brewery nor owner/name, at its repo', () => {
    for (const repo of ['../outside', 'foedrum', 'EdwinBekaert/..', '']) {
      assert.deepEqual(refusedAt({ ...stored, repo }), [['repo']], repo);
    }
  });

  it('refuses a kind of a rule that is neither structural nor semantic, at its ruleKind', () => {
    assert.deepEqual(refusedAt({ ...stored, ruleKind: 'syntactic' }), [['ruleKind']]);
  });

  it('refuses a lens that is a path and a language in capitals, at their parts of the scope', () => {
    assert.deepEqual(refusedAt({ ...stored, scope: { lens: '../outside' } }), [['scope', 'lens']]);
    assert.deepEqual(refusedAt({ ...stored, scope: { language: 'Rust' } }), [
      ['scope', 'language'],
    ]);
  });

  it('refuses a line of a guidance that the recipe has none of, at its field', () => {
    taken(guidance);
    assert.deepEqual(refusedAt({ ...guidance, field: 'description' }), [['field']]);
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
  const schemaWith = (lessonRepeats?: number, repositories: readonly string[] = []) =>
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
      repositories: repositories.map((repo) => ({ repo, base: 'main' })),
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
    assert.deepEqual(citedBy(question?.lessons), [
      { id: 'real', sources: [cite('e1'), cite('e2')] },
    ]);
  });

  it("takes the repository of a rule from the Brewery's repositories, and keeps it in the stored lesson", () => {
    const named = { ...wide, repo: 'EdwinBekaert/foedrum' };
    const read = schemaWith(2, ['EdwinBekaert/foedrum']).safeParse(listing([named]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.ok(read.data.status === 'needs_input', JSON.stringify(read.data));
    const [lesson] = read.data.questions[0]?.lessons ?? [];
    assert.deepEqual(lesson, {
      id: 'wide',
      kind: 'rule',
      text: 'wide text',
      sources: [cite('e1'), cite('e2')],
      repo: 'EdwinBekaert/foedrum',
      scope: { globs: ['src/engine/**'] },
      ruleKind: 'semantic',
      recipe: 'stout',
      ...WHY,
    });
  });

  it('refuses the repository of a rule that is not one of the Brewery repositories, at its repo', () => {
    const named = { ...wide, repo: 'EdwinBekaert/other' };
    const read = schemaWith(2, ['EdwinBekaert/foedrum']).safeParse(listing([named]));
    assert.equal(read.success, false);
    assert.deepEqual(
      read.error?.issues.map(({ path }) => path),
      [['proposals', 0, 'repo']],
    );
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
