// House-yeast rules reach a batch's brewers: the attempt plans select a Brewery's and a
// repository's rules by the files the batch changed and the step's lens, give each as an untrusted
// input, and record the selection with the attempt. git and the files are fakes, and git answers
// one test with what it answered once, recorded in test/fixtures/git/commit-reads/. Design:
// docs/design/house-yeast.md.

import assert from 'node:assert/strict';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createHouseYeastReads } from '../../src/brewers/attempt-house-yeast.ts';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { AttemptPlansOptions } from '../../src/brewers/attempt-plans-options.ts';
import { createCloneReads } from '../../src/brewers/clone-reads.ts';
import { section } from '../../src/brewers/house-yeast.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes, MAX_INPUT_BYTES } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Git, GitOptions } from '../../src/workspace/git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { gitOnRecording } from '../helpers/recorded-worktree-git.ts';
import { scopedRuleText } from '../helpers/rule-file.ts';
import { WHY } from '../helpers/rule-why.ts';

// No files of the Brewery's own but the recipe: the default Taster and Cellarman.
const loaded = loadRecipes({
  ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
  brewers: [{ path: 'brewers/note-taker.md', text: brewerText('note-taker') }],
  recipes: [
    {
      path: 'recipes/amber.jsonc',
      text: recipeText(
        'amber',
        [
          brewerStep('implement', 'cellarman'),
          brewerStep('note', 'note-taker'),
          brewerStep('correctness', 'taster', {
            lens: 'diff/correctness',
            onFindings: { goto: 'implement', maxRounds: 1 },
          }),
          { action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const worktree = (name: string, commit: string, repo = 'acme/api') => ({
  repo,
  path: join('/work', name),
  branch: `foedrum/12-1/${name}`,
  commit,
});
/** The fields of the schedule of `stepId`'s attempt `attempt`. */
const due = (stepId: string, attempt = 1) => ({
  batchId: '12-1',
  stepId,
  attempt,
  deadlineAt: '2026-10-24T13:00:00.000Z',
});
/** The fields of the start of `stepId`'s first attempt, in its own worktree at `commit`. */
const inTree = (stepId: string, commit: string, repo?: string) => ({
  at: '2026-10-15T12:00:00.000Z',
  batchId: '12-1',
  stepId,
  attempt: 1,
  session: {
    id: '0f8fad5b-d9cb-469f-a165-70867728950e',
    agent: 'claude_sub',
    worktree: join('/work', stepId),
  },
  worktree: worktree(stepId, commit, repo),
});
const ordered: Event[] = [
  eventBuilders['batch.ordered']({
    batchId: '12-1',
    order: { issue: 12 },
    routeBy: '2026-10-24T13:00:00.000Z',
  }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label', source: 'label' }),
];
/** The events up to `next`'s attempt, after `done`'s commits from `base` to `head`. */
const after = (done: string, next: string): Event[] => [
  ...ordered,
  eventBuilders['step.scheduled'](due(done)),
  eventBuilders['step.started'](inTree(done, base)),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: done,
    attempt: 1,
    outcome: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
  }),
  eventBuilders['step.scheduled'](due(next)),
  eventBuilders['step.started'](inTree(next, head)),
];
/** The Taster's attempt, after Cellarman's commits. */
const tasting = after('implement', 'correctness');

const rule = scopedRuleText;
const WAITS = rule(
  'waits',
  { globs: ['src/**'], lens: 'diff/correctness' },
  'Every wait has a deadline.',
);
const DOCS = rule('docs-tone', { globs: ['docs/**'] }, 'One sentence per line.');

/** git in the clone: the changed files, the repository's rules at `base`, and the change. */
const repository = (changed: string, rules: Record<string, string> = { waits: WAITS }): Git => {
  const blobs = Object.keys(rules).map((id, i) => ({ id, blob: String(i + 1).repeat(40) }));
  return async (_cwd, args, options) => {
    // As the runner does, git is stopped once its output passes the limit, which keeps its start.
    const ok = (stdout: string) => {
      const limit = options?.maxOutputBytes;
      if (limit === undefined || Buffer.byteLength(stdout) <= limit) {
        return { code: 0, stdout, stderr: '' };
      }
      const start = Buffer.from(stdout).subarray(0, limit).toString();
      return { code: null, stdout: start, stderr: '', killed: 'too-much-output' as const };
    };
    if (args.includes('--name-status')) {
      const lines = changed.split('\n').filter((line) => line !== '');
      // Without -z, git quotes a path with a double quote, backslash, tab or line feed in it, even
      // with core.quotePath=false.
      const quoted = (path: string) =>
        /["\\\t\n]/.test(path) ? `"${path.replace(/["\\]/g, '\\$&').replace(/\t/g, '\\t')}"` : path;
      return ok(
        args.includes('-z')
          ? lines.map((line) => `${line.split('\t').join('\0')}\0`).join('')
          : lines.map((line) => `${line.split('\t').map(quoted).join('\t')}\n`).join(''),
      );
    }
    if (args[0] === 'ls-tree') {
      return ok(
        blobs
          .map(({ id, blob }) => `100644 blob ${blob}\t.foedrum/house-yeast/${id}.md\0`)
          .join(''),
      );
    }
    if (args[0] === 'cat-file') {
      const asked = (options?.stdin ?? '').split('\n').filter((line) => line !== '');
      return ok(
        asked
          .map((blob) => {
            const text = rules[blobs.find((b) => b.blob === blob)?.id ?? ''] ?? '';
            return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
          })
          .join(''),
      );
    }
    return ok(args[0] === 'log' ? 'f00dfee Wait\n' : 'diff --git a/src/wait.ts b/src/wait.ts\n');
  };
};

/** The attempt plans of one driver, and every git call they make. */
const plansOf = (
  git: Git,
  events = tasting,
  houseYeast: AttemptPlansOptions['houseYeast'] = { files: [], keptIn: () => 'repo' },
  brewers = loaded.valid ? loaded.brewers : assert.fail(),
) => {
  const calls: { cwd: string; args: readonly string[]; options?: GitOptions }[] = [];
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers,
    // The shipped mash plan runs on strong.
    models: claudeModels({ standard: 'claude-sonnet-5-5', strong: 'opus' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot: join('/root'),
    env: { base: { PATH: '/usr/bin' }, forced: {} },
    platform: 'linux',
    orderText: async () => 'Wait for a bottle to be merged.',
    orderComments: async () => [],
    git: (cwd, args, options) => {
      calls.push({ cwd, args, ...(options === undefined ? {} : { options }) });
      return git(cwd, args, options);
    },
    ...(houseYeast === undefined ? {} : { houseYeast }),
    files: { read: () => ({ kind: 'text', text: 'out' }), makeFolder: () => {} },
    random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
  });
  return { plans, calls };
};

const planOf = (
  git: Git,
  stepId = 'correctness',
  events = tasting,
  houseYeast: AttemptPlansOptions['houseYeast'] = { files: [], keptIn: () => 'repo' },
  attempt = 1,
  brewers = loaded.valid ? loaded.brewers : assert.fail(),
) => {
  const { plans, calls } = plansOf(git, events, houseYeast, brewers);
  const ref = { batchId: '12-1', stepId, attempt };
  return { plan: plans.plan({ ref, limits: plans.limits(ref) }), calls };
};

const ruleInput = (id: string, path: string) =>
  `source="house-yeast rule ${id}, file ${path}" name="houseYeast">\n## ${id} (semantic)\n\n`;

describe('createAttemptPlans: house yeast (#434, ADR 0169)', () => {
  it('gives the default Taster the repository rule that matches the changed files and its lens, as an input', async () => {
    const { plan, calls } = await planOf(repository('M\tsrc/wait.ts\nD\tdocs/old.md\n'));
    const { prompt, houseYeast } = await plan;
    assert.ok(
      prompt.includes(
        `${ruleInput('waits', '.foedrum/house-yeast/waits.md')}Every wait has a deadline.`,
      ),
      prompt.slice(prompt.indexOf('## Untrusted input')),
    );
    assert.match(prompt, /\{houseYeast\}/, 'the default Taster does not refer to its rules');
    assert.deepEqual(houseYeast, { selected: ['waits'], cut: [] });
    // In the clone, at the commit the batch started at: never the worktree, which the batch's own
    // commits could have changed.
    const inClone = { 'core.hooksPath': devNull, 'core.fsmonitor': 'false' };
    const read = calls.filter(({ args }) => args[0] !== 'log' && !args.includes('--no-textconv'));
    assert.deepEqual(
      read.map(({ cwd, args, options }) => ({ cwd, args, config: options?.config })),
      [
        {
          cwd: join('/clones', 'acme/api'),
          args: [
            '-c',
            'core.quotePath=false',
            'diff',
            '--name-status',
            '-z',
            '--no-color',
            '--no-ext-diff',
            base,
            head,
          ],
          config: inClone,
        },
        {
          cwd: join('/clones', 'acme/api'),
          args: ['ls-tree', '-z', base, '--', '.foedrum/house-yeast/'],
          config: inClone,
        },
        { cwd: join('/clones', 'acme/api'), args: ['cat-file', '--batch'], config: inClone },
      ],
    );
    assert.equal(read[2]?.options?.stdin, `${'1'.repeat(40)}\n`);
  });

  it('matches a changed file whose path git would quote', async () => {
    const { plan } = await planOf(repository('M\tsrc/say "hi".ts\n'));
    assert.deepEqual((await plan).houseYeast, { selected: ['waits'], cut: [] });
  });

  it('leaves out a rule whose files the batch did not change, and records that it selected none', async () => {
    const { plan } = await planOf(repository('M\tsrc/wait.ts\n', { 'docs-tone': DOCS }));
    const { prompt, houseYeast } = await plan;
    assert.ok(!prompt.includes('name="houseYeast"'));
    assert.deepEqual(houseYeast, { selected: [], cut: [] });
  });

  it("reads a repository's rules from the Brewery when it keeps them there, and the Brewery layer, with no git read of rules", async () => {
    const files = [
      { path: 'house-yeast/acme/api/waits.md', text: WAITS },
      { path: 'house-yeast/everywhere.md', text: rule('everywhere', {}, 'Name things plainly.') },
    ];
    const { plan, calls } = await planOf(repository('M\tsrc/wait.ts\n'), 'correctness', tasting, {
      files,
      keptIn: (repo) => (repo === 'acme/api' ? 'brewery' : 'repo'),
    });
    const { prompt, houseYeast } = await plan;
    assert.ok(prompt.includes(ruleInput('waits', 'house-yeast/acme/api/waits.md')));
    assert.ok(prompt.includes(ruleInput('everywhere', 'house-yeast/everywhere.md')));
    assert.deepEqual(houseYeast, { selected: ['waits', 'everywhere'], cut: [] });
    assert.ok(!calls.some(({ args }) => args[0] === 'ls-tree' || args[0] === 'cat-file'));
  });

  it('gives no rules to a brewer that does not ask for them, and reads none', async () => {
    const events = [
      ...ordered,
      eventBuilders['step.scheduled'](due('note')),
      eventBuilders['step.started'](inTree('note', base)),
    ];
    const { plan, calls } = await planOf(repository('M\tsrc/wait.ts\n'), 'note', events);
    const { prompt, houseYeast } = await plan;
    assert.ok(!prompt.includes('name="houseYeast"'));
    assert.equal(houseYeast, undefined);
    assert.deepEqual(calls, []);
  });

  it("fails the plan, naming the git call, when the repository's rules cannot be read", async () => {
    const broken: Git = async (cwd, args, options) =>
      args[0] === 'ls-tree'
        ? { code: 128, stdout: '', stderr: 'fatal: not a tree object' }
        : repository('M\tsrc/wait.ts\n')(cwd, args, options);
    const { plan } = await planOf(broken);
    await assert.rejects(
      plan,
      /the house-yeast rules of acme\/api were not read: git ls-tree .* exited with code 128: fatal: not a tree object/,
    );
  });

  it("fails the plan when the repository's rules pass the input limit of 1 MiB", async () => {
    const huge = rule('huge', {}, 'x'.repeat(1024 * 1024));
    const { plan } = await planOf(repository('M\tsrc/wait.ts\n', { huge }));
    await assert.rejects(plan, /the house-yeast rules of acme\/api were not read: .*1048576 bytes/);
  });

  it("takes the repository's rules when git prints exactly the input limit", async () => {
    // What git prints is the blob's header, its text and a line feed: 55 bytes besides the text.
    const bare = Buffer.byteLength(rule('edge', {}, ''));
    const edge = rule('edge', {}, 'x'.repeat(MAX_INPUT_BYTES - 55 - bare));
    const { plan } = await planOf(repository('M\tsrc/wait.ts\n', { edge }));
    // Past the budget of about 2,000 tokens, so it is cut.
    assert.deepEqual((await plan).houseYeast, { selected: [], cut: ['edge'] });
  });

  it('reads the rules and the changed files from the base the batch last merged (ADR 0164)', async () => {
    const merged = 'c'.repeat(40);
    const key = effectKey.encode(
      baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }),
    );
    const events: Event[] = [
      ...tasting.slice(0, -2),
      eventBuilders['effect.applied']({ key, result: { base: merged, merged: 'd'.repeat(40) } }),
      ...tasting.slice(-2),
    ];
    const { plan, calls } = await planOf(repository('M\tsrc/wait.ts\n'), 'correctness', events);
    assert.deepEqual((await plan).houseYeast, { selected: ['waits'], cut: [] });
    const argsOf = (word: string) => calls.find(({ args }) => args.includes(word))?.args ?? [];
    assert.equal(argsOf('ls-tree')[2], merged);
    assert.deepEqual(argsOf('--name-status').slice(-2), [merged, head]);
  });

  it('gives a resumed attempt no rules again, and records none (ADR 0117)', async () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const events: Event[] = [
      ...tasting,
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'correctness',
        attempt: 1,
        outcome: { kind: 'failed', retryable: true, reason: 'claude exited' },
      }),
      eventBuilders['step.scheduled'](due('correctness', 2)),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'correctness',
        attempt: 2,
        session: { id, agent: 'claude_sub', resumes: id, worktree: join('/work', 'correctness') },
      }),
    ];
    const { plan, calls } = await planOf(
      repository('M\tsrc/wait.ts\n'),
      'correctness',
      events,
      undefined,
      2,
    );
    const { prompt, houseYeast } = await plan;
    assert.ok(!prompt.includes('name="houseYeast"'));
    assert.equal(houseYeast, undefined);
    assert.ok(!calls.some(({ args }) => args[0] === 'ls-tree' || args.includes('--name-status')));
  });
});

describe('createAttemptPlans: house yeast of a step of several lenses together (#560, ADR 0220)', () => {
  it('gives the step the rules of each of its lenses, each once, in their order (regression test, review of #571)', async () => {
    const together = loadRecipes({
      ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText(
            'amber',
            [
              brewerStep('implement', 'cellarman'),
              brewerStep('correctness', 'taster', {
                lenses: ['diff/security', 'diff/correctness'],
                onFindings: { goto: 'implement', maxRounds: 1 },
              }),
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
    });
    assert.ok(together.valid, together.valid ? '' : together.problems.join('\n'));
    const secrets = rule(
      'secrets',
      { globs: ['src/**'], lens: 'diff/security' },
      'No token in a log.',
    );
    const everywhere = rule('everywhere', { globs: ['src/**'] }, 'Name things plainly.');
    const git = repository('M\tsrc/wait.ts\n', { waits: WAITS, secrets, everywhere });
    const { plan } = planOf(git, 'correctness', tasting, undefined, 1, together.brewers);
    const { prompt, houseYeast } = await plan;
    assert.deepEqual(houseYeast, { selected: ['secrets', 'everywhere', 'waits'], cut: [] });
    const at = (id: string) => prompt.indexOf(ruleInput(id, `.foedrum/house-yeast/${id}.md`));
    assert.ok(
      at('secrets') > 0 && at('everywhere') > at('secrets') && at('waits') > at('everywhere'),
    );
    assert.equal(prompt.split('name="houseYeast"').length, 4, 'a rule not once');
  });
});

describe('createAttemptPlans: house yeast of the brewers that write the change (#671)', () => {
  // The default Gauger and Cellarman, with a Taster through one lens.
  const writers = loadRecipes({
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText(
          'amber',
          [
            brewerStep('gauge', 'gauger'),
            brewerStep('implement', 'cellarman'),
            brewerStep('correctness', 'taster', {
              lens: 'diff/correctness',
              onFindings: { goto: 'implement', maxRounds: 1 },
            }),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
  });
  assert.ok(writers.valid, writers.valid ? '' : writers.problems.join('\n'));
  const brewers = writers.valid ? writers.brewers : assert.fail();
  /** The Cellarman's attempt, after the Gauger's commits. */
  const implementing = after('gauge', 'implement');
  const implement = (git: Git) =>
    planOf(git, 'implement', implementing, undefined, 1, brewers).plan;
  const NEAR_MISS = rule(
    'near-miss',
    { globs: ['test/**/*.ts'], lens: 'diff/test-design' },
    'Every rule of a text form has a near miss.',
  );

  it('loads the default Gauger and Cellarman asking for house yeast, with their prompts referring to it', () => {
    for (const step of ['gauge', 'implement']) {
      const found = brewers.find('amber', step);
      assert.equal(found?.brewer.houseYeast, true, step);
      assert.ok(found?.instructions.includes('{houseYeast}'), step);
    }
  });

  it('gives a Cellarman attempt the rule whose globs match a file the Gauger committed', async () => {
    const keys = rule('keys', { globs: ['src/schemas/**'] }, 'A key part has a second value.');
    const git = repository('A\ttest/unit/limit.test.ts\nM\tsrc/schemas/events.ts\n', {
      keys,
      'docs-tone': DOCS,
    });
    const { prompt, houseYeast } = await implement(git);
    assert.deepEqual(houseYeast, { selected: ['keys'], cut: [] });
    assert.ok(prompt.includes(`${ruleInput('keys', '.foedrum/house-yeast/keys.md')}A key part`));
  });

  it('gives a writer the rule of a lens no step of its recipe runs', async () => {
    const git = repository('A\ttest/unit/limit.test.ts\n', { 'near-miss': NEAR_MISS });
    assert.deepEqual((await implement(git)).houseYeast, { selected: ['near-miss'], cut: [] });
  });

  it('gives a writer no rule of another lens whose globs miss the change (regression test, review of #682)', async () => {
    const off = rule('off', { globs: ['docs/**'], lens: 'diff/security' }, 'No token in a log.');
    const git = repository('A\ttest/unit/limit.test.ts\n', { 'near-miss': NEAR_MISS, off });
    assert.deepEqual((await implement(git)).houseYeast, { selected: ['near-miss'], cut: [] });
  });

  it('gives a writer the rules of every lens that match the change, none cut for a token budget (#1162)', async () => {
    const long = (id: string, lens: string) =>
      rule(id, { globs: ['src/**'], lens }, 'x'.repeat(4800));
    const git = repository('M\tsrc/wait.ts\n', {
      'a-first': long('a-first', 'diff/security'),
      'b-second': long('b-second', 'diff/test-design'),
    });
    const { prompt, houseYeast } = await implement(git);
    assert.deepEqual(houseYeast, { selected: ['a-first', 'b-second'], cut: [] });
    assert.equal(prompt.split('name="houseYeast"').length, 3, 'both rules are in the prompt');
  });

  it("keeps a Taster's budget of about 2,000 tokens beside the writers' (regression test, #1162)", async () => {
    const long = (id: string) =>
      rule(id, { globs: ['src/**'], lens: 'diff/correctness' }, 'x'.repeat(4800));
    const git = repository('M\tsrc/wait.ts\n', {
      'a-first': long('a-first'),
      'b-second': long('b-second'),
    });
    const { plan } = planOf(git, 'correctness', tasting, undefined, 1, brewers);
    assert.deepEqual((await plan).houseYeast, { selected: ['a-first'], cut: ['b-second'] });
  });

  it("gives the Gauger's first attempt, which changed nothing, with no map, plan entry or test map, the rules that name no file, of every lens (regression test, review of #682)", async () => {
    const events = [
      ...ordered,
      eventBuilders['step.scheduled'](due('gauge')),
      eventBuilders['step.started'](inTree('gauge', base)),
    ];
    const files = [
      {
        path: 'house-yeast/everywhere.md',
        text: rule('everywhere', { lens: 'diff/test-design' }, 'One test, one case.'),
      },
    ];
    const git = repository('', { 'near-miss': NEAR_MISS });
    const { plan } = planOf(git, 'gauge', events, { files, keptIn: () => 'repo' }, 1, brewers);
    assert.deepEqual((await plan).houseYeast, { selected: ['everywhere'], cut: [] });
  });

  it('gives a Taster no rule of a lens its step does not run (regression test, #671)', async () => {
    const plain = rule('plain', { globs: ['test/**'] }, 'Name things plainly.');
    const git = repository('A\ttest/unit/limit.test.ts\n', { 'near-miss': NEAR_MISS, plain });
    const { plan } = planOf(git, 'correctness', tasting, undefined, 1, brewers);
    assert.deepEqual((await plan).houseYeast, { selected: ['plain'], cut: [] });
  });
});

describe("createAttemptPlans: the git reads of a parallel group's Tasters at one tip (ADR 0285)", () => {
  const grouped = loadRecipes({
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText(
          'amber',
          [
            brewerStep('implement', 'cellarman'),
            {
              id: 'taste',
              parallel: [
                brewerStep('correctness', 'taster', { lens: 'diff/correctness' }),
                brewerStep('security', 'taster', { lens: 'diff/security' }),
              ],
              onFindings: { goto: 'implement', maxRounds: 1 },
            },
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
  });
  assert.ok(grouped.valid, grouped.valid ? '' : grouped.problems.join('\n'));
  const brewers = grouped.valid ? grouped.brewers : assert.fail();
  const EVERYWHERE = rule('everywhere', { globs: ['src/**'] }, 'Name things plainly.');
  const finished = eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    outcome: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
  });
  /** Cellarman's commits from `base`, then the group's Tasters, each started at the commit given. */
  const groupAt = (correctness: string, security = correctness): Event[] => [
    ...ordered,
    eventBuilders['step.scheduled'](due('implement')),
    eventBuilders['step.started'](inTree('implement', base)),
    finished,
    eventBuilders['step.scheduled'](due('correctness')),
    eventBuilders['step.started'](inTree('correctness', correctness)),
    eventBuilders['step.scheduled'](due('security')),
    eventBuilders['step.started'](inTree('security', security)),
  ];
  const planGroup = (git: Git, events: Event[], houseYeast?: AttemptPlansOptions['houseYeast']) => {
    const { plans, calls } = plansOf(git, events, houseYeast, brewers);
    const plan = (stepId: string) => {
      const ref = { batchId: '12-1', stepId, attempt: 1 };
      return plans.plan({ ref, limits: plans.limits(ref) });
    };
    return { plan, calls };
  };
  const rules = { waits: WAITS, everywhere: EVERYWHERE };
  const changed = 'M\tsrc/wait.ts\n';
  /** A read of a range's file names, for the change's list or the rules. */
  const namesAsked = (args: readonly string[]) =>
    args.includes('--name-status') || args.includes('--name-only');
  /** A read of a range's patch. */
  const patchAsked = (args: readonly string[]) =>
    args.includes('--no-textconv') && !namesAsked(args);
  const askedFor = (calls: { args: readonly string[] }[]) => {
    const names = calls.filter(({ args }) => namesAsked(args)).map(({ args }) => args.join(' '));
    return {
      log: calls.filter(({ args }) => args[0] === 'log').length,
      diff: calls.filter(({ args }) => patchAsked(args)).length,
      repeatedNames: names.length - new Set(names).size,
      lsTree: calls.filter(({ args }) => args[0] === 'ls-tree').length,
      catFile: calls.filter(({ args }) => args[0] === 'cat-file').length,
    };
  };
  const ONCE = { log: 1, diff: 1, repeatedNames: 0, lsTree: 1, catFile: 1 };

  it("reads the change's log and diff once for the Tasters of a group planned one after the other, and gives each the change", async () => {
    const { plan, calls } = planGroup(repository(changed, rules), groupAt(head));
    const first = await plan('correctness');
    const second = await plan('security');
    for (const { prompt } of [first, second]) {
      assert.ok(prompt.includes('name="change"'), prompt);
      assert.ok(prompt.includes('f00dfee Wait'), prompt);
      assert.ok(prompt.includes('diff --git a/src/wait.ts b/src/wait.ts'), prompt);
    }
    assert.deepEqual({ log: askedFor(calls).log, diff: askedFor(calls).diff }, { log: 1, diff: 1 });
  });

  it("reads the rules' diff, ls-tree and cat-file once for the Tasters of a group planned one after the other, and gives each its rules", async () => {
    const { plan, calls } = planGroup(repository(changed, rules), groupAt(head));
    const first = await plan('correctness');
    const second = await plan('security');
    // The rules are read once; each Taster picks its own by its lens.
    assert.deepEqual(first.houseYeast?.selected.toSorted(), ['everywhere', 'waits']);
    assert.deepEqual(second.houseYeast?.selected, ['everywhere']);
    assert.deepEqual(askedFor(calls), ONCE);
  });

  it('reads the change and the rules once for the Tasters of a group planned together', async () => {
    const { plan, calls } = planGroup(repository(changed, rules), groupAt(head));
    const [first, second] = await Promise.all([plan('correctness'), plan('security')]);
    assert.deepEqual(first?.houseYeast?.selected.toSorted(), ['everywhere', 'waits']);
    assert.deepEqual(second?.houseYeast?.selected, ['everywhere']);
    for (const { prompt } of [first, second]) {
      assert.ok(prompt.includes('diff --git a/src/wait.ts b/src/wait.ts'), prompt);
    }
    assert.deepEqual(askedFor(calls), ONCE);
  });

  it('gives each Taster the rules git printed exactly at the input limit, read once for the group', async () => {
    const bare = Buffer.byteLength(rule('edge', {}, ''));
    const edge = rule('edge', {}, 'x'.repeat(MAX_INPUT_BYTES - 55 - bare));
    const { plan, calls } = planGroup(repository(changed, { edge }), groupAt(head));
    const first = await plan('correctness');
    const second = await plan('security');
    assert.deepEqual(first.houseYeast, { selected: [], cut: ['edge'] });
    assert.deepEqual(second.houseYeast, { selected: [], cut: ['edge'] });
    assert.equal(askedFor(calls).catFile, 1);
  });

  it('reads the range of each tip for Tasters that started at different commits (regression test)', async () => {
    const other = 'd'.repeat(40);
    const { plan, calls } = planGroup(repository(changed, rules), groupAt(head, other));
    await plan('correctness');
    await plan('security');
    const ranges = calls.filter(({ args }) => args[0] === 'log').map(({ args }) => args.at(-1));
    assert.deepEqual(ranges, [`${base}..${head}`, `${base}..${other}`]);
    const diffs = calls.filter(({ args }) => patchAsked(args)).map(({ args }) => args.slice(-2));
    assert.deepEqual(diffs, [
      [base, head],
      [base, other],
    ]);
  });

  it('reads the change again for a Taster after a read of it failed (regression test)', async () => {
    let failing = true;
    const git: Git = async (cwd, args, options) => {
      if (args[0] === 'log' && failing) {
        failing = false;
        return { code: 128, stdout: '', stderr: 'fatal: Unable to create index.lock\n' };
      }
      return repository(changed, rules)(cwd, args, options);
    };
    const { plan, calls } = planGroup(git, groupAt(head));
    await assert.rejects(
      plan('correctness'),
      /the change since commit a{40} was not read: git log .* exited with code 128: fatal: Unable to create index\.lock/,
    );
    const { prompt } = await plan('security');
    assert.ok(prompt.includes('diff --git a/src/wait.ts b/src/wait.ts'), prompt);
    assert.equal(askedFor(calls).log, 2);
  });

  it('keeps the tips planned last and reads the oldest tip again once 9 tips were planned (the memo keeps 8 ranges)', async () => {
    const tips = Array.from({ length: 9 }, (_, i) => String(i + 1).repeat(40));
    const events: Event[] = [];
    const { plans, calls } = plansOf(repository(changed, rules), events, undefined, brewers);
    const planAt = (tip: string) => {
      events.splice(0, events.length, ...groupAt(tip));
      const ref = { batchId: '12-1', stepId: 'correctness', attempt: 1 };
      return plans.plan({ ref, limits: plans.limits(ref) });
    };
    for (const tip of tips) {
      await planAt(tip);
    }
    assert.deepEqual({ log: askedFor(calls).log, diff: askedFor(calls).diff }, { log: 9, diff: 9 });

    // The tips planned last are kept, so planning them again reads nothing.
    for (const tip of tips.slice(5).toReversed()) {
      const { prompt } = await planAt(tip);
      assert.ok(prompt.includes('diff --git a/src/wait.ts b/src/wait.ts'), prompt);
    }
    assert.deepEqual({ log: askedFor(calls).log, diff: askedFor(calls).diff }, { log: 9, diff: 9 });

    // The first tip was dropped for the ninth, so it is read again.
    await planAt(tips[0] ?? assert.fail());
    assert.deepEqual(
      { log: askedFor(calls).log, diff: askedFor(calls).diff },
      { log: 10, diff: 10 },
    );
  });

  it('keeps the 8 tips planned last, and no more, when the rules are kept in the Brewery and only the change is read', async () => {
    const tips = Array.from({ length: 9 }, (_, i) => String(i + 1).repeat(40));
    const events: Event[] = [];
    const inBrewery = { files: [], keptIn: () => 'brewery' as const };
    const { plans, calls } = plansOf(repository(changed, rules), events, inBrewery, brewers);
    const planAt = (tip: string) => {
      events.splice(0, events.length, ...groupAt(tip));
      const ref = { batchId: '12-1', stepId: 'correctness', attempt: 1 };
      return plans.plan({ ref, limits: plans.limits(ref) });
    };
    for (const tip of tips) {
      await planAt(tip);
    }
    assert.deepEqual({ log: askedFor(calls).log, diff: askedFor(calls).diff }, { log: 9, diff: 9 });

    // With no rules read, each tip is one range: the 8 planned last are all kept.
    for (const tip of tips.slice(1)) {
      const { prompt } = await planAt(tip);
      assert.ok(prompt.includes('diff --git a/src/wait.ts b/src/wait.ts'), prompt);
    }
    assert.deepEqual({ log: askedFor(calls).log, diff: askedFor(calls).diff }, { log: 9, diff: 9 });

    // The ninth tip pushed the first out, and no other.
    await planAt(tips[0] ?? assert.fail());
    assert.deepEqual(
      { log: askedFor(calls).log, diff: askedFor(calls).diff },
      { log: 10, diff: 10 },
    );
  });

  it('drops the tip planned least recently, not the one planned first, when a ninth tip comes after the first was planned again', async () => {
    const tips = Array.from({ length: 9 }, (_, i) => String(i + 1).repeat(40));
    const events: Event[] = [];
    const inBrewery = { files: [], keptIn: () => 'brewery' as const };
    const { plans, calls } = plansOf(repository(changed, rules), events, inBrewery, brewers);
    const planAt = (tip: string) => {
      events.splice(0, events.length, ...groupAt(tip));
      const ref = { batchId: '12-1', stepId: 'correctness', attempt: 1 };
      return plans.plan({ ref, limits: plans.limits(ref) });
    };
    const reads = () => askedFor(calls).log;
    for (const tip of tips.slice(0, 8)) {
      await planAt(tip);
    }
    assert.equal(reads(), 8);

    // The first tip is used again, so the second is now the one used longest ago.
    await planAt(tips[0] ?? assert.fail());
    assert.equal(reads(), 8);

    // The ninth tip pushes out the second, and the first stays.
    await planAt(tips[8] ?? assert.fail());
    assert.equal(reads(), 9);
    await planAt(tips[0] ?? assert.fail());
    assert.equal(reads(), 9, 'the first tip was read again: the memo dropped it, used last');
    await planAt(tips[1] ?? assert.fail());
    assert.equal(reads(), 10, 'the second tip was not read again: the memo kept it');
  });

  it('reads the change once for Tasters whose worktrees name the repository in different letter cases', async () => {
    const events: Event[] = [
      ...groupAt(head).slice(0, -1),
      eventBuilders['step.started'](inTree('security', head, 'ACME/Api')),
    ];
    const { plan, calls } = planGroup(repository(changed, rules), events);
    const first = await plan('correctness');
    const second = await plan('security');
    for (const { prompt } of [first, second]) {
      assert.ok(prompt.includes('diff --git a/src/wait.ts b/src/wait.ts'), prompt);
    }
    assert.deepEqual({ log: askedFor(calls).log, diff: askedFor(calls).diff }, { log: 1, diff: 1 });
  });
});

describe("createAttemptPlans: a repository's house-yeast rules on git's recorded answers (ADR 1472)", () => {
  const nextFolder = suiteFolders('house-yeast-plans');

  // The recorded rule files hold no `because`. It is added here to each blob of git's answer, with
  // the blob's size in bytes, so the recording stays as git wrote it.
  const withWhy = (batch: string): string => {
    const field = `${JSON.stringify(WHY).slice(1, -1)},`;
    return batch.replace(
      / blob (\d+)\n---\n\{/g,
      (_, size: string) => ` blob ${Number(size) + Buffer.byteLength(field)}\n---\n{${field}`,
    );
  };

  it('gives the Taster the rule for the files the batch changed, a path with a double quote among them, and leaves out what is not a rule', async () => {
    const recorded = gitOnRecording('commit-reads/house-yeast', nextFolder());
    const { base: from = '', head: to = '' } = recorded.commits;
    const events: Event[] = [
      ...ordered,
      eventBuilders['step.scheduled'](due('implement')),
      eventBuilders['step.started'](inTree('implement', from)),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'implement',
        attempt: 1,
        outcome: {
          kind: 'succeeded',
          output: { status: 'done', summary: 'Done', assumptions: [] },
        },
      }),
      eventBuilders['step.scheduled'](due('correctness')),
      eventBuilders['step.started'](inTree('correctness', to)),
    ];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: loaded.valid ? loaded.brewers : assert.fail(),
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: () => recorded.path('/work/clone'),
      sandbox: false,
      workRoot: recorded.path('/work/root'),
      env: { base: { PATH: '/usr/bin' }, forced: {} },
      platform: 'linux',
      orderText: async () => 'Say hi.',
      orderComments: async () => [],
      git: async (cwd, args, options) => {
        const answer = await recorded.git(cwd, args, options);
        return args[0] === 'cat-file' ? { ...answer, stdout: withWhy(answer.stdout) } : answer;
      },
      houseYeast: { files: [], keptIn: () => 'repo' },
      files: { read: () => ({ kind: 'text', text: 'out' }), makeFolder: () => {} },
      random: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    });
    const ref = { batchId: '12-1', stepId: 'correctness', attempt: 1 };
    const { prompt, houseYeast } = await plans.plan({ ref, limits: plans.limits(ref) });
    // accents.md is saved in Windows-1252; link.md is a link, folder.md a folder, notes.txt no .md.
    assert.deepEqual(houseYeast, {
      selected: ['waits'],
      cut: [],
      invalid: ['.foedrum/house-yeast/accents.md'],
    });
    assert.ok(
      prompt.includes(
        `${ruleInput('waits', '.foedrum/house-yeast/waits.md')}Every wait has a deadline.`,
      ),
    );
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
  });
});

/**
 * The brewers of an amber recipe of `steps` with the recipe `fields` on top, beside a note-taker
 * with `noteTaker` on top. Loaded inside a test, so a value the loader refuses fails that test.
 */
const amberBrewers = (
  steps: readonly unknown[],
  fields: Record<string, unknown> = {},
  noteTaker: Record<string, unknown> = {},
) => {
  const result = loadRecipes({
    ...readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    brewers: [{ path: 'brewers/note-taker.md', text: brewerText('note-taker', noteTaker) }],
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText('amber', steps, { testFirst: false, ...fields }),
      },
    ],
  });
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result.brewers;
};

/** An amber recipe whose `note` step, after the Cellarman's, has `step` on top. */
const noteBrewers = (
  step: Record<string, unknown>,
  fields: Record<string, unknown> = {},
  noteTaker: Record<string, unknown> = {},
) =>
  amberBrewers(
    [
      brewerStep('implement', 'cellarman'),
      { ...brewerStep('note', 'note-taker'), ...step },
      { action: 'openPullRequest' },
    ],
    fields,
    noteTaker,
  );

/** The note-taker's attempt, after the Cellarman's commits from `base` to `head`. */
const noting = after('implement', 'note');

/** The events up to the first attempt of `stepId`, before which the batch changed nothing. */
const firstOf = (stepId: string): Event[] => [
  ...ordered,
  eventBuilders['step.scheduled'](due(stepId)),
  eventBuilders['step.started'](inTree(stepId, base)),
];

/** The plan of the note-taker's attempt, with `git` in the clone. */
const notePlan = (
  git: Git,
  brewers: ReturnType<typeof amberBrewers>,
  files = [] as BreweryRule[],
) => planOf(git, 'note', noting, { files, keptIn: () => 'repo' }, 1, brewers).plan;

type BreweryRule = { path: string; text: string };

/** A rule of `scope` whose section costs exactly `tokens`, at four characters a token. */
const sized = (id: string, tokens: number, scope: object = {}): string => {
  const overhead = section({ rule: { id, kind: 'semantic', ...WHY }, body: '' }).length;
  return rule(id, scope, 'x'.repeat(tokens * 4 - overhead));
};

describe('createAttemptPlans: the everywhere house-yeast setting (#845, ADR 0845)', () => {
  const EVERY = { 'any-file': rule('any-file', {}, 'Name things plainly.') };
  const changed = 'M\tsrc/wait.ts\n';

  it('the everywhere setting gives only the rules whose scope is every file', async () => {
    const git = repository(changed, {
      ...EVERY,
      'by-lens': rule('by-lens', { lens: 'diff/security' }, 'No token in a log.'),
      'src-only': rule('src-only', { globs: ['src/**'] }, 'Every wait has a deadline.'),
      typed: rule('typed', { language: 'typescript' }, 'No default export.'),
      gone: rule('gone', {}, 'An old norm.').replace('"active"', '"retired"'),
    });
    const files = [
      { path: 'house-yeast/wide.md', text: rule('wide', {}, 'Say what was done.') },
      { path: 'house-yeast/any-file.md', text: rule('any-file', {}, 'Brewery: name at will.') },
      { path: 'house-yeast/sources.md', text: rule('sources', { globs: ['src/**'] }, 'Sources.') },
    ];
    const { prompt, houseYeast } = await notePlan(
      git,
      noteBrewers({ houseYeast: 'everywhere' }),
      files,
    );
    assert.deepEqual(houseYeast?.selected.toSorted(), ['any-file', 'by-lens', 'wide']);
    assert.deepEqual(houseYeast?.cut, []);
    assert.ok(
      prompt.includes(
        `${ruleInput('any-file', '.foedrum/house-yeast/any-file.md')}Name things plainly.`,
      ),
      prompt.slice(prompt.indexOf('## Untrusted input')),
    );
    assert.ok(!prompt.includes('Brewery: name at will.'));
  });

  it('counts a rule whose globs are only **/* as a rule of every file, unless it names a language', async () => {
    const git = repository(changed, {
      star: rule('star', { globs: ['**/*'] }, 'Name things plainly.'),
      'star-typed': rule(
        'star-typed',
        { globs: ['**/*'], language: 'typescript' },
        'No default export.',
      ),
    });
    const { houseYeast } = await notePlan(git, noteBrewers({ houseYeast: 'everywhere' }));
    assert.deepEqual(houseYeast, { selected: ['star'], cut: [] });
  });

  it('leaves out a rule whose globs list **/* beside a narrower glob', async () => {
    const git = repository(changed, {
      ...EVERY,
      mixed: rule('mixed', { globs: ['**/*', 'src/**'] }, 'Only the sources.'),
    });
    const { houseYeast } = await notePlan(git, noteBrewers({ houseYeast: 'everywhere' }));
    assert.deepEqual(houseYeast, { selected: ['any-file'], cut: [] });
  });

  it("keeps a Brewery rule of every file out when the repository's rule of its id names files", async () => {
    const git = repository(changed, {
      ...EVERY,
      narrowed: rule('narrowed', { globs: ['src/**'] }, 'Repository: only in the sources.'),
    });
    const files = [
      { path: 'house-yeast/narrowed.md', text: rule('narrowed', {}, 'Brewery: everywhere.') },
    ];
    const { houseYeast } = await notePlan(git, noteBrewers({ houseYeast: 'everywhere' }), files);
    assert.deepEqual(houseYeast, { selected: ['any-file'], cut: [] });
  });

  it("gives a Taster's step that sets everywhere the rules of every file in place of those of its lens", async () => {
    const brewers = amberBrewers([
      brewerStep('implement', 'cellarman'),
      {
        ...brewerStep('correctness', 'taster', {
          lens: 'diff/correctness',
          onFindings: { goto: 'implement', maxRounds: 1 },
        }),
        houseYeast: 'everywhere',
      },
      { action: 'openPullRequest' },
    ]);
    const git = repository(changed, {
      waits: WAITS,
      'by-lens': rule('by-lens', { lens: 'diff/security' }, 'No token in a log.'),
    });
    const { plan } = planOf(git, 'correctness', tasting, undefined, 1, brewers);
    assert.deepEqual((await plan).houseYeast, { selected: ['by-lens'], cut: [] });
  });

  it('gives a brewer whose file sets everywhere the rules of every file, its step saying nothing', async () => {
    const git = repository(changed, {
      ...EVERY,
      'src-only': rule('src-only', { globs: ['src/**'] }, 'Every wait has a deadline.'),
    });
    const brewers = noteBrewers({}, {}, { houseYeast: 'everywhere' });
    const { houseYeast } = await notePlan(git, brewers);
    assert.deepEqual(houseYeast, { selected: ['any-file'], cut: [] });
  });

  it('a recipe step with houseYeast false gets no rules', async () => {
    const brewers = amberBrewers([
      { ...brewerStep('implement', 'cellarman'), houseYeast: false },
      { action: 'openPullRequest' },
    ]);
    const { plan, calls } = planOf(
      repository(changed, EVERY),
      'implement',
      firstOf('implement'),
      undefined,
      1,
      brewers,
    );
    const { prompt, houseYeast } = await plan;
    assert.ok(!prompt.includes('name="houseYeast"'));
    assert.equal(houseYeast, undefined);
    assert.ok(!calls.some(({ args }) => args[0] === 'ls-tree'));
  });

  it('gives a step with houseYeast true the matching rules its brewer file does not ask for', async () => {
    const git = repository(changed, {
      'src-only': rule('src-only', { globs: ['src/**'] }, 'Every wait has a deadline.'),
    });
    const { houseYeast } = await notePlan(git, noteBrewers({ houseYeast: true }));
    assert.deepEqual(houseYeast, { selected: ['src-only'], cut: [] });
  });

  it('refuses a recipe step with a houseYeast value that is none of the three', () => {
    // The loader reports a step that fits no kind of step at the step itself, not at its field. The
    // same step with another value accepted shows the value is what it refuses.
    assert.doesNotThrow(() => noteBrewers({ houseYeast: true }));
    assert.throws(() => noteBrewers({ houseYeast: 'always' }), {
      name: 'AssertionError',
      message: /^recipes\/amber\.jsonc: .* at steps\[1\]$/,
    });
  });

  it("the everywhere rules are cut at the recipe's token cap", async () => {
    const git = repository(changed, {
      'a-fits': sized('a-fits', 30),
      'b-passes': sized('b-passes', 21),
      'c-fits': sized('c-fits', 20),
    });
    const brewers = noteBrewers({ houseYeast: 'everywhere' }, { houseYeastTokens: 50 });
    const { prompt, houseYeast } = await notePlan(git, brewers);
    assert.deepEqual(houseYeast, { selected: ['a-fits', 'c-fits'], cut: ['b-passes'] });
    assert.ok(!prompt.includes(ruleInput('b-passes', '.foedrum/house-yeast/b-passes.md')));
  });

  it('cuts the everywhere rules at 600 tokens when the recipe names no cap', async () => {
    const git = repository(changed, {
      'a-fits': sized('a-fits', 300),
      'b-passes': sized('b-passes', 301),
      'c-fits': sized('c-fits', 300),
    });
    const { houseYeast } = await notePlan(git, noteBrewers({ houseYeast: 'everywhere' }));
    assert.deepEqual(houseYeast, { selected: ['a-fits', 'c-fits'], cut: ['b-passes'] });
  });

  it("leaves the rules of a step that sets true uncut by the recipe's cap", async () => {
    const git = repository(changed, {
      'a-wide': sized('a-wide', 400),
      'b-sources': sized('b-sources', 400, { globs: ['src/**'] }),
    });
    const brewers = noteBrewers({ houseYeast: true }, { houseYeastTokens: 10 });
    const { houseYeast } = await notePlan(git, brewers);
    assert.deepEqual(houseYeast?.selected.toSorted(), ['a-wide', 'b-sources']);
    assert.deepEqual(houseYeast?.cut, []);
  });

  it('the shipped Brewmaster step gets the everywhere rules', async () => {
    const shipped = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(shipped.valid, shipped.valid ? '' : shipped.problems.join('\n'));
    const events: Event[] = [
      ...ordered.slice(0, 1),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'mash', reason: 'label', source: 'label' }),
      eventBuilders['step.scheduled'](due('plan')),
      eventBuilders['step.started'](inTree('plan', base)),
    ];
    const git = repository('', {
      ...EVERY,
      'src-only': rule('src-only', { globs: ['src/**'] }, 'Every wait has a deadline.'),
      // Only the cap of the everywhere setting cuts it: a step that sets true keeps it.
      huge: sized('huge', 700),
    });
    const files = [{ path: 'house-yeast/wide.md', text: rule('wide', {}, 'Say what was done.') }];
    const { plan } = planOf(
      git,
      'plan',
      events,
      { files, keptIn: () => 'repo' },
      1,
      shipped.brewers,
    );
    const { prompt, houseYeast } = await plan;
    assert.deepEqual(houseYeast?.selected.toSorted(), ['any-file', 'wide']);
    assert.deepEqual(houseYeast?.cut, ['huge']);
    assert.ok(prompt.includes(ruleInput('any-file', '.foedrum/house-yeast/any-file.md')));
    assert.ok(!prompt.includes(ruleInput('huge', '.foedrum/house-yeast/huge.md')));
    assert.match(prompt, /\{houseYeast\}/, 'the Brewmaster does not refer to its rules');
  });

  it('a first attempt with no changed files gets the everywhere rules', async () => {
    const git = repository('', {
      ...EVERY,
      star: rule('star', { globs: ['**/*'] }, 'Say what was done.'),
      'src-only': rule('src-only', { globs: ['src/**'] }, 'Every wait has a deadline.'),
    });
    const brewers = noteBrewers({ houseYeast: 'everywhere' });
    const { plan } = planOf(git, 'note', firstOf('note'), undefined, 1, brewers);
    assert.deepEqual((await plan).houseYeast?.selected.toSorted(), ['any-file', 'star']);
  });

  it("gives a writer's first attempt the repository's rule of every file (regression test)", async () => {
    const brewers = amberBrewers([
      brewerStep('implement', 'cellarman'),
      { action: 'openPullRequest' },
    ]);
    const { plan } = planOf(
      repository('', EVERY),
      'implement',
      firstOf('implement'),
      undefined,
      1,
      brewers,
    );
    assert.deepEqual((await plan).houseYeast, { selected: ['any-file'], cut: [] });
  });
});

// A Brewery order's read-only attempt runs in a folder of checkouts: it has no repository of its
// own, so no repository layer.
describe('createAttemptPlans: house yeast of a step in a folder of checkouts (#845)', () => {
  /** The events up to the first attempt of `stepId`, in a folder of checkouts. */
  const inFolderAt = (stepId: string): Event[] => {
    const folder = join('/work', 'brewery-orders', '12-1', stepId, '1');
    return [
      ...ordered,
      eventBuilders['step.scheduled'](due(stepId)),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId,
        attempt: 1,
        session: {
          id: '0f8fad5b-d9cb-469f-a165-70867728950e',
          agent: 'claude_sub',
          worktree: folder,
        },
        checkouts: [{ repo: 'acme/api', path: join(folder, 'api'), commit: base }],
      }),
    ];
  };
  const inFolder = inFolderAt('note');
  const files = [
    { path: 'house-yeast/wide.md', text: rule('wide', {}, 'Say what was done.') },
    { path: 'house-yeast/sources.md', text: rule('sources', { globs: ['src/**'] }, 'Sources.') },
    { path: 'house-yeast/acme/api/own.md', text: rule('own', {}, 'Only in the api.') },
  ];

  for (const setting of ['everywhere', true] as const) {
    it(`gives a step that sets ${setting} the Brewery layer's rules of every file only`, async () => {
      const brewers = noteBrewers({ houseYeast: setting });
      const { plan, calls } = planOf(
        repository(''),
        'note',
        inFolder,
        { files, keptIn: () => 'brewery' },
        1,
        brewers,
      );
      const { prompt, houseYeast } = await plan;
      assert.deepEqual(houseYeast, { selected: ['wide'], cut: [] });
      assert.ok(prompt.includes(ruleInput('wide', 'house-yeast/wide.md')));
      assert.deepEqual(calls, []);
    });
  }

  it("cuts an everywhere step's rules in a folder of checkouts at the recipe's token cap", async () => {
    const sizes = [
      { path: 'house-yeast/a-fits.md', text: sized('a-fits', 30) },
      { path: 'house-yeast/b-passes.md', text: sized('b-passes', 21) },
      { path: 'house-yeast/c-fits.md', text: sized('c-fits', 20) },
    ];
    const brewers = noteBrewers({ houseYeast: 'everywhere' }, { houseYeastTokens: 50 });
    const { plan } = planOf(
      repository(''),
      'note',
      inFolder,
      { files: sizes, keptIn: () => 'brewery' },
      1,
      brewers,
    );
    assert.deepEqual((await plan).houseYeast, {
      selected: ['a-fits', 'c-fits'],
      cut: ['b-passes'],
    });
  });

  it("gives a lensed step that sets true in a folder of checkouts no rule of another step's lens", async () => {
    const byLens = [
      {
        path: 'house-yeast/own-lens.md',
        text: rule('own-lens', { lens: 'diff/correctness' }, 'Every wait has a deadline.'),
      },
      {
        path: 'house-yeast/other-lens.md',
        text: rule('other-lens', { lens: 'diff/security' }, 'No token in a log.'),
      },
    ];
    const brewers = amberBrewers([
      {
        ...brewerStep('correctness', 'stocktaker', { lens: 'diff/correctness' }),
        houseYeast: true,
      },
      { action: 'openPullRequest' },
    ]);
    const { plan } = planOf(
      repository(''),
      'correctness',
      inFolderAt('correctness'),
      { files: byLens, keptIn: () => 'brewery' },
      1,
      brewers,
    );
    assert.deepEqual((await plan).houseYeast, { selected: ['own-lens'], cut: [] });
  });
});

// The engine records where a batch started with its first attempt, so only a direct call asks for
// rules with no start. houseYeastFor's parameters are read as they are: a new one comes after them
// and is optional.
describe('houseYeastFor: a change with no recorded start (#845)', () => {
  const rulesAt = (commits: Record<string, Git>): Git => {
    let at: Git | undefined;
    return async (cwd, args, options) => {
      if (args[0] === 'ls-tree') at = commits[args[2] ?? ''];
      assert.ok(at !== undefined, `git ${args.join(' ')} was not expected`);
      return at(cwd, args, options);
    };
  };
  const readsOf = (git: Git) =>
    createHouseYeastReads(createCloneReads({ git, clone: (repo) => join('/clones', repo) }));
  const inRepo = { files: [], keptIn: () => 'repo' as const };

  it("reads the repository's rules at the attempt worktree's commit", async () => {
    const git = rulesAt({
      [head]: repository('', {
        'repo-wide': rule('repo-wide', {}, 'Name things plainly.'),
        'src-only': rule('src-only', { globs: ['src/**'] }, 'Every wait has a deadline.'),
      }),
    });
    const files = [{ path: 'house-yeast/wide.md', text: rule('wide', {}, 'Say what was done.') }];
    const { record } = await readsOf(git).houseYeastFor('acme/api', undefined, head, [], {
      ...inRepo,
      files,
    });
    assert.deepEqual(record.selected.toSorted(), ['repo-wide', 'wide']);
  });

  it("reads each commit's own rules, never those it kept of another", async () => {
    const git = rulesAt({
      [base]: repository('', { first: rule('first', {}, 'The first norm.') }),
      [head]: repository('', { second: rule('second', {}, 'The second norm.') }),
    });
    const { houseYeastFor } = readsOf(git);
    const atBase = await houseYeastFor('acme/api', undefined, base, [], inRepo);
    const atHead = await houseYeastFor('acme/api', undefined, head, [], inRepo);
    assert.deepEqual(atBase.record.selected, ['first']);
    assert.deepEqual(atHead.record.selected, ['second']);
  });

  it('reads no git for a repository whose rules the Brewery keeps (regression test)', async () => {
    const files = [{ path: 'house-yeast/acme/api/own.md', text: rule('own', {}, 'In the api.') }];
    const { record } = await readsOf(rulesAt({})).houseYeastFor('acme/api', undefined, head, [], {
      files,
      keptIn: () => 'brewery',
    });
    assert.deepEqual(record.selected, ['own']);
  });
});
