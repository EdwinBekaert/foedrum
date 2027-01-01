// `foedrum brewers`: the report per brewer over the folded events, each step's brewer
// from the recipe its batch chose, as the files are now.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type BrewerSource,
  brewerReport,
  brewerSource,
  formatBrewerReport,
  type LoadedBrewers,
  recipesRun,
} from '../../src/cli/brewer-report.ts';
import { runCli } from '../../src/cli/run.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepBrewer } from '../../src/engine/recipe-files.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event, Usage } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const deadlineAt = '2026-10-23T10:00:00.000Z';
const remindAt = '2026-10-25T10:00:00.000Z';
const zero: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
const usage = (input: number, output: number, read: number, write: number): Usage => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheWriteTokens: write,
});
// The report over `events`, each attempt under the recipe its batch ran it in.
const report = (events: readonly Event[], from = source) =>
  brewerReport(fold(events), from, recipesRun(events));
const none = { succeeded: 0, failed: 0, needs_input: 0, cancelled: 0, unfinished: 0 };

// pint: plan (planner), test (a step without a brewer: a check or an action), implement (coder). The recipe `old` is gone, and
// pint has no step `review` any more.
const source: BrewerSource = {
  brewers: [
    { name: 'planner', path: 'defaults/brewers/planner.md' },
    { name: 'reviewer', path: 'brewers/reviewer.md' },
    { name: 'coder', path: 'brewers/coder.md' },
  ],
  step: (recipe, stepId) => {
    if (recipe !== 'pint') return undefined;
    if (stepId === 'plan') return { brewer: 'planner' };
    if (stepId === 'implement') return { brewer: 'coder' };
    if (stepId === 'test') return { brewer: undefined };
    return undefined;
  },
};

const ordered = (batchId: string, issue: number, recipe?: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: deadlineAt }),
  ...(recipe === undefined ? [] : [recipeChosenBy.label({ batchId, recipe, reason: 'label' })]),
];
const started = (batchId: string, stepId: string, attempt: number): Event[] => [
  eventBuilders['step.scheduled']({ batchId, stepId, attempt, deadlineAt }),
  eventBuilders['step.started']({ batchId, stepId, attempt }),
];
const finished = (
  batchId: string,
  stepId: string,
  attempt: number,
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'],
  spent?: Usage,
): Event[] => [
  ...started(batchId, stepId, attempt),
  eventBuilders['step.finished']({
    batchId,
    stepId,
    attempt,
    outcome,
    ...(spent === undefined ? {} : { usage: spent }),
  }),
];
const question = {
  q: 'Keep the v1 endpoint?',
  options: ['keep', 'remove'],
  recommended: 'keep',
  whyBlocking: 'Removing it breaks the mobile app',
};

const events: Event[] = [
  // b1: plan failed then succeeded, the check step passed, implement asks a question.
  ...ordered('b1', 1, 'pint'),
  ...finished(
    'b1',
    'plan',
    1,
    { kind: 'failed', retryable: true, reason: 'tests' },
    usage(10, 20, 30, 40),
  ),
  ...finished('b1', 'plan', 2, { kind: 'succeeded', output: {} }, usage(1, 2, 3, 4)),
  ...finished('b1', 'test', 1, { kind: 'succeeded', output: {} }, usage(100, 100, 100, 100)),
  ...finished(
    'b1',
    'implement',
    1,
    { kind: 'needs_input', questions: [question] },
    usage(5, 5, 5, 5),
  ),
  eventBuilders['batch.stuck']({
    batchId: 'b1',
    reason: { kind: 'needs_input', stepId: 'implement', questions: [question] },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt,
  }),
  // b2: plan runs now.
  ...ordered('b2', 2, 'pint'),
  ...started('b2', 'plan', 1),
  // b3: a recipe no file has now.
  ...ordered('b3', 3, 'old'),
  ...finished('b3', 'plan', 1, { kind: 'cancelled' }, usage(1, 1, 1, 1)),
  // b4: Stuck at a step pint's file does not have.
  ...ordered('b4', 4, 'pint'),
  ...finished('b4', 'review', 1, {
    kind: 'failed',
    retryable: false,
    reason: 'blocked (environment): no network',
  }),
  eventBuilders['batch.stuck']({
    batchId: 'b4',
    reason: {
      kind: 'blocked',
      stepId: 'review',
      blockerKind: 'environment',
      summary: 'no network',
    },
    options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt,
  }),
  // b5: implement's attempt never started before its deadline.
  ...ordered('b5', 5, 'pint'),
  eventBuilders['step.scheduled']({ batchId: 'b5', stepId: 'implement', attempt: 1, deadlineAt }),
  eventBuilders['batch.stuck']({
    batchId: 'b5',
    reason: { kind: 'deadline_passed', stepId: 'implement', deadlineAt },
    options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt,
  }),
  // b6: never routed, so Stuck at no step and with no recipe.
  ...ordered('b6', 6),
  eventBuilders['batch.stuck']({
    batchId: 'b6',
    reason: { kind: 'routing', deadlineAt },
    options: ['retry', 'recipe', 'cancel'],
    remindAt,
  }),
];

