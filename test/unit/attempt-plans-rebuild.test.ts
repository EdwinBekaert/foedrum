// The inputs of a finished attempt made again (`rebuildInputs` of createAttemptPlans): a step input
// reads, from the state branch, the out doc of the attempt the original read, with no handover, and
// the order's comments stop at the highest id the attempt heard. The files, the order's text and
// its comments are fakes; a fresh attempt's plan is pinned as it is.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createAttemptPlans } from '../../src/brewers/attempt-plans.ts';
import type { PromptInput } from '../../src/brewers/prompt.ts';
import type { OutDocRead } from '../../src/brewers/runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { OrderComment } from '../../src/github/order-text.ts';
import type { Event, HeardComments } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { claudeModels } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const workRoot = join('/root');
const stateRoot = join(workRoot, 'state');
const sessionId = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const deadlineAt = '2026-10-17T13:00:00.000Z';
const body = 'Add a --json flag.';

const loaded = loadRecipes({
  recipes: [
    {
      path: 'recipes/pale.jsonc',
      text: recipeText(
        'pale',
        [brewerStep('gauge', 'gauger'), brewerStep('implement', 'cellarman')],
        {
          testFirst: false,
        },
      ),
    },
  ],
  brewers: [
    {
      path: 'brewers/gauger.md',
      text: brewerText('gauger', { output: { doc: 'gauge.md', schema: 'outDoc' } }),
    },
    {
      path: 'brewers/cellarman.md',
      text: brewerText('cellarman', {
        inputs: [
          { name: 'order', from: 'order' },
          { name: 'tests', from: 'step:gauge' },
        ],
      }),
    },
  ],
});
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

const hour = (h: number) => `2026-10-15T${String(h).padStart(2, '0')}:00:00.000Z`;
const failed: StepOutcome = { kind: 'failed', retryable: true, reason: 'it stopped' };
const claude = { version: '2.1.301', model: 'claude-haiku-5-5' };

const ordered = (batchId: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId, recipe: 'pale', reason: 'label' }),
];

/** Where an attempt ran: its own worktree. */
const treeOf = (stepId: string, attempt: number) => join('/work', `${stepId}-${attempt}`);

/** Attempt `attempt` of `stepId`, started at hour `from`; finished at hour `to` when it has one. */
const brewed = (
  batchId: string,
  stepId: string,
  attempt: number,
  {
    from,
    to,
    outcome,
    heard,
  }: { from: number; to?: number; outcome?: StepOutcome; heard?: HeardComments[] | undefined },
): Event[] => {
  const ref = { batchId, stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at: hour(from),
      session: { id: sessionId, agent: 'claude_sub', worktree: treeOf(stepId, attempt) },
      worktree: {
        repo: 'acme/api',
        path: treeOf(stepId, attempt),
        branch: `foedrum/${batchId}/${stepId}/${attempt}`,
        commit: 'c'.repeat(40),
      },
    }),
    ...(to === undefined
      ? []
      : [
          eventBuilders['step.finished']({
            ...ref,
            at: hour(to),
            outcome: outcome ?? { kind: 'succeeded', output: null },
            ...(outcome?.kind === 'failed' ? { program: claude } : {}),
            ...(heard === undefined ? {} : { commentsHeard: heard }),
          }),
        ]),
  ];
};

/** Where the state branch keeps the out doc of attempt `attempt` of step `stepId` of batch `batchId`. */
const keptAs = (stepId: string, attempt: number, batchId = '12-1') =>
  join(stateRoot, 'batches', batchId, `${stepId}-${attempt}.md`);

const copy = (text: string): OutDocRead => ({ kind: 'text', text });

const comment = (id: number, more: Partial<OrderComment> = {}): OrderComment => ({
  repo: 'acme/brewery',
  issue: 12,
  id,
  by: 'ada',
  association: 'OWNER',
  at: '2026-11-05T19:44:00Z',
  text: `Comment ${id}.`,
  ...more,
});
const heard = (id: number, repo = 'acme/brewery', issue = 12): HeardComments => ({
  repo,
  issue,
  id,
});

