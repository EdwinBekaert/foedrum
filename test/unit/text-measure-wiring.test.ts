// What joins the measuring of a change to text a model reads to the engine (ADR 1770): the
// `measureText` check in a recipe, the check runner's dispatch of such a step, and the report the
// pull request reads from the step's end. The measuring's own decisions are
// tasting-compare-text.test.ts's, and how its step ends text-measure-step.test.ts's.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import {
  type MeasuredText,
  measureText,
  runTextMeasure,
  type TextMeasureEnd,
} from '../../src/checks/text-measure.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { stepReports } from '../../src/engine/pull-request.ts';
import { loadRecipes, type StepChecks } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { measurementOf } from '../../src/schemas/out-doc.ts';
import { Step, stepKind } from '../../src/schemas/recipe.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { orderedBatch, startedIn } from '../helpers/guard-attempts.ts';
import {
  ACCEPTANCE,
  BRIEF,
  CORRECTNESS,
  fake,
  IMPROVED,
  KEYS,
  ROUTE,
  run,
  type Script,
} from '../helpers/text-comparison.ts';

const defaults = join(import.meta.dirname, '..', '..', 'defaults');
const MEASURE = { id: 'measure', check: 'measureText', onFail: { goto: 'write', maxRounds: 1 } };

describe('the measureText check in a recipe', () => {
  it('is a check step with no expect and no command, and is the only one that may name measureText', () => {
    const step = Step.parse(MEASURE);
    assert.deepEqual(step, MEASURE);
    assert.equal(stepKind(step), 'check');
    // The same step with a survey to read, or listed beside a named check, is no measuring.
    assert.equal(Step.safeParse({ ...MEASURE, of: 'survey' }).success, false);
    assert.equal(Step.safeParse({ ...MEASURE, check: ['measureText', 'test'] }).success, false);
    assert.equal(Step.safeParse({ ...MEASURE, check: ['test', 'lint'] }).success, true);
  });

  const loaded = loadRecipes(readBreweryFiles(join(defaults, '..', 'no-brewery')));

  it("has the loaded recipe's step measure, with no repository command to run", () => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.equal(loaded.checks.measures?.('split-batch', 'measure'), true);
    assert.deepEqual(loaded.checks.find('split-batch', 'measure'), []);
    // The checks of other steps measure nothing: a named check, a brewer step and no step at all.
    assert.equal(loaded.checks.measures?.('pint', 'green'), false);
    assert.equal(loaded.checks.measures?.('split-batch', 'write'), false);
    assert.equal(loaded.checks.measures?.('split-batch', 'nowhere'), false);
  });

  it('gives the step eight hours, and merges no base before it, as only a passing check does', () => {
    assert.ok(loaded.valid);
    const split = loaded.recipes.find('split-batch');
    const pint = loaded.recipes.find('pint');
    // 14 cases x 3 runs x 2 versions are 84 brews of 3 to 5 minutes, which the largest lens holds.
    assert.equal(split?.deadlineMs('measure'), 8 * 60 * 60_000);
    assert.equal(split?.mergesBase('measure'), false);
    // The same question of a passing check that ends a recipe before its pull request is yes.
    assert.equal(pint?.mergesBase('green'), true);
  });
});

describe("a Brewery's recipe with a measuring step", () => {
  const withMeasure = (measure: Record<string, unknown>) =>
    loadRecipes({
      ...readBreweryFiles(join(defaults, '..', 'no-brewery')),
      recipes: [
        {
          path: 'recipes/texts.jsonc',
          text: recipeText(
            'texts',
            [
              { id: 'write', brewer: 'scrivener' },
              { id: 'measure', check: 'measureText', ...measure },
              { action: 'openPullRequest' },
            ],
            { testFirst: false },
          ),
        },
      ],
    });

  it('loads with no route back, and the route a step names when it names one', () => {
    const plain = withMeasure({});
    assert.ok(plain.valid, plain.valid ? '' : plain.problems.join('\n'));
    assert.equal(plain.recipes.find('texts')?.routesTo('measure', 'failed'), undefined);
    const routed = withMeasure({ onFail: { goto: 'write', maxRounds: 2 } });
    assert.ok(routed.valid, routed.valid ? '' : routed.problems.join('\n'));
    assert.equal(routed.recipes.find('texts')?.routesTo('measure', 'failed'), 'write');
  });

  it('refuses a deadline past a year, as the other steps do, and takes one within it', () => {
    const long = withMeasure({ deadline: '400d' });
    assert.ok(!long.valid);
    assert.match(
      long.problems.join('\n'),
      /step "measure" has a deadline of 400d, longer than 365/,
    );
    const kept = withMeasure({ deadline: '90m' });
    assert.ok(kept.valid, kept.valid ? '' : kept.problems.join('\n'));
    assert.equal(kept.recipes.find('texts')?.deadlineMs('measure'), 90 * 60_000);
  });
});