describe('brewerReport', () => {
  it('counts each brewer’s started attempts, their outcomes, its Stuck batches and its tokens', () => {
    const { brewers } = report(events);
    assert.deepStrictEqual(brewers, [
      {
        name: 'coder',
        path: 'brewers/coder.md',
        attempts: 1,
        outcomes: { ...none, needs_input: 1 },
        stuck: ['b1', 'b5'],
        usage: usage(5, 5, 5, 5),
      },
      {
        name: 'planner',
        path: 'defaults/brewers/planner.md',
        attempts: 3,
        outcomes: { ...none, succeeded: 1, failed: 1, unfinished: 1 },
        stuck: [],
        usage: usage(11, 22, 33, 44),
      },
      {
        name: 'reviewer',
        path: 'brewers/reviewer.md',
        attempts: 0,
        outcomes: none,
        stuck: [],
        usage: zero,
      },
    ]);
  });

  it('lists the attempts of steps the recipe files no longer have apart, by recipe and step', () => {
    assert.deepStrictEqual(report(events).gone, [
      {
        recipe: 'old',
        stepId: 'plan',
        attempts: 1,
        outcomes: { ...none, cancelled: 1 },
        stuck: [],
        usage: usage(1, 1, 1, 1),
      },
      {
        recipe: 'pint',
        stepId: 'review',
        attempts: 1,
        outcomes: { ...none, failed: 1 },
        stuck: ['b4'],
        usage: zero,
      },
    ]);
  });

  it('lists every brewer in use with nothing beside it when no batch ran', () => {
    assert.deepStrictEqual(report([]), {
      brewers: ['coder', 'planner', 'reviewer'].map((name) => ({
        name,
        path: source.brewers.find((brewer) => brewer.name === name)?.path,
        attempts: 0,
        outcomes: none,
        stuck: [],
        usage: zero,
      })),
      gone: [],
    });
  });

  it('credits each attempt to the brewer of the recipe its batch ran it under', () => {
    // stout's plan is the brewmaster's, and stout has no implement.
    const both: BrewerSource = {
      brewers: [...source.brewers, { name: 'brewmaster', path: 'brewers/brewmaster.md' }],
      step: (recipe, stepId) =>
        recipe === 'stout'
          ? stepId === 'plan'
            ? { brewer: 'brewmaster' }
            : undefined
          : source.step(recipe, stepId),
    };
    // b8 brewed pint until implement used up its attempts, then a person chose stout.
    const changed = report(
      [
        ...ordered('b8', 8, 'pint'),
        ...finished('b8', 'plan', 1, { kind: 'succeeded', output: {} }, usage(1, 0, 0, 0)),
        ...finished(
          'b8',
          'implement',
          1,
          { kind: 'failed', retryable: true, reason: 'tests' },
          usage(0, 1, 0, 0),
        ),
        eventBuilders['batch.stuck']({
          batchId: 'b8',
          reason: {
            kind: 'attempts_exhausted',
            stepId: 'implement',
            attempts: 1,
            lastReason: 'tests',
          },
          options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
          remindAt,
        }),
        recipeChosenBy.human({
          batchId: 'b8',
          recipe: 'stout',
          reason: 'start over',
          by: 'ada',
          via: 'terminal',
        }),
        ...finished('b8', 'plan', 2, { kind: 'succeeded', output: {} }, usage(0, 0, 1, 0)),
      ],
      both,
    );
    const tally = (name: string) => {
      const { attempts, usage: spent } =
        changed.brewers.find((brewer) => brewer.name === name) ?? {};
      return { attempts, usage: spent };
    };
    assert.deepStrictEqual(tally('planner'), { attempts: 1, usage: usage(1, 0, 0, 0) });
    assert.deepStrictEqual(tally('coder'), { attempts: 1, usage: usage(0, 1, 0, 0) });
    assert.deepStrictEqual(tally('brewmaster'), { attempts: 1, usage: usage(0, 0, 1, 0) });
    assert.deepStrictEqual(changed.gone, []);
  });

  it('gives a batch Stuck at no step to no brewer, also when it had a recipe', () => {
    // b9 brewed pint, was sent back to Ordered by a retry, and was not routed again in time.
    const routing = report([
      ...ordered('b9', 9, 'pint'),
      ...finished('b9', 'plan', 1, { kind: 'succeeded', output: {} }),
      eventBuilders['batch.stuck']({
        batchId: 'b9',
        reason: { kind: 'routing', deadlineAt },
        options: ['retry', 'recipe', 'cancel'],
        remindAt,
      }),
    ]);
    assert.deepStrictEqual(
      routing.brewers.flatMap(({ stuck }) => stuck),
      [],
    );
    assert.deepStrictEqual(routing.gone, []);
  });

  it('sorts the steps the files no longer have by recipe, then step', () => {
    const lost = report([
      ...ordered('b1', 1, 'zz'),
      ...finished('b1', 'b', 1, { kind: 'cancelled' }),
      ...ordered('b2', 2, 'pint'),
      ...finished('b2', 'zeta', 1, { kind: 'cancelled' }),
      ...finished('b2', 'alpha', 1, { kind: 'cancelled' }),
    ]);
    assert.deepStrictEqual(
      lost.gone.map(({ recipe, stepId }) => `${recipe}/${stepId}`),
      ['pint/alpha', 'pint/zeta', 'zz/b'],
    );
  });

  it('lists a brewer a step names that is not among the brewers in use, without a file', () => {
    const ghostly: BrewerSource = {
      ...source,
      step: (recipe, stepId) =>
        stepId === 'plan' ? { brewer: 'ghost' } : source.step(recipe, stepId),
    };
    const { brewers } = report(
      [...ordered('b1', 1, 'pint'), ...finished('b1', 'plan', 1, { kind: 'cancelled' })],
      ghostly,
    );
    assert.deepStrictEqual(
      brewers.map(({ name, path, attempts }) => [name, path, attempts]),
      [
        ['coder', 'brewers/coder.md', 0],
        ['ghost', '', 1],
        ['planner', 'defaults/brewers/planner.md', 0],
        ['reviewer', 'brewers/reviewer.md', 0],
      ],
    );
  });

  it("takes each batch's own recipe when batches choose theirs between each other's attempts", () => {
    // b1 chose pint, then b2 chose a recipe no file has, then b1's plan was scheduled.
    const events: Event[] = [
      ...ordered('b1', 1, 'pint'),
      ...ordered('b2', 2, 'old'),
      ...finished('b1', 'plan', 1, { kind: 'succeeded', output: {} }),
    ];
    assert.deepStrictEqual(
      recipesRun(events),
      new Map([[JSON.stringify(['b1', 'plan', 1]), 'pint']]),
    );
    const interleaved = report(events);
    assert.equal(interleaved.brewers.find(({ name }) => name === 'planner')?.attempts, 1);
    assert.deepStrictEqual(interleaved.gone, []);
  });

  it('gives a batch Stuck at a step without a brewer to no brewer', () => {
    const atCheck = report([
      ...ordered('b1', 1, 'pint'),
      ...finished('b1', 'test', 1, { kind: 'failed', retryable: true, reason: 'tests fail' }),
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: {
          kind: 'attempts_exhausted',
          stepId: 'test',
          attempts: 1,
          lastReason: 'tests fail',
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt,
      }),
    ]);
    assert.deepStrictEqual(
      atCheck.brewers.flatMap(({ stuck }) => stuck),
      [],
    );
    assert.deepStrictEqual(atCheck.gone, []);
  });

  it("counts an attempt `ran` does not have under the batch's recipe now", () => {
    const events = [
      ...ordered('b1', 1, 'pint'),
      ...finished('b1', 'plan', 1, { kind: 'succeeded', output: {} }),
    ];
    const { brewers } = brewerReport(fold(events), source, new Map());
    assert.equal(brewers.find(({ name }) => name === 'planner')?.attempts, 1);
  });

  it('counts an attempt abandoned when its batch went Stuck as unfinished', () => {
    const abandoned = report([
      ...ordered('b7', 7, 'pint'),
      ...started('b7', 'plan', 1),
      eventBuilders['batch.stuck']({
        batchId: 'b7',
        reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt,
      }),
    ]);
    const planner = abandoned.brewers.find(({ name }) => name === 'planner');
    assert.deepStrictEqual(planner?.outcomes, { ...none, unfinished: 1 });
    assert.deepStrictEqual(planner?.stuck, ['b7']);
  });
});