const setup = (
  events: Event[],
  files: Record<string, OutDocRead> = {},
  comments: readonly OrderComment[] = [],
) => {
  const reads: { file: string; root: string }[] = [];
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
    orderComments: async () => comments,
    files: {
      read: (file, _maxBytes, root) => {
        reads.push({ file, root });
        return files[file] ?? { kind: 'missing' };
      },
      makeFolder: () => {},
    },
    random: () => Buffer.alloc(16, 1),
  });
  return { plans, reads };
};

const implement1 = { batchId: '12-1', stepId: 'implement', attempt: 1 };

/**
 * gauge#1 succeeded, implement#1 read it, and a rewind then ran gauge#2, which succeeded too: the
 * latest copy of gauge on the branch is no longer the one implement#1 read.
 */
const rewound = (heardBy?: HeardComments[]): Event[] => [
  ...ordered('12-1'),
  ...brewed('12-1', 'gauge', 1, { from: 9, to: 10 }),
  ...brewed('12-1', 'implement', 1, { from: 11, to: 12, heard: heardBy }),
  ...brewed('12-1', 'gauge', 2, { from: 13, to: 14 }),
];

const kept: Record<string, OutDocRead> = {
  [keptAs('gauge', 1)]: copy('# Tests of the first round'),
  [keptAs('gauge', 2)]: copy('# Tests of the second round'),
};

const textsOf = (inputs: readonly { name?: string; text: string }[], name: string) =>
  inputs.filter((input) => input.name === name).map(({ text }) => text);

const commentIds = (inputs: readonly PromptInput[]) =>
  inputs.flatMap(({ source }) => (source.kind === 'comment' ? [source.comment] : []));

describe('createAttemptPlans: rebuildInputs, a step input', () => {
  it('reads the state-branch copy of the out doc of the attempt the original read, not of a later one', async () => {
    const { plans } = setup(rewound(), kept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), ['# Tests of the first round']);
  });

  it('reads only the file of that attempt on the state branch, and none in a worktree', async () => {
    const files = {
      ...kept,
      [join(treeOf('gauge', 1), 'gauge.md')]: copy('# Tests in the first worktree'),
    };
    const { plans, reads } = setup(rewound(), files);
    await plans.rebuildInputs(implement1);
    assert.deepEqual(reads, [{ file: keptAs('gauge', 1), root: stateRoot }]);
  });

  it('hands the rebuilt input no handover, as the original had none', async () => {
    const files = {
      ...kept,
      [keptAs('gauge', 1)]: copy(
        '---\n{"status":"done","summary":"Tests written","handover":["the hint"]}\n---\n# Tests\n',
      ),
    };
    const { plans } = setup(rewound(), files);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), [
      '---\n{"status":"done","summary":"Tests written"}\n---\n# Tests\n',
    ]);
  });

  it('is an input of the out-doc kind, of the step it names', async () => {
    const { plans } = setup(rewound(), kept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(
      inputs.filter(({ name }) => name === 'tests').map(({ source }) => source),
      [{ kind: 'out-doc', step: 'gauge' }],
    );
  });

  it('reads the latest attempt that had succeeded when the original started, not the first', async () => {
    const events = [
      ...ordered('12-1'),
      ...brewed('12-1', 'gauge', 1, { from: 7, to: 8 }),
      ...brewed('12-1', 'gauge', 2, { from: 9, to: 10 }),
      ...brewed('12-1', 'implement', 1, { from: 11, to: 12 }),
      ...brewed('12-1', 'gauge', 3, { from: 13, to: 14 }),
    ];
    const files = { ...kept, [keptAs('gauge', 3)]: copy('# Tests of the third round') };
    const { plans } = setup(events, files);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), ['# Tests of the second round']);
  });

  it('counts an attempt that finished at the very instant the original started', async () => {
    const events = [
      ...ordered('12-1'),
      ...brewed('12-1', 'gauge', 1, { from: 7, to: 8 }),
      ...brewed('12-1', 'gauge', 2, { from: 9, to: 11 }),
      ...brewed('12-1', 'implement', 1, { from: 11, to: 12 }),
    ];
    const { plans } = setup(events, kept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), ['# Tests of the second round']);
  });

  it('skips an attempt that failed before the original started', async () => {
    const events = [
      ...ordered('12-1'),
      ...brewed('12-1', 'gauge', 1, { from: 7, to: 8 }),
      ...brewed('12-1', 'gauge', 2, { from: 9, to: 10, outcome: failed }),
      ...brewed('12-1', 'implement', 1, { from: 11, to: 12 }),
    ];
    const { plans } = setup(events, kept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), ['# Tests of the first round']);
  });

  it('leaves the input out, as nothing holds it, when the branch has no copy of that attempt, and reads no later copy (ADR 1797c)', async () => {
    const files = { [keptAs('gauge', 2)]: copy('# Tests of the second round') };
    const { plans, reads } = setup(rewound(), files);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), []);
    assert.deepEqual(textsOf(inputs, 'order'), [body]);
    assert.deepEqual(
      reads.map(({ file }) => file),
      [keptAs('gauge', 1)],
    );
  });
});