const tree = (batch: string, step: string, attempt: number) =>
  join('/work', 'acme.app', 'attempts', batch, step, String(attempt));

/** The events of `batch` with attempt `attempt` of its measuring step started. */
const measuring = (batch: string, attempt: number): Event[] => {
  const ref = { batchId: batch, stepId: 'measure', attempt };
  return [
    ...orderedBatch.map((event) => ('batchId' in event ? { ...event, batchId: batch } : event)),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: '2026-10-18T12:30:00.000Z' }),
    eventBuilders['step.started']({
      ...ref,
      worktree: {
        repo: 'acme/app',
        path: tree(batch, 'measure', attempt),
        branch: `foedrum/${batch}/measure/${attempt}`,
        commit: 'a'.repeat(40),
      },
    }),
  ];
};

const measures: StepChecks = {
  find: () => [],
  any: () => true,
  proves: () => undefined,
  redProof: () => undefined,
  measures: () => true,
};

const runnerOf = (
  state: () => ReturnType<typeof fold>,
  more: Partial<Parameters<typeof createCheckRunner>[0]> = {},
) => {
  const ran: string[] = [];
  const runner = createCheckRunner({
    state,
    checks: measures,
    repositoryChecks: () => undefined,
    testReport: () => undefined,
    exec: (file) => {
      ran.push(file);
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '', output: '' });
    },
    git: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
    clone: () => join('/work', 'acme.app', 'clone.git'),
    env: { base: {}, forced: {} },
    clock: () => new Date('2026-10-18T12:00:00.000Z'),
    platform: 'linux',
    ...more,
  });
  const attempt = (batchId: string, n: number) =>
    runner.start({
      ref: { batchId, stepId: 'measure', attempt: n },
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
  return { attempt, ran };
};

/** A first measuring that missed the case answer-refusal, as the step measured it. */
const missing = async (): Promise<MeasuredText> => {
  const result = await measureText(
    { changed: [CORRECTNESS, ACCEPTANCE], keys: KEYS, runs: 3 },
    fake(IMPROVED).compare,
  );
  assert.ok(result.kind === 'measured', JSON.stringify(result));
  return result;
};

describe('createCheckRunner: a measuring step', () => {
  it('is blocked on the environment, running no command, when no comparison is wired', async () => {
    const { attempt, ran } = runnerOf(() => fold(measuring('12-1', 1)));
    const end = await attempt('12-1', 1);
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(end.ending.summary, /no tasting comparison/);
    assert.deepEqual(ran, []);
  });

  it("reads the step's worktree, and gives the attempt after a round back the first measuring", async () => {
    const first = await missing();
    const seen: { path: string; before: MeasuredText | undefined }[] = [];
    const ends: TextMeasureEnd[] = [
      {
        ending: { kind: 'failed', retryable: false, reason: 'misses' },
        measuring: first,
        next: first,
      },
      { ending: { kind: 'succeeded', output: null } },
    ];
    let events = measuring('12-1', 1);
    const { attempt } = runnerOf(() => fold(events), {
      textMeasure: async (worktree, before) => {
        seen.push({ path: worktree.path, before });
        return ends[seen.length - 1] ?? assert.fail('measured more than twice');
      },
    });
    const one = await attempt('12-1', 1);
    assert.equal(one.ending.kind, 'failed');
    events = measuring('12-1', 2);
    const two = await attempt('12-1', 2);
    assert.deepEqual(two.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      seen.map(({ path }) => path),
      [tree('12-1', 'measure', 1), tree('12-1', 'measure', 2)],
    );
    assert.equal(seen[0]?.before, undefined);
    assert.equal(seen[1]?.before, first);
  });

  it('starts each attempt from what the attempt before it ended with, per batch, and forgets it when an end that read a result has none', async () => {
    const first = await missing();
    // A measuring that passed keeps every case open again, for the round a Taster or the audit asks.
    const passed: MeasuredText = { ...first, missed: first.cases };
    const skipped: TextMeasureEnd['measuring'] = { kind: 'skipped', reason: 'no cases' };
    const answers: TextMeasureEnd[] = [
      {
        ending: { kind: 'failed', retryable: false, reason: 'misses' },
        measuring: first,
        next: first,
      },
      { ending: { kind: 'succeeded', output: null } },
      { ending: { kind: 'succeeded', output: null }, measuring: first, next: passed },
      { ending: { kind: 'succeeded', output: null }, measuring: skipped },
    ];
    const befores: (MeasuredText | undefined)[] = [];
    const batches: string[] = [];
    let events = measuring('12-1', 1);
    const { attempt } = runnerOf(() => fold(events), {
      textMeasure: async (_worktree, before, _signal, _base, batchId) => {
        befores.push(before);
        batches.push(batchId);
        return answers[befores.length - 1] ?? { ending: { kind: 'succeeded', output: null } };
      },
    });
    // Each attempt is run in the state where only it has started, as the engine runs it.
    const attemptOf = async (batch: string, n: number) => {
      events = measuring(batch, n);
      return attempt(batch, n);
    };
    await attemptOf('12-1', 1);
    // Another batch's first attempt does not read what batch 12-1 sent back.
    await attemptOf('13-1', 1);
    // Batch 12-1's second attempt reads it, and passes: the third starts from that pass.
    await attemptOf('12-1', 2);
    // The third ends on text with no cases, which forgets what the batch had.
    await attemptOf('12-1', 3);
    await attemptOf('12-1', 4);
    assert.deepEqual(befores, [undefined, undefined, first, passed, undefined]);
    assert.deepEqual(batches, ['12-1', '13-1', '12-1', '12-1', '12-1']);
  });

  it('keeps the first measuring through an attempt that read no result', async () => {
    const first = await missing();
    const answers: TextMeasureEnd[] = [
      {
        ending: { kind: 'failed', retryable: false, reason: 'misses' },
        measuring: first,
        next: first,
      },
      { ending: { kind: 'failed', retryable: true, reason: 'the comparison failed' } },
    ];
    const befores: (MeasuredText | undefined)[] = [];
    let events = measuring('12-1', 1);
    const { attempt } = runnerOf(() => fold(events), {
      textMeasure: async (_worktree, before) => {
        befores.push(before);
        return answers[befores.length - 1] ?? { ending: { kind: 'succeeded', output: null } };
      },
    });
    for (const n of [1, 2, 3]) {
      events = measuring('12-1', n);
      await attempt('12-1', n);
    }
    assert.deepEqual(befores, [undefined, first, first]);
  });
});

const measureEnd = async (script: Script, changed: readonly string[] = [CORRECTNESS]) =>
  runTextMeasure(
    {
      changed: async () => changed,
      keys: async () => KEYS,
      compare: fake(script).compare,
      runs: 3,
    },
    {},
  );

describe('the report of a measuring step in the pull request', () => {
  const reported = (output: unknown) => {
    const batch = fold([
      ...orderedBatch,
      ...startedIn('measure', tree('12-1', 'measure', 1), 'a'.repeat(40), { repo: 'acme/app' }),
      eventBuilders['step.finished']({
        batchId: '12-1',
        stepId: 'measure',
        outcome: { kind: 'succeeded', output: output as never },
      }),
    ]).batches.get('12-1');
    assert.ok(batch !== undefined);
    return stepReports(batch);
  };

  it("gives the report the step succeeded with, and the step's summary", async () => {
    const { ending } = await measureEnd(IMPROVED);
    assert.ok(ending.kind === 'succeeded', JSON.stringify(ending));
    const [report] = reported(ending.output);
    assert.equal(report?.stepId, 'measure');
    assert.match(report?.measurement ?? '', /^old: found 1, 1, 0 of 2 defects/m);
    assert.match(report?.measurement ?? '', /^new: found 2, 1, 2 of 2 defects/m);
  });

  it('gives the reason for a step that measured nothing, since there were no cases', async () => {
    const { ending } = await measureEnd(IMPROVED, ['defaults/brewers/cellarman.md']);
    assert.ok(ending.kind === 'succeeded', JSON.stringify(ending));
    const [report] = reported(ending.output);
    assert.match(report?.measurement ?? '', /^no cases/);
  });

  it('gives no report for an out doc that has none, nor for one that did not end done', () => {
    const base = { summary: 'ended', assumptions: [] };
    assert.equal(reported({ status: 'done', ...base })[0]?.measurement, undefined);
    assert.equal(measurementOf({ status: 'failed', ...base, measurement: 'old: 1' }), undefined);
    assert.equal(measurementOf({ status: 'done', ...base, measurement: 'old: 1' }), 'old: 1');
  });
});

describe('measuring text, beside the cases', () => {
  it('measures a change to a recipe, which carries guidance a model reads, as text', async () => {
    const { ending, measuring: result } = await measureEnd(IMPROVED, [
      'defaults/recipes/pint.jsonc',
    ]);
    assert.equal(ending.kind, 'succeeded');
    assert.equal(result?.kind, 'skipped');
  });

  it("takes a failed run's retry for the run, never both records of it", async () => {
    const compare = async ({ version }: { version: string }) =>
      version === 'old'
        ? []
        : [
            // Run 1 failed to find anything and was brewed again; runs 2 and 3 found one defect.
            run('stale-list', 1, []),
            { ...run('stale-list', 1, [ROUTE, BRIEF]), retry: true as const },
            run('stale-list', 2, [ROUTE]),
            run('stale-list', 3, [ROUTE]),
          ];
    const { measurement } = await runTextMeasure(
      { changed: async () => [CORRECTNESS], keys: async () => KEYS, compare, runs: 3 },
      {},
    );
    assert.match(measurement ?? '', /^new: found 2, 1, 1 of 2 defects/m);
  });

  it('counts no tokens for an attempt that recorded no usage, and the sum of the others', async () => {
    const compare = async ({ version }: { version: string }) =>
      [1, 2, 3].map((n) => {
        const record = run('stale-list', n, [ROUTE, BRIEF]);
        return version === 'old'
          ? { ...record, attempts: record.attempts.map((a) => ({ ...a, usage: undefined })) }
          : record;
      });
    const { measurement } = await runTextMeasure(
      { changed: async () => [CORRECTNESS], keys: async () => KEYS, compare, runs: 3 },
      {},
    );
    // The helper's attempt used 100 + 20 + 1,000 + 300 tokens, three times.
    assert.match(measurement ?? '', /^old: .*\b0 tokens/m);
    assert.match(measurement ?? '', /^new: .*\b4,260 tokens/m);
  });

  it('names a file with a line break in its name on one line, and no more than 200 characters of it', async () => {
    const long = `src/${'x'.repeat(300)}.ts`;
    const { ending } = await measureEnd(IMPROVED, [CORRECTNESS, 'src/a\nb.ts', long]);
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.doesNotMatch(ending.summary, /\n/);
    assert.match(ending.summary, /src\/a b\.ts/);
    assert.ok(ending.summary.includes(long.slice(0, 200)));
    assert.ok(!ending.summary.includes(long.slice(0, 201)));
    assert.match(ending.summary, /^the batch changed 2 files/);
    assert.doesNotMatch(ending.summary, /and \d+ more/);
  });

  it('says how many more files there are, past the first five', async () => {
    const outside = Array.from({ length: 8 }, (_, n) => `src/file-${n}.ts`);
    const { ending } = await measureEnd(IMPROVED, outside);
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.match(ending.summary, /src\/file-4\.ts and 3 more$/);
    assert.doesNotMatch(ending.summary, /file-5/);
  });
});
