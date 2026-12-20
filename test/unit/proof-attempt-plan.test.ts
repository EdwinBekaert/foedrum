// The plan of a prove attempt: it runs the brewer of the attempt it proves, in its own
// worktree, with that attempt's inputs made again from the state branch and its comment mark, and
// with the rules that attempt was given plus the proposal it proves, never the rules of the worktree.
// The files, the order's text, its comments and git are fakes; no process starts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { OrderComment } from '../../src/github/order-text.ts';
import type { Event, HeardComments } from '../../src/schemas/events.ts';
import type { Lesson } from '../../src/schemas/lesson.ts';
import type { Git, GitOptions } from '../../src/workspace/git.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { WHY } from '../helpers/rule-why.ts';

const workRoot = join('/root');
const stateRoot = join(workRoot, 'state');
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const body = 'Add a --json flag.';
// A prompt's nonce, built at run time: a literal of that length reads as a key.
const nonce = 'ab'.repeat(16);
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const proposal = 'poll-needs-a-deadline';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/amber.jsonc',
      text: recipeText('amber', [brewerStep('draft', 'drafter'), brewerStep('note', 'scribe')], {
        testFirst: false,
      }),
    },
    {
      path: 'recipes/learn.jsonc',
      text: recipeText('learn', [
        brewerStep('crop', 'cropper', { chooses: 'proposals' }),
        { id: 'prove', prove: 'crop' },
        brewerStep('act', 'maltster'),
      ]),
    },
  ],
  brewers: [
    {
      path: 'brewers/drafter.md',
      text: brewerText('drafter', { output: { doc: 'draft.md', schema: 'outDoc' } }),
    },
    {
      // The source's brewer: it asks for the order, the draft and the house-yeast rules.
      path: 'brewers/scribe.md',
      text: brewerText('scribe', {
        houseYeast: true,
        output: { doc: 'note.md', schema: 'outDoc' },
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'draft', from: 'step:draft' },
        ],
      }),
    },
    {
      path: 'brewers/cropper.md',
      text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
    },
    { path: 'brewers/maltster.md', text: brewerText('maltster') },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const hour = (h: number) => `2026-10-15T${String(h).padStart(2, '0')}:00:00.000Z`;
const treeOf = (batchId: string, stepId: string, attempt: number) =>
  join('/work', `${batchId}-${stepId}-${attempt}`);
const heard = (id: number): HeardComments => ({ repo: 'acme/brewery', issue: 12, id });
const comment = (id: number): OrderComment => ({
  repo: 'acme/brewery',
  issue: 12,
  id,
  by: 'ada',
  association: 'OWNER',
  at: '2026-11-05T19:44:00Z',
  text: `Comment ${id}.`,
});

/** Attempt `attempt` of `stepId` of `batchId`, started at hour `from` in its own worktree at `commit`. */
const ran = (
  batchId: string,
  stepId: string,
  attempt: number,
  { from, to, commit, mark }: { from: number; to?: number; commit: string; mark?: HeardComments[] },
): Event[] => {
  const ref = { batchId, stepId, attempt };
  const path = treeOf(batchId, stepId, attempt);
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at: hour(from),
      session: { id: sessionId, agent: 'claude_sub', worktree: path },
      worktree: {
        repo: 'acme/api',
        path,
        branch: `foedrum/${batchId}/${stepId}/${attempt}`,
        commit,
      },
    }),
    ...(to === undefined
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref,
            at: hour(to),
            outcome: { kind: 'succeeded', output: null },
            ...(mark === undefined ? {} : { commentsHeard: mark }),
          }),
        ]),
  ];
};

/**
 * The source: batch 12-1 of recipe amber, whose change started at `base`; its note#1 ran at `head`
 * after the first round of the draft and heard the comments up to #5, and a second round of the
 * draft succeeded after it.
 */
const source: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'amber', reason: 'label' }),
  ...ran('12-1', 'draft', 1, { from: 9, to: 10, commit: base }),
  ...ran('12-1', 'note', 1, { from: 11, to: 12, commit: head, mark: [heard(5)] }),
  ...ran('12-1', 'draft', 2, { from: 13, to: 14, commit: head }),
];