describe('createAttemptPlans: rebuildInputs, a copy the state branch left out', () => {
  const leftOut = (stepId: string, attempt: number, bytes = 300000) =>
    `[left out: the out doc of ${stepId}#${attempt} is ${bytes} bytes, more than the 262144 the state branch keeps]\n`;
  const placeholderKept = {
    ...kept,
    [keptAs('gauge', 1)]: copy(leftOut('gauge', 1)),
  };

  it('leaves the input out, and not the left-out line in its place, when the copy of that attempt is the left-out line (ADR 1797c)', async () => {
    const { plans } = setup(rewound(), placeholderKept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), []);
    assert.deepEqual(textsOf(inputs, 'order'), [body]);
  });

  it('leaves it out the same way when the copy is the left-out line of a larger out doc', async () => {
    const files = { ...kept, [keptAs('gauge', 1)]: copy(leftOut('gauge', 1, 5000000)) };
    const { plans } = setup(rewound(), files);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), []);
    assert.deepEqual(textsOf(inputs, 'order'), [body]);
  });

  it('reads no later copy in its place, though a later attempt of the step has a whole one', async () => {
    const { plans, reads } = setup(rewound(), placeholderKept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), []);
    assert.deepEqual(
      reads.map(({ file }) => file),
      [keptAs('gauge', 1)],
    );
  });

  it('still hands over a copy that holds a left-out line of a redacted secret within its text: regression test', async () => {
    const text =
      '---\n{"status":"done","summary":"Tests written"}\n---\nThe order said:\n[left out: a line of gauge#1 that looks like a secret]\nThat was all.\n';
    const { plans } = setup(rewound(), { ...kept, [keptAs('gauge', 1)]: copy(text) });
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), [text]);
  });

  it('still hands over the whole copy of the attempt the original read, beside a left-out copy of an earlier one: regression test', async () => {
    const events = [
      ...ordered('12-1'),
      ...brewed('12-1', 'gauge', 1, { from: 7, to: 8 }),
      ...brewed('12-1', 'gauge', 2, { from: 9, to: 10 }),
      ...brewed('12-1', 'implement', 1, { from: 11, to: 12 }),
    ];
    const { plans } = setup(events, placeholderKept);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'tests'), ['# Tests of the second round']);
  });
});

describe('createAttemptPlans: rebuildInputs, the ids that make the path of a copy', () => {
  it('refuses a batch id that is no safe path segment, and reads no file', async () => {
    const batchId = '../escape';
    const events = [
      ...ordered(batchId),
      ...brewed(batchId, 'gauge', 1, { from: 9, to: 10 }),
      ...brewed(batchId, 'implement', 1, { from: 11, to: 12 }),
    ];
    const { plans, reads } = setup(events, {
      [keptAs('gauge', 1, batchId)]: copy('# Tests outside the batch folder'),
    });
    await assert.rejects(
      plans.rebuildInputs({ ...implement1, batchId }),
      /not a safe path segment/,
    );
    assert.deepEqual(reads, []);
  });

  it('refuses an attempt number that is no positive integer, and reads no file', async () => {
    const events = [
      ...ordered('12-1'),
      ...brewed('12-1', 'gauge', 0, { from: 9, to: 10 }),
      ...brewed('12-1', 'implement', 1, { from: 11, to: 12 }),
    ];
    const { plans, reads } = setup(events, kept);
    await assert.rejects(plans.rebuildInputs(implement1), /must be a positive integer/);
    assert.deepEqual(reads, []);
  });
});

