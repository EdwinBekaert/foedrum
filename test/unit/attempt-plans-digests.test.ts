// What a plan records of the brewer's reading: the digest of the brewer file, of each
// input's text by name, of each rule it gave the brewer by id, so that a later reader can tell
// whether two attempts read the same. The digests of the order's comments are
// `attempt-plans-order-comments.test.ts`'s. No process runs.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import { section } from '../../src/brewers/house-yeast.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { DIGEST, digestOf } from '../helpers/digest.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { WHY } from '../helpers/rule-why.ts';

// Built at run time: a prompt's nonce is hexadecimal, and a literal of that length reads as a key.
const nonce = 'ab'.repeat(16);
const worktree = join('/work', 'brew-1');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const sessionId = ['00000000', '0000', '4000', '8000', '000000000001'].join('-');

/** What a plan records of what its brewer read, as the tests of it read it. */
interface Read {
  brewer: string;
  inputs: { name: string; digest: string }[];
  comments: { repo: string; issue: number; id: number; digest: string }[];
  rules: { id: string; digest: string }[];
}

/** The digests a plan carries: a test fails when it carries none. */
const readOf = (plan: object): Read => {
  const read = new Map(Object.entries(plan)).get('read');
  assert.ok(read, 'the plan carries no digests of what the brewer read');
  return read as Read;
};

/** A rule file as the Brewery holds it: JSON frontmatter, then the rule. */
const ruleFile = (id: string, body: string, status = 'active') => ({
  path: `house-yeast/${id}.md`,
  text: `---\n${JSON.stringify({
    id,
    scope: {},
    kind: 'semantic',
    source: 'a review',
    ...WHY,
    created: '2026-01-01',
    status,
  })}\n---\n${body}\n`,
});

/** The text of a rule's input, as the brewer reads it. */
const ruleText = (id: string, body: string) =>
  section({ rule: { id, kind: 'semantic', ...WHY }, body });

const lensText = '# Lens: test design\n';
const body = 'Add a --json flag.';

interface Plans {
  /** The brewer file's instructions, when not the default's. */
  instructions?: string;
  /** Fields of the brewer file's front matter, beside the ones the tests need. */
  fields?: Record<string, unknown>;
  lens?: string;
  order?: string;
  rules?: ReturnType<typeof ruleFile>[];
  /** Whether the brewer asks for the house-yeast rules. */
  asksRules?: boolean;
}