describe('formatBrewerReport', () => {
  it('prints each brewer with its file, its outcomes, its tokens and its Stuck batches, then the steps that are gone', () => {
    assert.equal(
      formatBrewerReport(report(events)),
      [
        'coder  brewers/coder.md',
        '  1 attempt: 1 needs input',
        '  tokens: 5 input, 5 output, 5 cache read, 5 cache write',
        '  Stuck: b1, b5',
        'planner  defaults/brewers/planner.md',
        '  3 attempts: 1 succeeded, 1 failed, 1 unfinished',
        '  tokens: 11 input, 22 output, 33 cache read, 44 cache write',
        'reviewer  brewers/reviewer.md',
        '  no attempts',
        '',
        'Steps the recipe files no longer have:',
        'old/plan',
        '  1 attempt: 1 cancelled',
        '  tokens: 1 input, 1 output, 1 cache read, 1 cache write',
        'pint/review',
        '  1 attempt: 1 failed',
        '  tokens: none reported',
        '  Stuck: b4',
        '',
      ].join('\n'),
    );
  });

  it('groups the digits of large token counts', () => {
    const large = report(
      [
        ...ordered('b1', 1, 'pint'),
        ...finished('b1', 'plan', 1, { kind: 'succeeded', output: {} }, usage(1234567, 0, 0, 0)),
      ],
      { ...source, brewers: [{ name: 'planner', path: 'brewers/planner.md' }] },
    );
    assert.equal(
      formatBrewerReport(large),
      [
        'planner  brewers/planner.md',
        '  1 attempt: 1 succeeded',
        '  tokens: 1,234,567 input, 0 output, 0 cache read, 0 cache write',
        '',
      ].join('\n'),
    );
  });

  it('says so when the Brewery has no brewer', () => {
    assert.equal(formatBrewerReport(report([], { ...source, brewers: [] })), 'No brewers.\n');
  });
});

