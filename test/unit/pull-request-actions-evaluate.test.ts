// The openPullRequest action and a mixed change: a change of text a model reads and code
// stops before its pull request with two questions; `no` goes on as it always did; `evaluate` hands
// the text to the Brewery, and the pull request opens at once, or once the evaluation issue is
// closed when the order waits. A fake push, host and evaluation host; the driver's loop is played
// by `settle`, which finds or applies each key the action calls for until none is left. Text that
// needs the code of the same change (a brewer file that declares an input only the change's
// schema accepts, a recipe file with a field only the change's schema lists, a brewer or recipe
// file the change adds) must not be recommended for evaluation: its evaluation issue could not
// merge before the order.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EvaluationHost, EvaluationRequest } from '../../src/engine/evaluate-text.ts';
import { type BranchPush, pullRequestActions } from '../../src/engine/pull-request-actions.ts';
import type { Event } from '../../src/schemas/events.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { brewingToOpen, OPENING_ACTION } from '../helpers/brewing-to-open.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { FAKE_COMMIT } from '../helpers/fake-worktrees.ts';
import { ACCEPTANCE, CORRECTNESS } from '../helpers/text-comparison.ts';

const CODE = 'src/engine/route.ts';
const url = 'https://github.com/acme/api/pull/9';

/** The action over a batch that changed `touched`, with a code host and evaluation host that record. */
const setup = (
  touched: readonly string[],
  evaluated = true,
  files: Pick<BranchPush, 'fileAt'> | undefined = undefined,
) => {
  const opened: string[] = [];
  const evaluations: EvaluationRequest[] = [];
  const state = { evaluationOpen: true };
  const order: string[] = [];
  const evaluation: EvaluationHost = {
    run: async (request) => {
      evaluations.push(request);
      order.push('evaluate');
      return { issue: 31 };
    },
    open: async () => state.evaluationOpen,
  };
  const actions = pullRequestActions({
    brewery: 'acme/brewery',
    repositories: [
      {
        repo: 'acme/api',
        base: 'main',
        push: fakeBranchPush({ touchedFiles: async () => [...touched], ...files }),
      },
    ],
    host: {
      find: async () => [],
      open: async (_repo, request) => {
        opened.push(request.head);
        order.push('open');
        return url;
      },
      body: async () => '',
      update: async () => {},
    },
    orderTitle: async () => 'Improve the lenses and the router',
    visibility: () => 'public',
    ...(evaluated ? { evaluation } : {}),
  });
  /**
   * Plays the driver's loop over the events so far: finds or applies each due key and records it,
   * until nothing is due. An apply that throws is a key for a later pass, as the driver treats it.
   */
  const settle = async (events: Event[]): Promise<{ events: Event[]; ending: Ending }> => {
    const all = [...events];
    for (let pass = 0; pass < 10; pass++) {
      const state = brewingToOpen(...all);
      // A key the ledger holds is done: the driver applies only those it does not.
      const due = actions
        .due(state, OPENING_ACTION)
        .filter((key) => !state.effects.has(effectKey.encode(key)));
      if (due.length === 0) break;
      let progress = false;
      for (const key of due) {
        const encoded = effectKey.encode(key);
        try {
          const found = await actions.target.find(encoded);
          const result = found === undefined ? await actions.target.apply(encoded) : found.result;
          all.push(eventBuilders['effect.applied']({ key: encoded, result }));
          progress = true;
        } catch {
          // Tried again on the next pass of the driver.
        }
      }
      if (!progress) break;
    }
    return { events: all, ending: actions.ending(brewingToOpen(...all), OPENING_ACTION) };
  };
  return { settle, opened, evaluations, state, order };
};

/** The person's answers to the stop's questions, as the engine records them on the step. */
const answered = (ending: Ending, evaluate: 'evaluate' | 'no', wait: 'yes' | 'no'): Event =>
  eventBuilders['input.received']({
    batchId: '12-1',
    stepId: 'open-pull-request',
    answers:
      ending.kind === 'needs_input'
        ? [
            { q: ending.questions[0]?.q ?? '', answer: evaluate },
            { q: ending.questions[1]?.q ?? '', answer: wait },
          ]
        : assert.fail(`the batch did not stop: ${JSON.stringify(ending)}`),
  });