const lesson = (id: string, text: string, why: { because: string } = WHY): Lesson => ({
  id,
  text,
  kind: 'rule',
  sources: [{ batch: '12-1', step: 'note', attempt: 1 }],
  repo: 'acme/api',
  scope: { globs: ['src/**'] },
  ruleKind: 'semantic',
  recipe: 'amber',
  ...why,
});

/**
 * The Brewery batch b1 of recipe learn: its crop#1 asked a list of `lessons`, and its prove#1 proves
 * the proposal `proves` as it ran note#1 of the source, in a worktree of its own at the commit that
 * attempt started at.
 */
const proving = (lessons: readonly Lesson[], proves = proposal): Event[] => {
  const proveRef = { batchId: 'b1', stepId: 'prove', attempt: 1 };
  const path = treeOf('b1', 'prove', 1);
  const question = {
    q: 'Which of these should become rules?',
    options: [...lessons.map(({ id }) => id), 'none'],
    recommended: 'none',
    whyBlocking: 'A person accepts a rule',
    lessons: [...lessons],
    rules: lessons.map(({ id }) => ({ id, recipe: 'amber' })),
  };
  return [
    eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1, deadlineAt }),
    eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: hour(15) }),
    eventBuilders['step.finished']({
      batchId: 'b1',
      stepId: 'crop',
      attempt: 1,
      at: hour(15),
      outcome: { kind: 'needs_input', questions: [question] },
    }),
    eventBuilders['step.scheduled']({ ...proveRef, deadlineAt }),
    proofChosenEvent({
      ...proveRef,
      proposal: proves,
      source: { batch: '12-1', step: 'note', attempt: 1 },
    }),
    eventBuilders['step.started']({
      ...proveRef,
      at: hour(16),
      session: { id: sessionId, agent: 'claude_sub', worktree: path },
      worktree: { repo: 'acme/api', path, branch: 'foedrum/b1/prove/1', commit: head },
    }),
  ];
};

const wanted = lesson(proposal, 'A poll needs a deadline');
const other = lesson('other-rule', 'Name every constant');

const rule = (id: string, scope: object, text: string): string =>
  `---\n${JSON.stringify({ id, scope, kind: 'semantic', source: 'review of #7', ...WHY, created: '2026-10-01', status: 'active' })}\n---\n${text}\n`;
const WAITS = rule('waits', { globs: ['src/**'] }, 'Every wait has a deadline.');
const DOCS = rule('docs-tone', { globs: ['docs/**'] }, 'One sentence per line.');
const NEWER = rule('newer', { globs: ['src/**'] }, 'Added by the batch in its worktree.');

/** The rule files of the repository at each commit, and the files the change from base to head touched. */
const rulesAt: Record<string, Record<string, string>> = {
  [base]: { waits: WAITS, 'docs-tone': DOCS },
  [head]: { waits: WAITS, 'docs-tone': DOCS, newer: NEWER },
};

/** git in the clone, as it answered once: the changed files, the rule files at a commit, their text. */
const repository = (): Git => {
  const texts = new Map<string, string>();
  return async (_cwd, args, options) => {
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (args.includes('--name-status')) return ok('M\0src/wait.ts\0');
    if (args[0] === 'ls-tree') {
      const at = args[2] ?? '';
      return ok(
        Object.entries(rulesAt[at] ?? {})
          .map(([id, text]) => {
            const blob = createHash('sha1').update(`${at}/${id}`).digest('hex');
            texts.set(blob, text);
            return `100644 blob ${blob}\t.foedrum/house-yeast/${id}.md\0`;
          })
          .join(''),
      );
    }
    if (args[0] === 'cat-file') {
      const asked = (options?.stdin ?? '').split('\n').filter((line) => line !== '');
      return ok(
        asked
          .map((blob) => {
            const text = texts.get(blob) ?? '';
            return `${blob} blob ${Buffer.byteLength(text)}\n${text}\n`;
          })
          .join(''),
      );
    }
    return ok('');
  };
};