describe('foedrum brewers, the tokens by agent and over a period', () => {
  interface Spent {
    batch: string;
    step: 'plan' | 'implement';
    agent: string;
    /** The agent the attempt asked for, when it ran on a backup of it. */
    asked?: string;
    input: number;
    /** When the attempt ran; the period counts by it. */
    on?: string;
  }
  /** `foedrum brewers <flags>` over a log holding one attempt for each of `spent`. */
  const brewers = async (spent: readonly Spent[], ...flags: string[]) => {
    // Each batch is ordered once, before its first attempt.
    const batches = [...new Set(spent.map(({ batch }) => batch))];
    const attempts = spent.flatMap(
      ({ batch, step, agent, asked, input, on = '2026-10-05' }): Event[] => {
        const ref = { batchId: batch, stepId: step, attempt: 1 };
        const at = `${on}T12:00:00.000Z`;
        const session = {
          id: '0f8fad5b-d9cb-469f-a165-708677289501',
          agent,
          ...(asked === undefined ? {} : { asked }),
          worktree: `work/${batch}/${step}/1`,
        };
        return [
          eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
          eventBuilders['step.started']({ ...ref, at, session }),
          eventBuilders['step.finished']({
            ...ref,
            at,
            outcome: { kind: 'succeeded', output: {} },
            usage: usage(input, 0, 0, 0),
          }),
        ];
      },
    );
    const store = openSqliteEventStore(':memory:');
    append(store, [
      ...batches.flatMap((batch) => ordered(batch, Number(batch.slice(1)), 'pint')),
      ...attempts,
    ]);
    const context = storeCliContext(store, fakeRecipes({}), { brewers: () => source });
    return runCli(['brewers', ...flags], context);
  };
  const printed = async (spent: readonly Spent[], ...flags: string[]): Promise<string> => {
    const result = await brewers(spent, ...flags);
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  };
  /** The tokens of the agent `name`: on the line that names it, or on the next. */
  const ofAgent = (name: string, input: string): RegExp =>
    new RegExp(`\\b${name}\\b[^\\n]*(?:\\n[ \\t]+tokens:)?[^\\n]*\\b${input} input\\b`);
  const ofBrewer = (name: string, input: string): RegExp =>
    new RegExp(`^${name} {2}\\S+\\n(?: {2}.*\\n)*? {2}tokens: ${input} input,`, 'm');

  it('gives the tokens per agent and per brewer', async () => {
    const text = await printed([
      { batch: 'b1', step: 'plan', agent: 'claude_sub', input: 111 },
      { batch: 'b2', step: 'plan', agent: 'claude_api', input: 2000 },
      { batch: 'b1', step: 'implement', agent: 'claude_api', input: 30_000 },
    ]);

    assert.match(text, ofAgent('claude_sub', '111'));
    assert.match(text, ofAgent('claude_api', '32,000'));
    assert.match(text, ofBrewer('planner', '2,111'));
    assert.match(text, ofBrewer('coder', '30,000'));
  });

  it('counts an attempt that moved to a backup for the agent it ran on', async () => {
    const text = await printed([
      { batch: 'b1', step: 'plan', agent: 'claude_api', asked: 'claude_sub', input: 4000 },
    ]);

    assert.match(text, ofAgent('claude_api', '4,000'));
    assert.doesNotMatch(text, /claude_sub/);
  });

  it('counts only the attempts of the period the engineer names, its first and last day included', async () => {
    const spent: Spent[] = [
      { batch: 'b1', step: 'plan', agent: 'claude_sub', input: 1, on: '2026-10-09' },
      { batch: 'b2', step: 'plan', agent: 'claude_sub', input: 20, on: '2026-10-10' },
      { batch: 'b3', step: 'plan', agent: 'claude_sub', input: 300, on: '2026-10-12' },
      { batch: 'b4', step: 'plan', agent: 'claude_sub', input: 4000, on: '2026-10-13' },
    ];

    const between = await printed(spent, '--since', '2026-10-10', '--until', '2026-10-12');
    const since = await printed(spent, '--since', '2026-10-10');
    const until = await printed(spent, '--until', '2026-10-12');

    assert.match(until, ofAgent('claude_sub', '321'));
    assert.match(until, ofBrewer('planner', '321'));
    assert.match(between, ofAgent('claude_sub', '320'));
    assert.match(between, ofBrewer('planner', '320'));
    assert.match(since, ofAgent('claude_sub', '4,320'));
    assert.match(since, ofBrewer('planner', '4,320'));
  });

  it('refuses a period whose day is not a date, and says the form of one', async () => {
    for (const flag of ['--since', '--until']) {
      // A word, a day its month lacks, a month no year has, and a month with no day.
      for (const day of ['yesterday', '2026-02-30', '2026-13-01', '2026-10']) {
        const result = await brewers([], flag, day);

        assert.notEqual(result.exitCode, 0, `${flag} ${day}`);
        assert.match(result.stderr, /YYYY-MM-DD/, `${flag} ${day}`);
      }
    }
  });

  it('refuses a period whose first day is after its last, and names both days', async () => {
    const result = await brewers([], '--since', '2027-02-01', '--until', '2026-01-01');
    const oneDay = await brewers([], '--since', '2026-01-01', '--until', '2026-01-01');

    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /2027-02-01.*2026-01-01/);
    assert.equal(oneDay.exitCode, 0, oneDay.stderr);
  });
});