/** The digests of the plan of the brewer's one fresh attempt, with `given` changed. */
const planned = async ({
  instructions,
  fields = {},
  lens = lensText,
  order = body,
  rules = [],
  asksRules = true,
}: Plans = {}): Promise<Read> => {
  const file = brewerText('brewmaster', {
    output: { doc: 'brew.md', schema: 'outDoc' },
    tools: { allow: ['Read', 'Write'] },
    inputs: [
      { name: 'order', from: 'order' },
      { name: 'focus', from: 'lens:diff/test-design' },
    ],
    houseYeast: asksRules,
    ...fields,
  });
  const loaded = loadRecipes({
    recipes: [
      {
        path: 'recipes/pale.jsonc',
        text: recipeText('pale', [
          brewerStep('brew', 'brewmaster', { model: 'strong', effort: 'larger' }),
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/brewmaster.md',
        text:
          instructions === undefined
            ? file
            : file.replace('Do the work of the brewmaster.', instructions),
      },
    ],
    defaults: { lenses: [{ path: 'defaults/lenses/diff/test-design.md', text: lens }] },
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  const events: Event[] = [
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: '12-1', recipe: 'pale', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'brew', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({
      batchId: '12-1',
      stepId: 'brew',
      attempt: 1,
      at,
      session: { id: sessionId, agent: 'claude_sub', worktree },
      worktree: {
        repo: 'acme/api',
        path: worktree,
        branch: 'foedrum/12-1/brew/1',
        commit: 'c'.repeat(40),
      },
    }),
  ];
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => order,
    orderComments: async () => [],
    files: { read: () => ({ kind: 'missing' }), makeFolder: () => {} },
    random: () => Buffer.from(nonce, 'hex'),
    // The rules are the Brewery's, and the worktree starts at the commit its change starts from, so
    // the plan reads nothing from git: it only needs the handle.
    git: async (_cwd, args) => {
      throw new Error(`git ${args.join(' ')} was not expected`);
    },
    houseYeast: { files: rules, keptIn: () => 'brewery' as const },
  });
  const start = {
    ref: { batchId: '12-1', stepId: 'brew', attempt: 1 },
    limits: { outDoc: { file: 'brew.md', schema: OutDocFrontmatter } },
  };
  return readOf(await plans.plan(start));
};

describe('the brewer file a plan records the digest of (ADR 1192a)', () => {
  it('is 64 lowercase hex characters, and the same for the same file', async () => {
    const first = await planned();
    assert.match(first.brewer, DIGEST);
    assert.equal((await planned()).brewer, first.brewer);
  });

  it("is another when the file's instructions change", async () => {
    const first = await planned();
    const changed = await planned({ instructions: 'Do other work than the brewmaster.' });
    assert.match(changed.brewer, DIGEST);
    assert.notEqual(changed.brewer, first.brewer);
  });

  it("is another when the file's front matter changes", async () => {
    const first = await planned();
    const changed = await planned({ fields: { deadline: '45m' } });
    assert.notEqual(changed.brewer, first.brewer);
  });

  it('does not move when an input of the brewer changes', async () => {
    const first = await planned();
    const changed = await planned({ order: 'Add a --yaml flag.', lens: '# Lens: another\n' });
    assert.equal(changed.brewer, first.brewer);
  });
});

describe('the inputs a plan records the digests of (ADR 1192a)', () => {
  it("digests the order's body and a lens input by the name the brewer gives each, in the order of its prompt", async () => {
    const read = await planned();
    assert.deepEqual(read.inputs, [
      { name: 'order', digest: digestOf(body) },
      { name: 'focus', digest: digestOf(lensText) },
    ]);
  });

  it('gives an edited order body another digest, and the lens the same', async () => {
    const first = await planned();
    const edited = await planned({ order: 'Add a --yaml flag.' });
    assert.deepEqual(edited.inputs, [
      { name: 'order', digest: digestOf('Add a --yaml flag.') },
      { name: 'focus', digest: digestOf(lensText) },
    ]);
    assert.notEqual(edited.inputs[0]?.digest, first.inputs[0]?.digest);
    assert.equal(edited.inputs[1]?.digest, first.inputs[1]?.digest);
  });

  it('gives an edited lens another digest, and the order body the same', async () => {
    const first = await planned();
    const edited = await planned({ lens: '# Lens: test design, edited\n' });
    assert.deepEqual(edited.inputs, [
      { name: 'order', digest: digestOf(body) },
      { name: 'focus', digest: digestOf('# Lens: test design, edited\n') },
    ]);
    assert.equal(edited.inputs[0]?.digest, first.inputs[0]?.digest);
    assert.notEqual(edited.inputs[1]?.digest, first.inputs[1]?.digest);
  });

  it('records no comment for an order that has none', async () => {
    assert.deepEqual((await planned()).comments, []);
  });
});

describe('the rules a plan records the digests of (ADR 1192a)', () => {
  const alpha = ruleFile('alpha-rule', 'A poll names its deadline.');
  const beta = ruleFile('beta-rule', 'A wait has a limit.');
  const retired = ruleFile('gone-rule', 'A rule already retired.', 'retired');

  it('digests the text of each rule it gave the brewer, by its id, in the order it gave them, and none under the inputs', async () => {
    const read = await planned({ rules: [beta, alpha, retired] });
    assert.deepEqual(read.rules, [
      { id: 'alpha-rule', digest: digestOf(ruleText('alpha-rule', 'A poll names its deadline.')) },
      { id: 'beta-rule', digest: digestOf(ruleText('beta-rule', 'A wait has a limit.')) },
    ]);
    assert.deepEqual(
      read.inputs.map(({ name }) => name),
      ['order', 'focus'],
    );
  });

  it('gives an edited rule another digest, and the rule beside it the same', async () => {
    const first = await planned({ rules: [alpha, beta] });
    const edited = await planned({
      rules: [ruleFile('alpha-rule', 'A poll names its deadline and its owner.'), beta],
    });
    assert.notEqual(edited.rules[0]?.digest, first.rules[0]?.digest);
    assert.equal(edited.rules[1]?.digest, first.rules[1]?.digest);
    assert.deepEqual(
      edited.rules.map(({ id }) => id),
      ['alpha-rule', 'beta-rule'],
    );
  });

  it('records no rule for a brewer that asks for none, however many the Brewery holds', async () => {
    const read = await planned({ rules: [alpha, beta], asksRules: false });
    assert.deepEqual(read.rules, []);
    assert.equal(read.inputs.length, 2);
  });

  it('records no rule when the Brewery holds none', async () => {
    const read = await planned({ rules: [] });
    assert.deepEqual(read.rules, []);
    assert.match(read.brewer, DIGEST);
  });
});