const copy = (text: string): OutDocRead => ({ kind: 'text', text });
const keptAs = (stepId: string, attempt: number) =>
  join(stateRoot, 'batches', '12-1', `${stepId}-${attempt}.md`);
const kept: Record<string, OutDocRead> = {
  [keptAs('draft', 1)]: copy('# Draft of the first round'),
  [keptAs('draft', 2)]: copy('# Draft of the second round'),
};

const setup = (events: Event[]) => {
  const reads: { file: string; root: string }[] = [];
  const gitCalls: { cwd: string; args: readonly string[]; options?: GitOptions }[] = [];
  const git = repository();
  const plans = createAttemptPlans({
    state: () => fold(events),
    brewers: loaded.brewers,
    models: claudeModels({ standard: 'claude-sonnet-5-5' }),
    repoTools: () => [],
    clone: (repo) => join('/clones', repo),
    sandbox: false,
    workRoot,
    env: { base: {}, forced: {} },
    platform: 'linux',
    orderText: async () => body,
    orderComments: async () => [comment(4), comment(5), comment(6)],
    git: (cwd, args, options) => {
      gitCalls.push({ cwd, args, ...(options === undefined ? {} : { options }) });
      return git(cwd, args, options);
    },
    houseYeast: { files: [], keptIn: () => 'repo' },
    files: {
      read: (file, _maxBytes, root) => {
        reads.push({ file, root });
        return kept[file] ?? { kind: 'missing' };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.from(nonce, 'hex'),
  });
  return { plans, reads, gitCalls };
};

const proveRef = { batchId: 'b1', stepId: 'prove', attempt: 1 };
const planOf = (events: Event[]) => {
  const { plans, reads, gitCalls } = setup(events);
  return { plan: plans.plan({ ref: proveRef, limits: plans.limits(proveRef) }), reads, gitCalls };
};

/** The input blocks of a prompt named `name`: each one's source label and text. */
const blocksOf = (prompt: string, name: string) =>
  [
    ...prompt.matchAll(
      new RegExp(
        `<untrusted-input-${nonce} source="([^"]*)" name="${name}">\\n([\\s\\S]*?)\\n</untrusted-input-${nonce}>`,
        'g',
      ),
    ),
  ].map(([, label = '', text = '']) => ({ label, text }));

/** The ids of the rules a prompt holds, in its order. */
const ruleIds = (prompt: string): string[] =>
  blocksOf(prompt, 'houseYeast').map(
    ({ label }) => /^house-yeast rule ([^,]+), file /.exec(label)?.[1] ?? label,
  );

describe("createAttemptPlans: a prove attempt runs its source's brewer (ADR 1192g)", () => {
  it("takes the out doc and the limits of the brewer of the attempt it proves, not of its own step's", () => {
    const { plans } = setup([...source, ...proving([wanted])]);
    assert.equal(plans.outDoc(proveRef), 'note.md');
    assert.equal(plans.limits(proveRef).outDoc.file, 'note.md');
  });

  it("plans it in the worktree the driver made for it, which the source's recorded worktree is not", async () => {
    const { plan } = planOf([...source, ...proving([wanted])]);
    assert.equal((await plan).cwd, treeOf('b1', 'prove', 1));
  });
});

describe("createAttemptPlans: a prove attempt's inputs are those of the attempt it proves, made again (ADR 1192g)", () => {
  it('reads the order and the comments up to the highest id the source heard, and none after it', async () => {
    const { plan } = planOf([...source, ...proving([wanted])]);
    const { prompt, commentsHeard } = await plan;
    // Each comment of the order is an input named `order` too: the body is the one block that holds it.
    const orderTexts = blocksOf(prompt, 'order').map(({ text }) => text);
    assert.equal(orderTexts.filter((text) => text.includes(body)).length, 1);
    assert.ok(
      orderTexts.some((text) => text.includes('Comment 5.')),
      'the comment the source heard last is missing',
    );
    assert.ok(
      !prompt.includes('Comment 6.'),
      'a comment the source never heard reached the prompt',
    );
    assert.deepEqual(commentsHeard, [heard(5)]);
  });

  it('reads the step input from the state branch copy of the attempt the source read, not a later round', async () => {
    const { plan, reads } = planOf([...source, ...proving([wanted])]);
    const { prompt } = await plan;
    assert.deepEqual(
      blocksOf(prompt, 'draft').map(({ text }) => text),
      ['# Draft of the first round'],
    );
    assert.deepEqual(reads, [{ file: keptAs('draft', 1), root: stateRoot }]);
  });
});

describe('createAttemptPlans: a prove attempt refuses a source whose reads the rebuild cannot make again (ADR 1192g)', () => {
  const digest = 'c'.repeat(64);
  /** The source, with the inputs its note#1 recorded reading, by name and in order, before it finished. */
  const sourceThatRead = (names: readonly string[]): Event[] =>
    source.flatMap((event) =>
      event.type === 'step.started' && event.stepId === 'note' && event.attempt === 1
        ? [
            event,
            eventBuilders['attempt.read']({
              batchId: '12-1',
              stepId: 'note',
              attempt: 1,
              inputs: names.map((name) => ({ name, digest })),
            }),
          ]
        : [event],
    );

  it('plans a source that read exactly the inputs its brewer file declares', async () => {
    const { plan } = planOf([...sourceThatRead(['order', 'draft']), ...proving([wanted])]);
    const { prompt } = await plan;
    assert.deepEqual(
      blocksOf(prompt, 'draft').map(({ text }) => text),
      ['# Draft of the first round'],
    );
  });

  it('plans a source that was given the reason of a retry, leaving that input out (ADR 1797c)', async () => {
    const { plan } = planOf([...sourceThatRead(['order', 'draft', 'retry']), ...proving([wanted])]);
    const { prompt } = await plan;
    assert.deepEqual(blocksOf(prompt, 'retry'), []);
    assert.deepEqual(
      blocksOf(prompt, 'draft').map(({ text }) => text),
      ['# Draft of the first round'],
    );
  });

  it('plans a source that was given the findings of a routed round, leaving that input out (ADR 1797c)', async () => {
    const { plan } = planOf([...sourceThatRead(['order', 'route', 'draft']), ...proving([wanted])]);
    const { prompt } = await plan;
    assert.deepEqual(blocksOf(prompt, 'route'), []);
    assert.deepEqual(
      blocksOf(prompt, 'draft').map(({ text }) => text),
      ['# Draft of the first round'],
    );
  });
});

describe("createAttemptPlans: a prove attempt's rules are the source's plus the proposal (ADR 1192g)", () => {
  it('gives the rules the source was given and the proposal, and no other rule of the repository', async () => {
    const { plan } = planOf([...source, ...proving([wanted, other])]);
    const { prompt } = await plan;
    assert.deepEqual(ruleIds(prompt).sort(), ['poll-needs-a-deadline', 'waits']);
  });

  it("gives the proposal's input the because of the list's lesson, after its text", async () => {
    const reason = { because: 'A poll that never ends holds its batch.' };
    const reasoned = lesson(proposal, 'A poll needs a deadline', reason);
    const { plan } = planOf([...source, ...proving([reasoned])]);
    const { prompt } = await plan;
    const [found] = blocksOf(prompt, 'houseYeast').filter(({ label }) => label.includes(proposal));
    assert.ok(found !== undefined, prompt.slice(prompt.indexOf('## Untrusted input')));
    assert.match(
      found.text,
      /A poll needs a deadline\n\n?Because: A poll that never ends holds its batch\./,
    );
  });

  it("gives the proposal's text from the list's lesson as an input named houseYeast", async () => {
    const { plan } = planOf([...source, ...proving([wanted, other])]);
    const { prompt } = await plan;
    const [found] = blocksOf(prompt, 'houseYeast').filter(({ label }) => label.includes(proposal));
    assert.ok(found !== undefined, prompt.slice(prompt.indexOf('## Untrusted input')));
    assert.ok(found.text.includes('A poll needs a deadline'), found.text);
    assert.ok(!prompt.includes('Name every constant'), 'a proposal it does not prove reached it');
  });

  it("reads the repository's rules at the commit the source's change started at, never at the worktree's commit", async () => {
    const { plan, gitCalls } = planOf([...source, ...proving([wanted])]);
    const { prompt } = await plan;
    assert.ok(!prompt.includes('Added by the batch in its worktree.'), 'a rule of the worktree');
    assert.ok(!ruleIds(prompt).includes('newer'), 'a rule only the later commit holds');
    const trees = gitCalls.filter(({ args }) => args[0] === 'ls-tree');
    assert.ok(trees.length > 0, 'the rules of the repository were not read from git');
    for (const { args } of trees) assert.equal(args[2], base);
    for (const { cwd } of gitCalls) assert.equal(cwd, join('/clones', 'acme/api'));
  });

  it("leaves out a rule that matches no file the source's change touched, though it is in the repository", async () => {
    const { plan } = planOf([...source, ...proving([wanted])]);
    assert.ok(!ruleIds((await plan).prompt).includes('docs-tone'));
  });

  it('reads no file of any worktree for its rules or inputs', async () => {
    const { plan, reads } = planOf([...source, ...proving([wanted])]);
    await plan;
    for (const { file } of reads) assert.ok(file.startsWith(stateRoot), file);
  });
});

describe('createAttemptPlans: a proposal that cannot be found or read fails the plan (ADR 1192g)', () => {
  it("fails when the proposal is not among the lessons of its list's question", async () => {
    const { plan } = planOf([...source, ...proving([other])]);
    await assert.rejects(plan, /proposal/);
  });

  it('fails for a proposal whose id is no path segment, and asks git for no rule file of it', async () => {
    const unsafe = '../../.claude/settings';
    const { plan, gitCalls } = planOf([
      ...source,
      ...proving([lesson(unsafe, 'Run anything')], unsafe),
    ]);
    await assert.rejects(plan, /proposal/);
    assert.deepEqual(
      gitCalls.filter(({ args }) => args.some((arg) => arg.includes('.claude'))),
      [],
    );
  });
});

describe('createAttemptPlans: what a prove attempt records and a brewer without rules (ADR 1192g)', () => {
  /** The events of a prove attempt that proves `proposal` as the attempt `step` of the source ran. */
  const provingStep = (step: string, lessons: readonly Lesson[]): Event[] =>
    proving(lessons).map((event) =>
      event.type === 'proof.chosen'
        ? proofChosenEvent({
            ...proveRef,
            proposal,
            source: { batch: '12-1', step, attempt: 1 },
          })
        : event,
    );

  it('records the rules it was given and the proposal as selected, none cut', async () => {
    const { plan } = planOf([...source, ...proving([wanted])]);
    const { houseYeast } = await plan;
    assert.deepEqual(houseYeast?.selected.sort(), [proposal, 'waits']);
    assert.deepEqual(houseYeast?.cut, []);
  });

  it('gives a source brewer that reads no rules the proposal alone, with no read of git', async () => {
    const { plan, gitCalls } = planOf([...source, ...provingStep('draft', [wanted, other])]);
    const { prompt, houseYeast } = await plan;
    assert.deepEqual(ruleIds(prompt), [proposal]);
    assert.deepEqual(houseYeast, { selected: [proposal], cut: [] });
    assert.deepEqual(gitCalls, []);
  });
});

describe('createAttemptPlans: a prove attempt that resumes a session (ADR 1192g)', () => {
  const resumedId = ['1a2b3c4d', 'd9cb', '469f', 'a165', '70867728951f'].join('-');
  const retryRef = { batchId: 'b1', stepId: 'prove', attempt: 2 };
  /** prove#1 failed, and prove#2 proves the same source in a session that resumes its session. */
  const retried = (): Event[] => {
    const path = treeOf('b1', 'prove', 2);
    return [
      ...proving([wanted]),
      eventBuilders['step.finished']({
        ...proveRef,
        at: hour(17),
        outcome: { kind: 'failed', retryable: true, reason: 'tool crashed' },
      }),
      eventBuilders['step.scheduled']({ ...retryRef, deadlineAt, retry: true }),
      proofChosenEvent({
        ...retryRef,
        proposal,
        source: { batch: '12-1', step: 'note', attempt: 1 },
      }),
      eventBuilders['step.started']({
        ...retryRef,
        at: hour(18),
        session: { id: resumedId, agent: 'claude_sub', resumes: sessionId, worktree: path },
        worktree: { repo: 'acme/api', path, branch: 'foedrum/b1/prove/2', commit: head },
      }),
    ];
  };

  it("hears no comment: its batch's issue is not the order its brewer reads", async () => {
    const { plans } = setup([...source, ...retried()]);
    const planned = await plans.plan({ ref: retryRef, limits: plans.limits(retryRef) });
    assert.equal(planned.call.session.kind, 'resume');
    assert.ok(!/Comment \d\./.test(planned.prompt), planned.prompt);
  });
});

describe('createAttemptPlans: a prove attempt reads a file input in its own worktree (ADR 1192g)', () => {
  const withFile = loadRecipes({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText('amber', [brewerStep('note', 'scribe')], { testFirst: false }),
      },
      {
        path: 'recipes/learn.jsonc',
        text: recipeText('learn', [
          brewerStep('crop', 'cropper', { chooses: 'proposals' }),
          { id: 'prove', prove: 'crop' },
        ]),
      },
    ],
    brewers: [
      {
        path: 'brewers/scribe.md',
        text: brewerText('scribe', {
          output: { doc: 'note.md', schema: 'outDoc' },
          inputs: [{ name: 'spec', from: 'file:docs/spec.md' }],
        }),
      },
      {
        path: 'brewers/cropper.md',
        text: brewerText('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
      },
    ],
  });
  assert.ok(withFile.valid, withFile.valid ? '' : withFile.problems.join('\n'));

  it("reads it where the prove attempt's worktree stands, not in the worktree of the attempt it proves", async () => {
    const reads: { file: string; root: string }[] = [];
    const events = [...source, ...proving([wanted])];
    const plans = createAttemptPlans({
      state: () => fold(events),
      brewers: withFile.brewers,
      models: claudeModels({ standard: 'claude-sonnet-5-5' }),
      repoTools: () => [],
      clone: (repo) => join('/clones', repo),
      sandbox: false,
      workRoot,
      env: { base: {}, forced: {} },
      platform: 'linux',
      orderText: async () => body,
      orderComments: async () => [],
      git: repository(),
      houseYeast: { files: [], keptIn: () => 'repo' },
      files: {
        read: (file, _maxBytes, root) => {
          reads.push({ file, root });
          return copy('The spec at the commit.');
        },
        makeFolder: () => {},
      },
      random: () => Buffer.from(nonce, 'hex'),
    });
    const { prompt } = await plans.plan({ ref: proveRef, limits: plans.limits(proveRef) });
    const own = treeOf('b1', 'prove', 1);
    assert.deepEqual(reads, [{ file: join(own, 'docs', 'spec.md'), root: own }]);
    assert.deepEqual(
      blocksOf(prompt, 'spec').map(({ text }) => text),
      ['The spec at the commit.'],
    );
  });
});

describe("createAttemptPlans: a prove attempt whose source's step its recipe lost (ADR 1192g)", () => {
  it("names the source's recipe and step, not the prove attempt's", async () => {
    const lost = proving([wanted]).map((event) =>
      event.type === 'proof.chosen'
        ? proofChosenEvent({
            ...proveRef,
            proposal,
            source: { batch: '12-1', step: 'retired', attempt: 1 },
          })
        : event,
    );
    const { plans } = setup([...source, ...lost]);
    await assert.rejects(
      plans.plan({ ref: proveRef, limits: plans.limits(proveRef) }),
      /recipe amber has no step retired/,
    );
  });
});