describe('brewerSource', () => {
  // pint: plan (planner), green (a check step) and open-pull-request (an action step), from
  // loaded files.
  const stepBrewer = (name: string) =>
    ({ brewer: { name }, instructions: '' }) as unknown as StepBrewer;
  const loaded: LoadedBrewers = {
    recipes: fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'green', 'open-pull-request'] }) }),
    brewers: {
      find: (recipe, stepId) =>
        recipe === 'pint' && stepId === 'plan' ? stepBrewer('planner') : undefined,
      has: (recipe, stepId) =>
        recipe === 'pint' && ['plan', 'green', 'open-pull-request'].includes(stepId),
    },
    catalog: {
      brewers: [
        { ...stepBrewer('planner'), name: 'planner', path: 'brewers/planner.md' },
        { ...stepBrewer('coder'), name: 'coder', path: 'defaults/brewers/coder.md' },
      ],
      lenses: [],
      named: { brewers: new Set(['planner']), lenses: new Set(), reviewLenses: new Set() },
      stepLevels: [],
    },
  };

  it('lists every brewer of the catalog with its file', () => {
    assert.deepStrictEqual(brewerSource(loaded).brewers, [
      { name: 'planner', path: 'brewers/planner.md' },
      { name: 'coder', path: 'defaults/brewers/coder.md' },
    ]);
  });

  it("gives a brewer step's brewer, none for a check or an action step, and nothing for a step no recipe has", () => {
    const { step } = brewerSource(loaded);
    assert.deepStrictEqual(step('pint', 'plan'), { brewer: 'planner' });
    assert.deepStrictEqual(step('pint', 'green'), { brewer: undefined });
    assert.deepStrictEqual(step('pint', 'open-pull-request'), { brewer: undefined });
    assert.equal(step('pint', 'review'), undefined);
    assert.equal(step('stout', 'plan'), undefined);
  });
});
