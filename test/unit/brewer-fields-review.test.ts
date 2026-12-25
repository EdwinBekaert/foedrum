// What a review of #1927 asked for: a field's default reaches the later brewer, only a brewer that
// declares fields has any, a built-in schema takes no declaration, and a status that is not `done`
// needs none of the declared fields. Plain data and a fold of events, no process.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { withoutHandover } from '../../src/engine/handover.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { readDoc } from '../../src/schemas/read.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const depth = { type: 'enum', values: ['quick', 'detailed'], default: 'quick' };
const required = { type: 'enum', values: ['quick', 'detailed'] };
const done = { status: 'done', summary: 'Surveyed the module', assumptions: [] };

/** The brewer file of a Brewery brewer whose out doc is `output`; fails the test when it is refused. */
const brewerOf = (output: Record<string, unknown>): BrewerFrontmatter => {
  const read = readDoc(brewerText('surveyor', { output }), BrewerFrontmatter);
  assert.ok(read.valid, read.valid ? '' : read.reason);
  return read.frontmatter;
};

const facts = (text: string): AttemptFacts => ({
  exit: { kind: 'exited', code: 0 },
  outDoc: text,
  denials: 0,
  deniedTools: [],
  turns: 10,
});

const endOf = (output: Record<string, unknown>, doc: Record<string, unknown>): Ending =>
  settleAttempt(facts(outDoc(doc)), attemptLimits({ brewer: brewerOf(output) }));

const reasonOf = (ending: Ending): string => {
  assert.equal(ending.kind, 'failed', JSON.stringify(ending));
  return ending.kind === 'failed' ? ending.reason : '';
};

describe('only a brewer that declares fields has any (#1927 review)', () => {
  const own = { depth: 'quick' };

  it('fails the attempt of a brewer that declares none for fields, naming them', () => {
    const ending = endOf({ doc: 'survey.md', schema: 'outDoc' }, { ...done, fields: own });
    assert.match(reasonOf(ending), /fields/);
    assert.match(reasonOf(ending), /survey\.md/);
  });

  it('fails the attempt of a brewer under a built-in schema for fields, naming them', () => {
    const ending = endOf({ doc: 'survey.md', schema: 'pullRequest' }, { ...done, fields: own });
    assert.match(reasonOf(ending), /fields/);
  });

  it('fails the attempt of a brewer that declares none for an empty fields too', () => {
    const ending = endOf({ doc: 'survey.md', schema: 'outDoc' }, { ...done, fields: {} });
    assert.match(reasonOf(ending), /fields/);
  });

  it('keeps the attempt of a brewer that declares none, with no fields, as it was', () => {
    const ending = endOf({ doc: 'survey.md', schema: 'outDoc' }, done);
    assert.deepEqual(ending, { kind: 'succeeded', output: done });
  });

  it('accepts the fields of a brewer that declares them', () => {
    const output = { doc: 'survey.md', schema: 'depthReview', fields: { depth } };
    assert.deepEqual(endOf(output, { ...done, fields: own }), {
      kind: 'succeeded',
      output: { ...done, fields: own },
    });
  });
});

