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
  files: Partial<BranchPush> | undefined = undefined,
) => {
  const opened: string[] = [];
  /** Each body written on the pull request: the one it opened with, then each later round's. */
  const bodies: string[] = [];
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
        bodies.push(request.body);
        order.push('open');
        return url;
      },
      body: async () => bodies.at(-1) ?? '',
      update: async (_url, body) => {
        bodies.push(body);
      },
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
  return { settle, opened, bodies, evaluations, state, order };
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
    // What the driver does while the issue is open (it says the wait, which does not count against
    // the deadline) is tested in driver-wiring-evaluate.test.ts; here only that nothing opens.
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
      tools: { allow: ['read', 'search', 'find'], deny: ['web-fetch'] },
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

/** The action opens the pull request of `touched` at once: it asks and hands over nothing. */
const opensUnasked = async (touched: readonly string[], files?: Partial<BranchPush>) => {
  const run = setup(touched, true, files);
  const { ending } = await run.settle([]);
  assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
  assert.equal(run.opened.length, 1);
  assert.deepEqual(run.evaluations, []);
  return run.bodies[0] ?? '';
};

/** `body` says that text was not measured, and names each of `files`. */
const saysNotMeasured = (body: string, files: readonly string[]): void => {
  assert.match(body, /not measured/i);
  for (const file of files) assert.ok(body.includes(file), `no ${file} in: ${body}`);
};

describe('the openPullRequest action: text that needs the code of the same change', () => {
  const needing = () => filesOf(brewerFile(NEW_INPUTS), brewerFile(NEW_INPUTS.slice(0, 1)));

  it('asks no question about a brewer file that declares an input the same change adds', async () => {
    await opensUnasked([BREWER, CODE], needing());
  });

  it('keeps recommending evaluate and wait for a lens beside a brewer file that needs the code', async () => {
    const questions = await stopFor([CORRECTNESS, BREWER, CODE], needing());
    assert.deepEqual(
      questions.map(({ recommended }) => recommended),
      ['evaluate', 'yes'],
    );
    for (const { q } of questions) assert.ok(!q.includes(BREWER), q);
  });

  it('asks no question about a new brewer file that declares such an input either', async () => {
    await opensUnasked([BREWER, CODE], filesOf(brewerFile(NEW_INPUTS)));
  });

  it('names such a brewer file in the pull request as not measured', async () => {
    saysNotMeasured(await opensUnasked([BREWER, CODE], needing()), [BREWER]);
  });
});

