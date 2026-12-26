// The recipe choice: the out doc of a step that chooses the batch's recipe, held to the
// Brewery's recipes it may offer, and the input that names them. Pure: no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { recipeChoiceOutDocOf } from '../../src/schemas/recipe-choice.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { defaultInputs, outDocOfStep, readySetup } from '../helpers/turned-off.ts';

const choices = [
  {
    name: 'nip',
    type: 'brew' as const,
    description: 'Quick fix in one repository, test-first',
    guidance: { chooseWhen: 'A clear fix', notWhen: 'A wide reach', bestUsed: 'With one outcome' },
  },
  {
    name: 'mash',
    type: 'mash' as const,
    description: 'A quick plan',
    guidance: { chooseWhen: 'A broad order', notWhen: 'A clear fix', bestUsed: 'Before nip' },
  },
];
const innkeeperFields = {
  name: 'innkeeper',
  description: 'Suggests a recipe and asks.',
  version: 1,
  inputs: [
    { name: 'order', from: 'order' },
    { name: 'recipes', from: 'recipes' },
  ],
  output: { doc: 'mash-in.md', schema: 'recipeChoice' },
  produces: 'report',
  tools: { allow: ['read', 'search', 'find', 'edit(mash-in.md)'] },
  access: 'read',
  tree: 'task',
  deadline: '10m',
  maxAttempts: 2,
};
/** Parsed in each test: a red step's schema refuses its input source. */
const innkeeper = (): BrewerFrontmatter => {
  const read = BrewerFrontmatter.safeParse(innkeeperFields);
  assert.ok(read.success, JSON.stringify(read.error?.issues));
  return read.data;
};
const asked = (options: string[], recommended = 'mash') => ({
  q: 'Which recipe brews #12? Suggested: mash: it touches three areas',
  options,
  recommended,
  whyBlocking: 'The recipe decides what runs next',
});
const needs = (questions: unknown[]) => ({
  status: 'needs_input',
  summary: 'A recipe to choose',
  questions,
});