describe('a built-in out-doc schema takes no declaration (#1927 review)', () => {
  const recipes = [
    { path: 'recipes/pale.jsonc', text: recipeText('pale', [brewerStep('survey', 'surveyor')]) },
  ];
  const loadedWith = (schema: string, fields?: unknown) =>
    loadRecipes({
      recipes,
      brewers: [
        {
          path: 'brewers/surveyor.md',
          text: brewerText('surveyor', {
            output: { doc: 'survey.md', schema, ...(fields === undefined ? {} : { fields }) },
          }),
        },
      ],
    });
  const problemsOf = (loaded: ReturnType<typeof loadRecipes>): string =>
    loaded.valid ? '' : loaded.problems.join('\n');

  const builtIn = [
    'tasting',
    'pullRequest',
    'fining',
    'polishing',
    'nip',
    'gauge',
    'plan',
    'recipeChoice',
    'learningList',
    'infectionVerdict',
    'survey',
    'mutants',
    'labTech',
    'stocktaking',
    'refutation',
    'sanitized',
  ];

  for (const schema of builtIn) {
    it(`refuses fields under the schema ${schema}, naming the file and the schema`, () => {
      const problems = problemsOf(loadedWith(schema, { depth: required }));
      assert.match(problems, /brewers\/surveyor\.md/);
      assert.match(problems, new RegExp(`"${schema}"`));
      assert.match(problems, /output\.fields/);
    });
  }

  it('refuses fields under the audit schema, whose findings Foedrum reads', () => {
    const problems = problemsOf(loadedWith('audit', { depth: required }));
    assert.match(problems, /brewers\/surveyor\.md/);
    assert.match(problems, /"audit"/);
    assert.match(problems, /output\.fields/);
  });

  it('takes the same fields under a name Foedrum does not know', () => {
    const loaded = loadedWith('depthReview', { depth: required });
    assert.ok(loaded.valid, problemsOf(loaded));
  });
});

describe('a status that is not done needs none of the declared fields (#1927 review)', () => {
  const output = { doc: 'survey.md', schema: 'depthReview', fields: { depth: required } };
  const question = {
    q: 'Keep the v1 endpoint?',
    options: ['keep', 'remove'],
    recommended: 'keep',
    whyBlocking: 'Removing it breaks the mobile app',
  };
  const blocked = {
    status: 'blocked',
    summary: 'No network',
    assumptions: [],
    blockerKind: 'environment',
  };
  const asking = {
    status: 'needs_input',
    summary: 'A question',
    assumptions: [],
    questions: [question],
  };

  it('blocks a brewer that leaves a required field out', () => {
    assert.deepEqual(endOf(output, blocked), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'No network',
    });
  });

  it('asks for a person when a brewer leaves a required field out', () => {
    assert.deepEqual(endOf(output, asking), { kind: 'needs_input', questions: [question] });
  });

  it('fails a blocked brewer for a value outside its fixed list, naming the field', () => {
    const ending = endOf(output, { ...blocked, fields: { depth: 'deep' } });
    assert.match(reasonOf(ending), /depth/);
  });

  it('fails a blocked brewer for a field it did not declare, naming the field', () => {
    const ending = endOf(output, { ...blocked, fields: { extra: 'x' } });
    assert.match(reasonOf(ending), /extra/);
  });

  it('still fails a done brewer that leaves the required field out: regression test', () => {
    assert.match(reasonOf(endOf(output, done)), /depth/);
  });

  it('gives a blocked brewer no default for a field it left out', () => {
    const withDefault = { ...output, fields: { depth } };
    assert.deepEqual(endOf(withDefault, blocked), {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'No network',
    });
  });
});

describe('an out doc as a later prompt reads it holds the stored fields (#1927 review)', () => {
  const text = (frontmatter: string): string => `---\n${frontmatter}\n---\nNotes\n`;

  it('adds the stored fields the out doc leaves out', () => {
    const read = withoutHandover(text('{"status":"done","summary":"Surveyed","assumptions":[]}'), {
      depth: 'quick',
    });
    assert.equal(
      read,
      text('{"status":"done","summary":"Surveyed","assumptions":[],"fields":{"depth":"quick"}}'),
    );
  });

  it('adds them and takes out the handover together', () => {
    const read = withoutHandover(
      text('{"status":"done","summary":"Surveyed","handover":["a hint"]}'),
      { depth: 'quick' },
    );
    assert.equal(read, text('{"status":"done","summary":"Surveyed","fields":{"depth":"quick"}}'));
  });

  it('replaces fields that differ from the stored ones', () => {
    const read = withoutHandover(
      text('{"status":"done","summary":"Surveyed","fields":{"depth":"detailed"}}'),
      { depth: 'quick' },
    );
    assert.equal(read, text('{"status":"done","summary":"Surveyed","fields":{"depth":"quick"}}'));
  });

  it('leaves the text as it is, byte for byte, when it holds the stored fields', () => {
    const same = text(
      '{ "status": "done", "summary": "Surveyed", "fields": { "depth": "quick" } }',
    );
    assert.equal(withoutHandover(same, { depth: 'quick' }), same);
  });

  it('leaves a text with no frontmatter as it is', () => {
    assert.equal(withoutHandover('Notes\n', { depth: 'quick' }), 'Notes\n');
  });

  it('leaves the fields of the text as they are when none are stored', () => {
    const fields = text('{"status":"done","summary":"Surveyed","fields":{"depth":"detailed"}}');
    assert.equal(withoutHandover(fields), fields);
  });
});