describe('the openPullRequest action: text that needs nothing of the same change', () => {
  const recommended = (questions: Awaited<ReturnType<typeof stopFor>>) =>
    questions.map(({ recommended: choice }) => choice);

  it('asks no question about a brewer file whose inputs the base accepts too', async () => {
    const accepted = [
      { name: 'order', from: 'order' },
      { name: 'plan', from: 'plan' },
      { name: 'previous', from: 'step:plan' },
      { name: 'guide', from: 'file:docs/guide.md' },
      { name: 'lenses', from: 'lens:diff/correctness' },
    ];
    const body = await opensUnasked(
      [BREWER, CODE],
      filesOf(brewerFile(accepted), brewerFile(accepted.slice(0, 2))),
    );
    saysNotMeasured(body, [BREWER]);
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
  it('a change that adds a recipe the base refuses asks no question and names it as not measured', async () => {
    const guest = recipeText('guest-tasting', STEPS, { guest: true });
    saysNotMeasured(await opensUnasked([RECIPE, CODE], recipeFilesOf(guest)), [RECIPE]);
  });

  it('a change that adds a recipe with fields the base accepts asks no question and names it as not measured', async () => {
    const files = recipeFilesOf(recipeText('guest', STEPS));
    saysNotMeasured(await opensUnasked([RECIPE, CODE], files), [RECIPE]);
  });

  it('a change that gives a recipe of the base a field its schema lacks asks no question and names it as not measured', async () => {
    const before = recipeText('guest-tasting', STEPS);
    const after = recipeText('guest-tasting', STEPS, { guest: true });
    saysNotMeasured(await opensUnasked([RECIPE, CODE], recipeFilesOf(after, before)), [RECIPE]);
  });

  it('a recipe beside a lens stays on the branch when the person answers evaluate: only the lens is handed over', async () => {
    const guest = recipeText('guest-tasting', STEPS, { guest: true });
    const run = setup([CORRECTNESS, RECIPE, CODE], true, recipeFilesOf(guest));
    const stopped = await run.settle([]);
    const { ending } = await run.settle([
      ...stopped.events,
      answered(stopped.ending, 'evaluate', 'no'),
    ]);
    assert.deepEqual(run.evaluations, [{ batchId: '12-1', textFiles: [CORRECTNESS], wait: false }]);
    assert.deepEqual(ending, { kind: 'succeeded', output: { pullRequest: url } });
  });

  it('a recipe the base had, whose fields the base accepts, asks no question and is named as not measured', async () => {
    const same = recipeText('guest-tasting', STEPS, { description: 'Reworded.' });
    const before = recipeText('guest-tasting', STEPS);
    saysNotMeasured(await opensUnasked([RECIPE, CODE], recipeFilesOf(same, before)), [RECIPE]);
  });
});

/** `body` without its fenced blocks and code spans, where GitHub acts on nothing. */
const outsideCode = (body: string): string =>
  body
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1$/gm, '')
    .replace(/(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, '');

/** The events of a second round: the open pull request sent the batch back, and it brewed again. */
const secondRound = (): Event[] => {
  const deadlineAt = '2026-10-15T15:00:00.000Z';
  return [
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'open-pull-request',
      outcome: { kind: 'succeeded', output: { pullRequest: url } },
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      deadlineAt,
      route: {
        from: 'open-pull-request',
        why: 'pull_request',
        pullRequest: url,
        head: FAKE_COMMIT,
      },
    }),
    eventBuilders['step.started']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      worktree: {
        repo: 'acme/api',
        path: '/work/acme.api/12-1/implement/2',
        branch: 'foedrum/12-1/implement/2',
        commit: FAKE_COMMIT,
      },
    }),
    eventBuilders['step.finished']({
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      outcome: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Fixed the check', assumptions: [] },
      },
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'open-pull-request',
      attempt: 2,
      deadlineAt,
    }),
    eventBuilders['step.started']({ batchId: '12-1', stepId: 'open-pull-request', attempt: 2 }),
  ];
};