describe('recipeChoiceOutDocOf (ADR 0232)', () => {
  const schema = () => recipeChoiceOutDocOf(choices.map(({ name }) => name));

  it('reads one question whose options are among the choices, the suggestion recommended', () => {
    const read = schema().safeParse(needs([asked(['nip', 'mash'])]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });

  const refused: [string, unknown, RegExp][] = [
    ['a done', { status: 'done', summary: 'Chose mash' }, /needs_input/],
    ['a second question', needs([asked(['nip', 'mash']), asked(['nip', 'mash'])]), /one question/],
    ['an option the Brewery lacks', needs([asked(['nip', 'stoutt'])]), /stoutt/],
  ];
  for (const [what, doc, reason] of refused) {
    it(`refuses ${what}, naming it`, () => {
      const read = schema().safeParse(doc);
      assert.equal(read.success, false);
      assert.match(JSON.stringify(read.error?.issues), reason);
    });
  }

  it('refuses the option of a recipe the Brewery turned off, naming it', () => {
    const setup = readySetup(defaultInputs({ turnedOff: { recipes: ['dry-hop'] } }));
    const limited = outDocOfStep(setup, 'mash-in', 'innkeep');
    const accepted = limited.safeParse(needs([asked(['pint', 'nip'], 'pint')]));
    assert.ok(accepted.success, JSON.stringify(accepted.error?.issues));
    const read = limited.safeParse(needs([asked(['pint', 'dry-hop'], 'pint')]));
    assert.equal(read.success, false);
    assert.match(JSON.stringify(read.error?.issues), /\bdry-hop\b/);
  });

  it('reads blocked and failed as for any brewer', () => {
    for (const doc of [
      { status: 'blocked', summary: 'The issue is gone', blockerKind: 'environment' },
      { status: 'failed', summary: 'Could not read the issue' },
    ]) {
      assert.ok(schema().safeParse(doc).success, JSON.stringify(doc));
    }
  });
});

describe('recipeChoiceOutDocOf: the outside questions of an order', () => {
  const schema = () =>
    recipeChoiceOutDocOf(['nip', 'mash'], [], { most: 2, names: ['zephyrco', 'ledger', 'age'] });
  const read = (outside: readonly string[]) =>
    schema().safeParse({ ...needs([asked(['nip', 'mash'])]), outside });
  const assertTaken = (outside: readonly string[]): void => {
    const result = read(outside);
    assert.ok(result.success, JSON.stringify(result.error?.issues));
  };
  const clean = 'Does GNU screen run under tmux?';
  /** A question of `length` characters. */
  const long = (length: number): string => `${'How does tmux '.padEnd(length - 1, 'q')}?`;

  const taken: [string, string[]][] = [
    ['takes as many outside questions as its step sets', [clean, 'What does tmux keep?']],
    ['takes an outside question of 300 characters', [long(300)]],
    [
      'takes an outside question that holds an alias only inside a longer word',
      ['Which image formats does a terminal keep when it pages?'],
    ],
    [
      'takes an outside question where an alias only starts a longer word',
      ['Which agent draws the status line of tmux?'],
    ],
    [
      'takes an outside question where an alias follows a digit inside a word',
      ['What does tmux do with the key name 4age?'],
    ],
    [
      'takes an outside question where a digit follows an alias inside a word',
      ['What does tmux do with the key name age4?'],
    ],
  ];
  for (const [name, outside] of taken) it(name, () => assertTaken(outside));

  const refusedOutside: [string, string[]][] = [
    [
      'refuses more outside questions than its step sets',
      [clean, 'What does tmux keep?', 'What does a plain terminal keep?'],
    ],
    ['refuses an outside question of more than 300 characters', [long(301)]],
    ['refuses an outside question of two lines', ['How does tmux scroll?\nWhat does it keep?']],
    [
      'refuses an outside question split by a line separator',
      ['How does tmux scroll?\u2028What does it keep?'],
    ],
    [
      'refuses an outside question split by a paragraph separator',
      ['How does tmux scroll?\u2029What does it keep?'],
    ],
    [
      "refuses an outside question that holds a repository's name in another case",
      ['Does LEDGER run under tmux?'],
    ],
  ];
  for (const [name, outside] of refusedOutside) {
    it(name, () => {
      const result = read(outside);
      assert.equal(result.success, false);
      const paths = result.error?.issues.map(({ path }) => path[0]);
      assert.ok(paths?.includes('outside'), JSON.stringify(result.error?.issues));
      assertTaken([clean]);
    });
  }

  it('reads the dot of a repository name as a dot, not as any character', () => {
    const dotted = recipeChoiceOutDocOf(['nip', 'mash'], [], { most: 2, names: ['ledger.js'] });
    const readOf = (name: string) =>
      dotted.safeParse({
        ...needs([asked(['nip', 'mash'])]),
        outside: [`Does ${name} run under tmux?`],
      });
    const other = readOf('ledger-js');
    assert.ok(other.success, JSON.stringify(other.error?.issues));
    assert.deepEqual(
      readOf('ledger.js').error?.issues.map(({ path }) => path),
      [['outside', 0]],
    );
  });

  it('refuses an outside question that holds a full commit hash, since no commit is known to it', () => {
    // Built at run time: a literal of that length reads as a key.
    const hash = '1a2b'.repeat(10);
    const about = (commit: string): string => `What did tmux change in ${commit}?`;
    const result = read([about(hash)]);
    assert.deepStrictEqual(
      result.error?.issues.map(({ path, message }) => ({ path, message })),
      [{ path: ['outside', 0], message: 'Must not hold what looks like a secret' }],
    );
    assertTaken([about(hash.slice(0, 7))]);
  });
});

describe('recipeChoiceOutDocOf: a verdict recipe is always offered (ADR 1996a)', () => {
  const names = [...choices.map(({ name }) => name), 'pint', 'deep-brew', 'infection-check'];
  const schema = (verdicts: readonly string[] = ['infection-check']) =>
    recipeChoiceOutDocOf(names, verdicts);
  const optionsRead = (doc: unknown, verdicts?: readonly string[]) => {
    const read = schema(verdicts).safeParse(doc);
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.equal(read.data.status, 'needs_input');
    return read.data.status === 'needs_input' ? read.data.questions : [];
  };

  // The options and suggestions the Innkeeper gave for two of the reports in docs/milestones/m5.md.
  it("adds infection-check after lib#6's options, pint, nip and deep-brew", () => {
    const [question] = optionsRead(needs([asked(['pint', 'nip', 'deep-brew'], 'pint')]));
    assert.deepEqual(question?.options, ['pint', 'nip', 'deep-brew', 'infection-check']);
  });

  it("adds infection-check after app#4's options, pint, nip, deep-brew and mash, pint still recommended", () => {
    const [question] = optionsRead(needs([asked(['pint', 'nip', 'deep-brew', 'mash'], 'pint')]));
    assert.deepEqual(question?.options, ['pint', 'nip', 'deep-brew', 'mash', 'infection-check']);
    assert.equal(question?.recommended, 'pint');
  });

  it('lists a verdict recipe the question already offers once, the options otherwise as written', () => {
    const [question] = optionsRead(needs([asked(['infection-check', 'mash'], 'infection-check')]));
    assert.deepEqual(question?.options, ['infection-check', 'mash']);
    assert.equal(question?.recommended, 'infection-check');
  });

  it('lists it once when it sits among other options as written', () => {
    const [question] = optionsRead(needs([asked(['nip', 'infection-check', 'mash'])]));
    assert.deepEqual(question?.options, ['nip', 'infection-check', 'mash']);
  });

  it('adds each verdict recipe of the Brewery that the question lacks, once, in the Brewery order', () => {
    const several = recipeChoiceOutDocOf([...names, 'tainted'], ['tainted', 'infection-check']);
    const read = several.safeParse(needs([asked(['nip', 'infection-check'], 'nip')]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.deepEqual(read.data.status === 'needs_input' && read.data.questions[0]?.options, [
      'nip',
      'infection-check',
      'tainted',
    ]);
  });

  it('adds every verdict recipe the question lacks, not only the first, in the Brewery order', () => {
    const several = recipeChoiceOutDocOf([...names, 'tainted'], ['tainted', 'infection-check']);
    const read = several.safeParse(needs([asked(['nip', 'mash'])]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.deepEqual(read.data.status === 'needs_input' && read.data.questions[0]?.options, [
      'nip',
      'mash',
      'tainted',
      'infection-check',
    ]);
  });

  it('keeps the question, its suggestion and its reason as written', () => {
    const question = asked(['nip', 'mash']);
    const [read] = optionsRead(needs([question]));
    assert.deepEqual(read, { ...question, options: ['nip', 'mash', 'infection-check'] });
  });

  it('still refuses an option the Brewery lacks, and a second question, naming each', () => {
    const lacking = schema().safeParse(needs([asked(['nip', 'stoutt'])]));
    assert.equal(lacking.success, false);
    assert.match(JSON.stringify(lacking.error?.issues), /stoutt/);
    const two = schema().safeParse(needs([asked(['nip', 'mash']), asked(['nip', 'mash'])]));
    assert.equal(two.success, false);
    assert.match(JSON.stringify(two.error?.issues), /one question/);
  });

  it('still refuses a done, and reads blocked and failed as for any brewer', () => {
    const done = schema().safeParse({ status: 'done', summary: 'Chose mash' });
    assert.equal(done.success, false);
    assert.match(JSON.stringify(done.error?.issues), /needs_input/);
    for (const doc of [
      { status: 'blocked', summary: 'The issue is gone', blockerKind: 'environment' },
      { status: 'failed', summary: 'Could not read the issue' },
    ]) {
      assert.ok(schema().safeParse(doc).success, JSON.stringify(doc));
    }
  });

  it('keeps the options as written for a Brewery with no verdict recipe', () => {
    const read = recipeChoiceOutDocOf(['nip', 'mash'], []).safeParse(
      needs([asked(['nip', 'mash'])]),
    );
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.deepEqual(read.data.status === 'needs_input' && read.data.questions, [
      asked(['nip', 'mash']),
    ]);
  });

  it('keeps the options as written when no verdict recipes are given at all', () => {
    const read = recipeChoiceOutDocOf(['nip', 'mash']).safeParse(needs([asked(['nip', 'mash'])]));
    assert.ok(read.success, JSON.stringify(read.error?.issues));
    assert.deepEqual(read.data.status === 'needs_input' && read.data.questions, [
      asked(['nip', 'mash']),
    ]);
  });
});

describe("attemptLimits: a recipe choice's question (ADR 0232)", () => {
  const ended = (frontmatter: Record<string, unknown>) =>
    settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc(frontmatter),
        denials: 0,
        deniedTools: [],
        turns: 3,
      },
      attemptLimits({ brewer: innkeeper(), choices: ['nip', 'mash'] }),
    );

  it('ends needing input with the question, its suggestion and its reason', () => {
    const question = asked(['nip', 'mash']);
    assert.deepEqual(ended(needs([question])), { kind: 'needs_input', questions: [question] });
  });

  for (const [what, doc] of [
    ['a done', { status: 'done', summary: 'Chose mash' }],
    ['an option the Brewery lacks', needs([asked(['nip', 'stoutt'])])],
  ] as const) {
    it(`fails ${what} retryably, naming it`, () => {
      const ending = ended(doc);
      assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
      assert.match(ending.reason, /^the out doc mash-in\.md is invalid: /);
    });
  }
});

describe("attemptLimits: a verdict recipe in a recipe choice's question (ADR 1996a)", () => {
  const ended = (frontmatter: Record<string, unknown>, verdicts: readonly string[]) =>
    settleAttempt(
      {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc(frontmatter),
        denials: 0,
        deniedTools: [],
        turns: 3,
      },
      attemptLimits({
        brewer: innkeeper(),
        choices: ['nip', 'mash', 'infection-check'],
        verdicts,
      }),
    );

  it('ends needing input with the verdict recipe added to the options the model gave', () => {
    const question = asked(['nip', 'mash']);
    assert.deepEqual(ended(needs([question]), ['infection-check']), {
      kind: 'needs_input',
      questions: [{ ...question, options: ['nip', 'mash', 'infection-check'] }],
    });
  });

  it('ends needing input with the verdict recipe listed once when the model gave it', () => {
    const question = asked(['infection-check', 'nip'], 'infection-check');
    assert.deepEqual(ended(needs([question]), ['infection-check']), {
      kind: 'needs_input',
      questions: [question],
    });
  });

  it('ends needing input with the options as written when the Brewery has no verdict recipe', () => {
    const question = asked(['nip', 'mash']);
    assert.deepEqual(ended(needs([question]), []), { kind: 'needs_input', questions: [question] });
  });

  it('fails an option the Brewery lacks retryably, whatever verdict recipe it offers', () => {
    const ending = ended(needs([asked(['nip', 'stoutt'])]), ['infection-check']);
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.match(ending.reason, /^the out doc mash-in\.md is invalid: /);
    assert.match(ending.reason, /stoutt/);
  });
});

describe('loadRecipes: the verdict recipes a step that chooses always offers (ADR 1996a)', () => {
  const innkeeperFile = {
    path: 'brewers/innkeeper.md',
    text: brewerText('innkeeper', {
      inputs: [{ name: 'recipes', from: 'recipes' }],
      output: { doc: 'mash-in.md', schema: 'recipeChoice' },
    }),
  };
  const brewmasterFile = { path: 'brewers/brewmaster.md', text: brewerText('brewmaster') };
  const validatorFile = {
    path: 'brewers/validator.md',
    text: brewerText('validator', { output: { doc: 'validate.md', schema: 'infectionVerdict' } }),
  };
  const recipeFile = (name: string, steps: readonly unknown[]) => ({
    path: `recipes/${name}.jsonc`,
    text: recipeText(name, steps),
  });
  const mashIn = recipeFile('mash-in', [brewerStep('innkeep', 'innkeeper', { chooses: 'recipe' })]);
  const stout = recipeFile('stout', [brewerStep(undefined, 'brewmaster')]);
  const tainted = recipeFile('tainted', [
    brewerStep('validate', 'validator', { chooses: 'verdict' }),
    brewerStep('brew', 'brewmaster'),
  ]);

  it("names the Foedrum default Brewery's verdict recipe on the Innkeeper's step", () => {
    const loaded = loadRecipes(
      readBreweryFiles(join(import.meta.dirname, '..', '..', 'no-brewery')),
    );
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.deepEqual(loaded.brewers.find('mash-in', 'innkeep')?.verdicts, ['infection-check']);
  });

  it('names each verdict recipe among the choices, in the order of the choices', () => {
    const loaded = loadRecipes({
      recipes: [
        mashIn,
        stout,
        tainted,
        recipeFile('porter', [brewerStep('check', 'validator', { chooses: 'verdict' })]),
      ],
      brewers: [innkeeperFile, brewmasterFile, validatorFile],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const step = loaded.brewers.find('mash-in', 'innkeep');
    assert.deepEqual(
      step?.choices?.map(({ name }) => name),
      ['stout', 'tainted', 'porter'],
    );
    assert.deepEqual(step?.verdicts, ['tainted', 'porter']);
  });

  it("names no verdict recipe that is not among the choices, such as a guest's", () => {
    const visitor = {
      path: 'recipes/visitor.jsonc',
      text: recipeText('visitor', [brewerStep('validate', 'validator', { chooses: 'verdict' })], {
        guest: true,
      }),
    };
    const loaded = loadRecipes({
      recipes: [mashIn, visitor, tainted],
      brewers: [innkeeperFile, brewmasterFile, validatorFile],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const step = loaded.brewers.find('mash-in', 'innkeep');
    assert.deepEqual(
      step?.choices?.map(({ name }) => name),
      ['tainted'],
    );
    assert.deepEqual(step?.verdicts, ['tainted']);
  });

  it('names none for a Brewery with no verdict recipe, the choices as before', () => {
    const loaded = loadRecipes({
      recipes: [mashIn, stout],
      brewers: [innkeeperFile, brewmasterFile],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const step = loaded.brewers.find('mash-in', 'innkeep');
    assert.deepEqual(
      step?.choices?.map(({ name }) => name),
      ['stout'],
    );
    assert.deepEqual(step?.verdicts ?? [], []);
  });

  it('names a verdict recipe on no step but the one that chooses the recipe', () => {
    const planner = {
      path: 'brewers/planner.md',
      text: brewerText('planner', { inputs: [{ name: 'recipes', from: 'recipes' }] }),
    };
    const loaded = loadRecipes({
      recipes: [mashIn, stout, tainted, recipeFile('plans', [brewerStep(undefined, 'planner')])],
      brewers: [innkeeperFile, brewmasterFile, validatorFile, planner],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.deepEqual(loaded.brewers.find('mash-in', 'innkeep')?.verdicts, ['tainted']);
    assert.equal(loaded.brewers.find('plans', 'planner')?.verdicts, undefined);
    assert.equal(loaded.brewers.find('stout', 'brewmaster')?.verdicts, undefined);
  });
});

describe('inputsOf: the recipes a step may offer (ADR 0232)', () => {
  it('names each choice on a line of its own, from the engine', () => {
    const batch = fold([
      eventBuilders['batch.ordered']({
        batchId: '12-1',
        order: { issue: 12 },
        routeBy: '2026-10-28T12:00:00.000Z',
      }),
    ]).batches.get('12-1');
    assert.ok(batch !== undefined);
    const [, recipes] = inputsOf({
      inputs: innkeeper().inputs,
      batch,
      stepBrewer: () => undefined,
      worktree: 'worktree',
      choices,
    });
    assert.deepEqual(recipes, {
      name: 'recipes',
      source: { kind: 'recipes' },
      read: {
        kind: 'text',
        text:
          '- nip (brew): Quick fix in one repository, test-first\n' +
          '  Choose when: A clear fix\n  Not when: A wide reach\n  Best used: With one outcome\n' +
          '- mash (mash): A quick plan\n' +
          '  Choose when: A broad order\n  Not when: A clear fix\n  Best used: Before nip\n',
      },
    });
  });

  it('may be named by a brewer of any out doc schema, such as a plan brewer (ADR 0234)', () => {
    const read = BrewerFrontmatter.safeParse({
      ...innkeeperFields,
      output: { doc: 'plan.md', schema: 'plan' },
    });
    assert.ok(read.success, JSON.stringify(read.error?.issues));
  });
});