describe('a step input hands the next brewer the stored fields of the earlier step (#1927 review)', () => {
  const deadlineAt = '2026-10-17T13:00:00.000Z';
  const surveyRef = { batchId: '12-1', stepId: 'survey', attempt: 1 };
  const actRef = { batchId: '12-1', stepId: 'act', attempt: 1 };
  const sessionId = randomUUID();
  const surveyTree = join('/work', 'survey-1');
  const actTree = join('/work', 'act-1');
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [brewerStep('survey', 'surveyor'), brewerStep('act', 'actor')], {
          testFirst: false,
        }),
      },
    ],
    brewers: [
      {
        path: 'brewers/surveyor.md',
        text: brewerText('surveyor', {
          output: { doc: 'survey.md', schema: 'depthReview', fields: { depth } },
        }),
      },
      {
        path: 'brewers/actor.md',
        text: brewerText('actor', { inputs: [{ name: 'survey', from: 'step:survey' }] }),
      },
    ],
  });
  assert.ok(loaded.valid);
  type Output = Extract<StepOutcome, { kind: 'succeeded' }>['output'];

  /** The batch as it stands when the actor starts, the survey having stored `output`. */
  const eventsOf = (output: Output): Event[] => [
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: deadlineAt,
    }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...surveyRef, deadlineAt }),
    eventBuilders['step.started']({
      ...surveyRef,
      session: {
        id: sessionId,
        agent: 'claude_sub',
        worktree: surveyTree,
      },
      worktree: {
        repo: 'acme/api',
        path: surveyTree,
        branch: 'foedrum/12-1/survey/1',
        commit: 'c'.repeat(40),
      },
    }),
    eventBuilders['step.finished']({ ...surveyRef, outcome: { kind: 'succeeded', output } }),
    eventBuilders['step.scheduled']({ ...actRef, deadlineAt }),
    eventBuilders['step.started']({
      ...actRef,
      session: {
        id: sessionId,
        agent: 'claude_sub',
        worktree: actTree,
      },
      worktree: {
        repo: 'acme/api',
        path: actTree,
        branch: 'foedrum/12-1/act/1',
        commit: 'c'.repeat(40),
      },
    }),
  ];

  const promptFor = async (output: Output, written: string): Promise<string> => {
    const files: Record<string, OutDocRead> = {
      [join(surveyTree, 'survey.md')]: { kind: 'text', text: written },
    };
    const events = eventsOf(output);
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot: '/root',
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Survey it.',
      orderComments: async () => [],
      files: {
        read: (file) => files[file] ?? { kind: 'text', text: '# Guide' },
        makeFolder: () => 0,
      },
      random: () => Buffer.alloc(32, 7),
    });
    const { prompt } = await plans.plan({
      ref: actRef,
      limits: { outDoc: { file: 'act.md', schema: OutDocFrontmatter } },
    });
    return prompt;
  };

  it('gives the default of a field the out doc left out', async () => {
    const stored = { ...done, fields: { depth: 'quick' } };
    const prompt = await promptFor(stored, outDoc(done));
    assert.match(prompt, /"fields":\{"depth":"quick"\}/);
  });

  it('gives no fields when the survey stored none and wrote none', async () => {
    const prompt = await promptFor(done, outDoc(done));
    assert.doesNotMatch(prompt, /"fields"/);
  });
});