describe('the openPullRequest action: only a lens file is offered for evaluation', () => {
  const OTHER_TEXT = [
    'defaults/recipes/split-batch.jsonc',
    'defaults/models.jsonc',
    '.foedrum/house-yeast/a-rule.md',
    '.claude/skills/brew-last-call/SKILL.md',
    '.claude/rules/cli.md',
  ];

  it('a change of code and a brewer file asks no evaluation question', async () => {
    await opensUnasked([BREWER, CODE]);
  });

  it('a change of code, a lens and a brewer file asks about the lens only and evaluate takes off the lens only', async () => {
    const run = setup([CORRECTNESS, BREWER, CODE]);
    const stopped = await run.settle([]);
    assert.ok(stopped.ending.kind === 'needs_input', JSON.stringify(stopped.ending));
    const [first] = stopped.ending.questions;
    assert.ok(first?.q.includes(CORRECTNESS), first?.q);
    for (const { q, whyBlocking } of stopped.ending.questions) {
      assert.ok(!`${q} ${whyBlocking}`.includes(BREWER), q);
    }
    await run.settle([...stopped.events, answered(stopped.ending, 'evaluate', 'no')]);
    assert.deepEqual(run.evaluations, [{ batchId: '12-1', textFiles: [CORRECTNESS], wait: false }]);
  });

  it('the pull request of a change whose brewer file was not evaluated says the text was not measured', async () => {
    saysNotMeasured(await opensUnasked([BREWER, CODE]), [BREWER]);
  });

  it('the pull request names every other kind of text as not measured, and no file a model does not read', async () => {
    const body = await opensUnasked([...OTHER_TEXT, 'README.md', CODE]);
    saysNotMeasured(body, OTHER_TEXT);
    assert.ok(!body.includes('README.md'), body);
    assert.ok(!body.includes(CODE), body);
  });

  it('the pull request after evaluate names the brewer file as not measured, not the lens taken off', async () => {
    const run = setup([CORRECTNESS, BREWER, CODE]);
    const stopped = await run.settle([]);
    await run.settle([...stopped.events, answered(stopped.ending, 'evaluate', 'no')]);
    const [body = ''] = run.bodies;
    saysNotMeasured(body, [BREWER]);
    assert.ok(!body.includes(CORRECTNESS), body);
  });

  it('the pull request opened after the wait for the lens names the brewer file as not measured', async () => {
    const run = setup([CORRECTNESS, BREWER, CODE]);
    const stopped = await run.settle([]);
    const held = await run.settle([...stopped.events, answered(stopped.ending, 'evaluate', 'yes')]);
    assert.deepEqual(run.opened, []);
    run.state.evaluationOpen = false;
    const after = await run.settle(held.events);
    assert.deepEqual(after.ending, { kind: 'succeeded', output: { pullRequest: url } });
    saysNotMeasured(run.bodies[0] ?? '', [BREWER]);
  });

  it('the pull request after no names the brewer file beside the lens as not measured', async () => {
    const run = setup([CORRECTNESS, BREWER, CODE]);
    const stopped = await run.settle([]);
    await run.settle([...stopped.events, answered(stopped.ending, 'no', 'no')]);
    saysNotMeasured(run.bodies[0] ?? '', [BREWER]);
  });

  it('a later round renders the body again and still names the brewer file as not measured', async () => {
    const run = setup([BREWER, CODE], true, { remoteTip: async () => FAKE_COMMIT });
    const first = await run.settle([]);
    assert.deepEqual(first.ending, { kind: 'succeeded', output: { pullRequest: url } });
    await run.settle([...first.events, ...secondRound()]);
    assert.equal(run.bodies.length, 2, 'the later round wrote no body');
    saysNotMeasured(run.bodies[1] ?? '', [BREWER]);
  });

  it('the pull request of a thousand unmeasured files stays within what GitHub holds and says it left names out', async () => {
    const many = Array.from(
      { length: 1_000 },
      (_, n) => `defaults/brewers/${'x'.repeat(150)}-${n}.md`,
    );
    const body = await opensUnasked([...many, CODE]);
    saysNotMeasured(body, many.slice(0, 1));
    assert.ok(body.length <= 65_536, `${body.length}`);
    const left = many.filter((file) => !body.includes(file)).length;
    assert.ok(left > 0, 'the fixture fits whole');
    assert.match(body, new RegExp(`\\b(?:${left}|1,?000)\\b`));
  });

  it('the pull request leaves out an unmeasured path that looks like a secret', async () => {
    // Built at run time: the commit's own secret scan reads this file too.
    const leaked = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const body = await opensUnasked([`defaults/brewers/${leaked}.md`, CODE]);
    assert.match(body, /not measured/i);
    assert.ok(!body.includes(leaked), body);
  });

  it('the pull request takes no mention, closing keyword or heading from an unmeasured path', async () => {
    const body = await opensUnasked([
      '.claude/rules/@someone fixes #99.md',
      'defaults/brewers/a\n## Injected.md',
      CODE,
    ]);
    assert.match(body, /not measured/i);
    assert.doesNotMatch(outsideCode(body), /(^|[^A-Za-z0-9])@someone/);
    assert.doesNotMatch(outsideCode(body), /fixes #99/i);
    assert.doesNotMatch(body, /^## Injected/m);
  });

  it('the pull request of a change of code alone says nothing of unmeasured text', async () => {
    const body = await opensUnasked([CODE]);
    assert.match(body, /^## How this was brewed$/m);
    assert.doesNotMatch(body, /not measured/i);
  });

  it('the pull request of a change whose lens was evaluated names no text as not measured', async () => {
    const run = setup([CORRECTNESS, CODE]);
    const stopped = await run.settle([]);
    await run.settle([...stopped.events, answered(stopped.ending, 'evaluate', 'no')]);
    const [body = ''] = run.bodies;
    assert.match(body, /^## How this was brewed$/m);
    assert.doesNotMatch(body, /not measured/i);
  });
});