describe("createAttemptPlans: rebuildInputs, the order's comments", () => {
  const thread = [comment(501), comment(502), comment(503), comment(504), comment(505)];

  it('holds the body and the comments up to the highest id the attempt heard, that one too', async () => {
    const { plans } = setup(rewound([heard(503)]), kept, thread);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'order').slice(0, 1), [body]);
    assert.deepEqual(commentIds(inputs), [501, 502, 503]);
  });

  it('gives each comment the order input name and its source as the prompt held it', async () => {
    const { plans } = setup(rewound([heard(501)]), kept, thread);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(
      inputs.filter(({ source }) => source.kind === 'comment'),
      [
        {
          name: 'order',
          source: {
            kind: 'comment',
            comment: 501,
            repo: 'acme/brewery',
            issue: 12,
            by: 'ada',
            association: 'OWNER',
            at: '2026-11-05T19:44:00Z',
          },
          text: 'Comment 501.',
        },
      ],
    );
  });

  it('cuts each issue at its own mark', async () => {
    const onWeb = (id: number) => comment(id, { repo: 'acme/web', issue: 7 });
    const events = rewound([heard(502), heard(900, 'acme/web', 7)]);
    const mixed = [comment(501), comment(502), comment(503), onWeb(899), onWeb(900), onWeb(901)];
    const { plans } = setup(events, kept, mixed);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(
      inputs.flatMap(({ source }) =>
        source.kind === 'comment' ? [`${source.repo}#${source.issue}:${source.comment}`] : [],
      ),
      ['acme/brewery#12:501', 'acme/brewery#12:502', 'acme/web#7:899', 'acme/web#7:900'],
    );
  });

  it('leaves out the comments of an issue the attempt heard none from', async () => {
    const elsewhere = comment(7, { repo: 'acme/other', issue: 3 });
    const { plans } = setup(rewound([heard(502)]), kept, [comment(501), elsewhere]);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(commentIds(inputs), [501]);
  });

  it('holds no comment when the attempt recorded no mark, and still the body', async () => {
    const { plans } = setup(rewound(), kept, thread);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(textsOf(inputs, 'order'), [body]);
    assert.deepEqual(commentIds(inputs), []);
  });

  it('does not take the comments a later attempt of the step heard', async () => {
    const events = [
      ...rewound([heard(502)]),
      ...brewed('12-1', 'implement', 2, { from: 15, to: 16, heard: [heard(505)] }),
    ];
    const { plans } = setup(events, kept, thread);
    const inputs = await plans.rebuildInputs(implement1);
    assert.deepEqual(commentIds(inputs), [501, 502]);
  });
});

describe("createAttemptPlans: a fresh attempt's plan stays as it is beside a rebuild", () => {
  const events = [...rewound([heard(502)]), ...brewed('12-1', 'implement', 2, { from: 15 })];
  const thread = [comment(501), comment(502), comment(503), comment(504), comment(505)];
  const fresh = {
    ref: { batchId: '12-1', stepId: 'implement', attempt: 2 },
    limits: { outDoc: { file: 'implement.md', schema: OutDocFrontmatter } },
  };

  it('reads the state-branch copy of the latest succeeded attempt of the step: regression test', async () => {
    const { plans } = setup(events, kept, thread);
    const { prompt } = await plans.plan(fresh);
    assert.match(prompt, /name="tests">\n# Tests of the second round\n/);
  });

  it('tells a fresh attempt every comment of the order, not those an earlier attempt heard: regression test', async () => {
    const { plans } = setup(events, kept, thread);
    const { commentsHeard } = await plans.plan(fresh);
    assert.deepEqual(commentsHeard, [heard(505)]);
  });
});