describe('the openPullRequest action: a change of text and code', () => {
  it('stops before its pull request with two questions that name the text files, not the code', async () => {
    const { settle, opened, evaluations } = setup([CORRECTNESS, ACCEPTANCE, CODE]);
    const { ending } = await settle([]);
    assert.ok(ending.kind === 'needs_input', JSON.stringify(ending));
    assert.equal(ending.questions.length, 2);
    const [first] = ending.questions;
    assert.match(first?.q ?? '', /evaluate/i);
    assert.ok(first?.q.includes(CORRECTNESS) && first.q.includes(ACCEPTANCE));
    assert.ok(!first?.q.includes(CODE));
    assert.deepEqual(opened, []);
    assert.deepEqual(evaluations, []);
  });

  it('goes on as today on no: the pull request opens, with the text in it, and nothing is evaluated', async () => {
    const { settle, opened, evaluations } = setup([CORRECTNESS, CODE]);
    const stopped = await settle([]);
    const { ending } = await settle([...stopped.events, answered(stopped.ending, 'no', 'no')]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
    assert.deepEqual(evaluations, []);
  });

  it('on evaluate without wait hands the text files to the Brewery, then opens the pull request at once', async () => {
    const { settle, opened, evaluations, order } = setup([CORRECTNESS, ACCEPTANCE, CODE]);
    const stopped = await settle([]);
    const { ending } = await settle([
      ...stopped.events,
      answered(stopped.ending, 'evaluate', 'no'),
    ]);
    assert.deepEqual(evaluations, [
      { batchId: '12-1', textFiles: [CORRECTNESS, ACCEPTANCE], wait: false },
    ]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
    // The text is off the branch before the pull request is opened.
    assert.deepEqual(order, ['evaluate', 'open']);
  });

  it('on evaluate with wait hands the files over, and opens no pull request while the issue is open', async () => {
    const { settle, opened, evaluations, state } = setup([CORRECTNESS, CODE]);
    const stopped = await settle([]);
    const held = await settle([...stopped.events, answered(stopped.ending, 'evaluate', 'yes')]);
    assert.deepEqual(evaluations, [{ batchId: '12-1', textFiles: [CORRECTNESS], wait: true }]);
    // What the driver does while the issue is open (it says the wait, and the deadline ends it) is
    // tested through the driver in driver-wiring-evaluate.test.ts; here only that nothing opens.
    assert.deepEqual(opened, []);
    // Once the evaluation issue is closed, the batch goes on, and the text is not handed over twice.
    state.evaluationOpen = false;
    const after = await settle(held.events);
    assert.deepEqual(after.ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
    assert.equal(evaluations.length, 1);
  });

  it('ends a step reached while the order still waits as a failure that may be retried: regression test', async () => {
    const { settle } = setup([CORRECTNESS, CODE]);
    const stopped = await settle([]);
    const { ending } = await settle([
      ...stopped.events,
      answered(stopped.ending, 'evaluate', 'yes'),
    ]);
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the order waits for its evaluation issue #31 to be closed',
    });
  });

  it('stops again, asking the same questions, when the files changed after the answer', async () => {
    const first = setup([CORRECTNESS, CODE]);
    const stopped = await first.settle([]);
    const answer = answered(stopped.ending, 'evaluate', 'no');
    // The same batch rewound and brewed again changed another text file too: the answer is no longer to this change.
    const again = setup([CORRECTNESS, ACCEPTANCE, CODE]);
    const { ending } = await again.settle([answer]);
    assert.ok(ending.kind === 'needs_input', JSON.stringify(ending));
    assert.deepEqual(again.evaluations, []);
    assert.deepEqual(again.opened, []);
  });

  for (const [name, touched] of [
    ['text alone', [CORRECTNESS, ACCEPTANCE]],
    ['code alone', [CODE]],
    ['no file', []],
  ] as const) {
    it(`opens the pull request of a change of ${name} and asks nothing`, async () => {
      const { settle, opened, evaluations } = setup(touched);
      const { ending } = await settle([]);
      assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
      assert.equal(opened.length, 1);
      assert.deepEqual(evaluations, []);
    });
  }

  it('opens the pull request of a mixed change when the Brewery wired no evaluation', async () => {
    const { settle, opened } = setup([CORRECTNESS, CODE], false);
    const { ending } = await settle([]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
    assert.equal(opened.length, 1);
  });
});

const BREWER = 'defaults/brewers/stocktaker.md';

/** The brewer schema of the change, as the repository keeps it: its JSON schema and its source. */
const SCHEMA_FILES = ['schemas/brewer.json', 'src/schemas/brewer.ts'];
const tipSchemas = new Map(
  SCHEMA_FILES.map((path) => [
    path,
    readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'),
  ]),
);
/** The same schema as the base has it: it refuses the two inputs the change adds. */
const baseSchemas = new Map(
  [...tipSchemas].map(([path, text]) => {
    const older = text.replaceAll('|earlier-findings|changed-files', '');
    assert.notEqual(older, text, `${path} no longer lists the inputs the base refuses`);
    return [path, older];
  }),
);

/** A brewer file in the repository's format: JSON frontmatter, then the prompt. */
const brewerFile = (inputs: readonly { name: string; from: string }[]): string =>
  `---\n${JSON.stringify(
    {
      name: 'stocktaker',
      description: 'Takes stock of the code as it stands through one lens; read-only.',
      version: 2,
      inputs,
      output: { doc: 'stocktaking.md', schema: 'stocktaking' },
      produces: 'report',
      tools: { allow: ['Read', 'Grep', 'Glob'], deny: ['WebFetch'] },
      access: 'read',
      tree: 'task',
      deadline: '60m',
      maxTurns: 300,
      stall: { minutes: 30 },
      maxAttempts: 2,
    },
    null,
    2,
  )}\n---\n# Stocktaker\n\nTake stock of the code made for the order in {order}.\n`;

/**
 * The files of a change whose brewer file has `tip` as its text: the tip of the batch reads the
 * schema of the change and the new brewer file; every other commit, the base, reads the schema
 * that refuses the new inputs and no brewer file of the same name unless `before` gives one.
 */
const filesOf = (tip: string, before?: string): Pick<BranchPush, 'fileAt'> => ({
  fileAt: async (at, path) => {
    const text =
      at === FAKE_COMMIT
        ? path === BREWER
          ? tip
          : tipSchemas.get(path)
        : path === BREWER
          ? before
          : baseSchemas.get(path);
    return text === undefined ? undefined : { text };
  },
});

const NEW_INPUTS = [
  { name: 'order', from: 'order' },
  { name: 'earlierFindings', from: 'earlier-findings' },
  { name: 'changedFiles', from: 'changed-files' },
];

/** The questions the stop asks for a change of `touched` files, read from the action's ending. */
const stopFor = async (touched: readonly string[], files: Pick<BranchPush, 'fileAt'>) => {
  const run = setup(touched, true, files);
  const { ending } = await run.settle([]);
  assert.ok(ending.kind === 'needs_input', JSON.stringify(ending));
  assert.deepEqual(run.opened, []);
  assert.deepEqual(run.evaluations, []);
  return ending.questions;
};

describe('the openPullRequest action: text that needs the code of the same change', () => {
  const needing = () => filesOf(brewerFile(NEW_INPUTS), brewerFile(NEW_INPUTS.slice(0, 1)));

  it('does not recommend evaluating a brewer file that declares an input the same change adds', async () => {
    const questions = await stopFor([BREWER, CODE], needing());
    assert.ok(questions.length >= 1, 'the stop asks nothing');
    for (const question of questions) {
      assert.notEqual(question.recommended, 'evaluate', question.q);
    }
  });

  it('does not recommend that the order waits for an evaluation that could not merge before it', async () => {
    const questions = await stopFor([BREWER, CODE], needing());
    assert.ok(questions.length >= 1, 'the stop asks nothing');
    for (const question of questions) {
      assert.notEqual(question.recommended, 'yes', question.q);
    }
  });

  it('does not recommend evaluating a new brewer file that declares such an input either', async () => {
    const questions = await stopFor([BREWER, CODE], filesOf(brewerFile(NEW_INPUTS)));
    assert.ok(questions.length >= 1, 'the stop asks nothing');
    for (const question of questions) {
      assert.notEqual(question.recommended, 'evaluate', question.q);
      assert.notEqual(question.recommended, 'yes', question.q);
    }
  });

  it('says in the question why: the file is named and the text needs the code of this change', async () => {
    const questions = await stopFor([BREWER, CODE], needing());
    const said = questions.map(({ q, whyBlocking }) => `${q} ${whyBlocking}`).join('\n');
    assert.ok(said.includes(BREWER), said);
    assert.match(said, /need|depend|rel(?:y|ies)|require/i);
  });
});

describe('the openPullRequest action: text that needs nothing of the same change', () => {
  const recommended = (questions: Awaited<ReturnType<typeof stopFor>>) =>
    questions.map(({ recommended: choice }) => choice);

  it('keeps recommending evaluate and wait for a brewer file whose inputs the base accepts too', async () => {
    const accepted = [
      { name: 'order', from: 'order' },
      { name: 'plan', from: 'plan' },
      { name: 'previous', from: 'step:plan' },
      { name: 'guide', from: 'file:docs/guide.md' },
      { name: 'lenses', from: 'lens:diff/correctness' },
    ];
    const questions = await stopFor(
      [BREWER, CODE],
      filesOf(brewerFile(accepted), brewerFile(accepted.slice(0, 2))),
    );
    assert.deepEqual(recommended(questions), ['evaluate', 'yes']);
  });

  it('keeps recommending evaluate and wait for a lens beside code, with the base schema at hand', async () => {
    const questions = await stopFor([CORRECTNESS, CODE], filesOf(brewerFile(NEW_INPUTS)));
    assert.deepEqual(recommended(questions), ['evaluate', 'yes']);
  });
});

// #375: a recipe file, the `guest` field of the recipe schema it uses and the code that runs it,
// in one change; the evaluation issue of the recipe alone could never brew from main.
const RECIPE = 'defaults/recipes/guest-tasting.jsonc';
const RECIPE_SCHEMA = 'schemas/recipe.json';
const tipRecipeSchema = readFileSync(new URL(`../../${RECIPE_SCHEMA}`, import.meta.url), 'utf8');
/** The recipe schema as the base has it: it does not list `guest`. */
const baseRecipeSchema = ((): string => {
  const schema = JSON.parse(tipRecipeSchema) as { properties: Record<string, unknown> };
  assert.ok('guest' in schema.properties, `${RECIPE_SCHEMA} no longer lists \`guest\``);
  delete schema.properties.guest;
  return JSON.stringify(schema);
})();

const STEPS = [{ brewer: 'taster' }];
/** The files of a change whose recipe file has `tip` as its text, and `before` at the base, if any. */
const recipeFilesOf = (tip: string, before?: string): Pick<BranchPush, 'fileAt'> => ({
  fileAt: async (at, path) => {
    const tipText = path === RECIPE ? tip : path === RECIPE_SCHEMA ? tipRecipeSchema : undefined;
    const baseText =
      path === RECIPE ? before : path === RECIPE_SCHEMA ? baseRecipeSchema : undefined;
    const text = at === FAKE_COMMIT ? tipText : baseText;
    return text === undefined ? undefined : { text };
  },
});

describe('the openPullRequest action: a recipe that needs the code of the same change', () => {
  const recommended = (questions: Awaited<ReturnType<typeof stopFor>>) =>
    questions.map(({ recommended: choice }) => choice);

  it('a change that adds a recipe the base refuses recommends no for both questions', async () => {
    const guest = recipeText('guest-tasting', STEPS, { guest: true });
    const questions = await stopFor([RECIPE, CODE], recipeFilesOf(guest));
    assert.deepEqual(recommended(questions), ['no', 'no']);
    assert.ok(
      questions[0]?.q.includes(`It needs the code of this change in ${RECIPE}`),
      questions[0]?.q,
    );
  });

  it('a change that adds a recipe with fields the base accepts recommends no for both questions', async () => {
    const questions = await stopFor([RECIPE, CODE], recipeFilesOf(recipeText('guest', STEPS)));
    assert.deepEqual(recommended(questions), ['no', 'no']);
    assert.ok(
      questions[0]?.q.includes(`It needs the code of this change in ${RECIPE}`),
      questions[0]?.q,
    );
  });

  it('a change that gives a recipe of the base a field its schema lacks recommends no for both questions', async () => {
    const before = recipeText('guest-tasting', STEPS);
    const after = recipeText('guest-tasting', STEPS, { guest: true });
    const questions = await stopFor([RECIPE, CODE], recipeFilesOf(after, before));
    assert.deepEqual(recommended(questions), ['no', 'no']);
    assert.ok(questions[0]?.q.includes(RECIPE), questions[0]?.q);
  });

  it('a person who answers evaluate anyway is obeyed, and the recipe is handed over: regression test', async () => {
    const guest = recipeText('guest-tasting', STEPS, { guest: true });
    const run = setup([RECIPE, CODE], true, recipeFilesOf(guest));
    const stopped = await run.settle([]);
    const { ending } = await run.settle([
      ...stopped.events,
      answered(stopped.ending, 'evaluate', 'no'),
    ]);
    assert.deepEqual(run.evaluations, [{ batchId: '12-1', textFiles: [RECIPE], wait: false }]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
  });

  it('a recipe the base had, whose fields the base accepts, recommends evaluate and wait: regression test', async () => {
    const same = recipeText('guest-tasting', STEPS, { description: 'Reworded.' });
    const before = recipeText('guest-tasting', STEPS);
    const questions = await stopFor([RECIPE, CODE], recipeFilesOf(same, before));
    assert.deepEqual(recommended(questions), ['evaluate', 'yes']);
  });
});
