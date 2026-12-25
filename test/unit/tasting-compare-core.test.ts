import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  AFTER_ROUND_ONE,
  addedLines,
  attemptsOf,
  choiceOf,
  confidenceSpread,
  escapeCell,
  type FinishedAttempt,
  type Key,
  keyProblems,
  nextRun,
  plantedConfidences,
  ROUND_ONE_END,
  type RunRecord,
  readKey,
  recipeText,
  recordOf,
  runFailure,
  SETUPS,
  scoreRun,
  scriptedTastings,
  seededBreweryFiles,
  seededFolders,
  seededTasterOf,
  summarize,
  tableMarkdown,
  tasterLine,
} from '../../scripts/tasting-compare/core.ts';
import { attemptLimits } from '../../src/brewers/attempt-session.ts';
import { settleAttempt } from '../../src/engine/brewer-runner.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import type { Event, Receipt, StuckReason } from '../../src/schemas/events.ts';
import type { TastingFinding } from '../../src/schemas/out-doc.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { eventBuilders } from '../helpers/events.ts';
import { finding as found, kept as recordedFindings } from '../helpers/lens-events.ts';
import { scriptedOutDoc } from '../helpers/nip-fixture.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';
import { stored as withoutConfidence } from '../helpers/stored-finding.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const fixture = join(import.meta.dirname, '..', '..', 'tasting-room', 'seeded');

/** A key of two defects: one in two ranges of a.ts, one in b.ts. */
const KEY: Key = {
  defects: [
    {
      id: 'logic',
      lens: 'diff/correctness',
      file: 'src/a.ts',
      lines: [
        [3, 4],
        [10, 10],
      ],
      what: 'a wrong condition',
      severity: 'minor',
    },
    {
      id: 'unasked',
      lens: 'diff/acceptance',
      file: 'src/b.ts',
      lines: [[5, 7]],
      what: 'unasked',
      severity: 'minor',
    },
  ],
};

const USAGE = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 300 };

const finding = (
  file: string | undefined,
  line: number | undefined,
  lens?: string,
  confidence = 0.8,
) => ({
  ...(file === undefined ? {} : { file }),
  ...(line === undefined ? {} : { line }),
  severity: 'major' as const,
  why: `a finding at ${file}:${line}`,
  introduced: true,
  confidence,
  ...(lens === undefined ? {} : { lens }),
});

/** A run of `setup` whose Tasters ran the given attempts, on tap. */
const run = (
  setup: RunRecord['setup'],
  number: number,
  attempts: RunRecord['attempts'],
  extra: Partial<RunRecord> = {},
): RunRecord => ({ setup, run: number, ended: 'on_tap', wallMs: 60_000, attempts, ...extra });

const attempt = (
  stepId: string,
  lenses: readonly string[],
  findings: RunRecord['attempts'][number]['findings'],
  more: Partial<RunRecord['attempts'][number]> = {},
): RunRecord['attempts'][number] => ({
  stepId,
  lenses,
  failure: undefined,
  findings,
  usage: USAGE,
  turns: 5,
  durationMs: 30_000,
  ...more,
});

describe('the seeded change', () => {
  const key = readKey(readFileSync(join(fixture, 'key.json'), 'utf8'));
  const change = readFileSync(
    join(fixture, '0002-Remind-of-the-items-best-before-soon.patch'),
    'utf8',
  );

  it('plants exactly one defect per default diff lens', () => {
    assert.deepEqual(
      key.defects.map(({ lens }) => lens).sort(),
      SETUPS['together-7'].lenses.toSorted(),
    );
  });

  it('measures the lenses Foedrum ships in defaults/lenses/diff, no fewer and no more', () => {
    const shipped = readdirSync(join(import.meta.dirname, '..', '..', 'defaults', 'lenses', 'diff'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `diff/${name.slice(0, -'.md'.length)}`)
      .sort();
    assert.deepEqual(SETUPS['apart-7'].lenses.toSorted(), shipped);
  });

  it("names, for every defect, ranges of lines the change adds to the defect's file", () => {
    assert.deepEqual(keyProblems(key, change), []);
  });

  it('keeps each line in one defect only', () => {
    const owner = new Map<string, string>();
    for (const { id, file, lines } of key.defects) {
      for (const [from, to] of lines) {
        for (let line = from; line <= to; line += 1) {
          const place = `${file}:${line}`;
          assert.equal(owner.get(place), undefined, `${place} is in ${owner.get(place)} and ${id}`);
          owner.set(place, id);
        }
      }
    }
  });
});

describe('addedLines', () => {
  it('numbers the lines a patch adds by the new file, past context and removed lines', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' one',
      '-two',
      '+TWO',
      '+three',
      ' four',
      '@@ -10 +11,2 @@',
      ' ten',
      '+eleven',
      'diff --git a/new.md b/new.md',
      '--- /dev/null',
      '+++ b/new.md',
      '@@ -0,0 +1 @@',
      '+hello',
      '-- ',
      '2.50.0',
    ].join('\n');
    assert.deepEqual(
      addedLines(patch),
      new Map([
        ['src/a.ts', new Set([2, 3, 12])],
        ['new.md', new Set([1])],
      ]),
    );
  });

  it('reads an added line that starts with ++ as a line of its file, not a header', () => {
    const patch = ['+++ b/x.ts', '@@ -0,0 +1,3 @@', '+++ counter', '+b', '+--c', ''].join('\n');
    assert.deepEqual(addedLines(patch), new Map([['x.ts', new Set([1, 2, 3])]]));
  });

  it('reads past a no-newline marker in the middle of a hunk', () => {
    const marker = '\\ No newline at end of file';
    const patch = ['+++ b/x.ts', '@@ -1 +1 @@', '-old', marker, '+new', marker, ''].join('\n');
    assert.deepEqual(addedLines(patch), new Map([['x.ts', new Set([1])]]));
  });

  it('reads a patch with CRLF line ends', () => {
    const patch = ['+++ b/x.ts', '@@ -0,0 +1,2 @@', '+a', '+b', ''].join('\r\n');
    assert.deepEqual(addedLines(patch), new Map([['x.ts', new Set([1, 2])]]));
  });
});

describe('keyProblems', () => {
  const patch = ['+++ b/src/a.ts', '@@ -0,0 +1,4 @@', '+1', '+2', '+3', '+4', ''].join('\n');

  it('names a range with no added line, and a file the change does not add to', () => {
    assert.deepEqual(keyProblems(KEY, patch), [
      'logic: src/a.ts:10-10 has no line the change adds',
      'unasked: the change adds no line to src/b.ts',
    ]);
  });
});

describe('readKey', () => {
  it('refuses a range that ends before it starts', () => {
    const text = JSON.stringify({
      defects: [
        {
          id: 'x',
          lens: 'diff/correctness',
          file: 'a.ts',
          lines: [[4, 3]],
          what: 'x',
          severity: 'minor',
        },
      ],
    });
    assert.throws(() => readKey(text), /range/);
  });
});

describe('the setups', () => {
  /** The taste step of a setup's recipe. */
  const tasteOf = (name: RunRecord['setup']) =>
    Recipe.parse(parseJsonc(recipeText(name))).steps.find(
      (step) => 'id' in step && step.id === 'taste',
    );

  it('give each a recipe the schema accepts, its Tasters the default taster', () => {
    for (const name of ['apart-7', 'together-7', 'together-nip'] as const) {
      const recipe = Recipe.parse(parseJsonc(recipeText(name)));
      assert.equal(recipe.name, name);
      const tasters = JSON.stringify(tasteOf(name));
      assert.doesNotMatch(tasters, /"brewer":"(?!taster")/, name);
    }
  });

  it("start with Nip's Gauger, which testFirst off skips, so the Cellarman's tests input is skipped too", () => {
    for (const name of ['apart-7', 'together-7', 'together-nip'] as const) {
      const recipe = Recipe.parse(parseJsonc(recipeText(name)));
      assert.equal(recipe.testFirst, false, name);
      assert.deepEqual(
        recipe.steps.slice(0, 2),
        [
          brewerStep('gauge', 'gauger', {
            model: 'standard',
            effort: 'larger',
            when: 'recipe.testFirst',
          }),
          brewerStep('implement', 'cellarman', { model: 'standard', effort: 'larger' }),
        ],
        name,
      );
    }
  });

  it("give each a recipe a Brewery loads with Foedrum's defaults", () => {
    const brewery = makeTempDir('tasting-compare');
    try {
      for (const name of ['apart-7', 'together-7', 'together-nip'] as const) {
        mkdirSync(join(brewery.path, 'recipes'), { recursive: true });
        writeFileSync(join(brewery.path, 'recipes', `${name}.jsonc`), recipeText(name));
      }
      const loaded = loadRecipes(readBreweryFiles(brewery.path));
      assert.deepEqual(loaded.valid ? [] : loaded.problems, []);
    } finally {
      brewery.remove();
    }
  });

  it('taste apart-7 through a parallel group of the seven lenses, one step each', () => {
    const group = tasteOf('apart-7');
    assert.ok(group !== undefined && 'parallel' in group);
    assert.deepEqual(
      group.parallel.map(({ lens }) => lens),
      SETUPS['apart-7'].lenses,
    );
  });

  it("taste together-nip through Nip's three lenses in one step", () => {
    const step = tasteOf('together-nip');
    assert.ok(step !== undefined && 'brewer' in step);
    assert.deepEqual(step.lenses, ['diff/correctness', 'diff/acceptance', 'diff/security']);
  });
});

describe('attemptsOf', () => {
  const finished = (stepId: string, outcome: FinishedAttempt['outcome']): FinishedAttempt => ({
    stepId,
    attempt: 1,
    outcome,
    usage: USAGE,
    receipt: { turns: 7, durationMs: 12_000 },
  });

  it("reads each Taster's findings, tokens, turns and time, and leaves the implementer out", () => {
    const attempts = attemptsOf(
      [
        finished('implement', { kind: 'succeeded', output: {} }),
        finished('security', {
          kind: 'succeeded',
          output: { verdict: 'changes', findings: [finding('src/a.ts', 3)] },
        }),
      ],
      'apart-7',
    );
    assert.deepEqual(attempts, [
      {
        stepId: 'security',
        lenses: ['diff/security'],
        failure: undefined,
        findings: [finding('src/a.ts', 3)],
        usage: USAGE,
        turns: 7,
        durationMs: 12_000,
      },
    ]);
  });

  it('keeps why an attempt failed, with no findings', () => {
    const [failed] = attemptsOf(
      [finished('taste', { kind: 'failed', retryable: true, reason: 'the out doc is invalid' })],
      'together-7',
    );
    assert.equal(failed?.failure, 'failed: the out doc is invalid');
    assert.deepEqual(failed?.findings, []);
  });

  it('reads a Taster that asked a question, or was cancelled, as failed, with no findings', () => {
    const asked = { kind: 'needs_input', questions: [{ id: 'q', text: 'Which lens?' }] };
    const attempts = attemptsOf(
      [
        finished('taste', asked as FinishedAttempt['outcome']),
        finished('taste', { kind: 'cancelled' }),
      ],
      'together-7',
    );
    assert.deepEqual(
      attempts.map(({ failure, findings }) => ({ failure, findings })),
      [
        { failure: 'needs_input', findings: [] },
        { failure: 'cancelled', findings: [] },
      ],
    );
  });

  it('drops a finding the schema refuses, and says so', () => {
    const [read] = attemptsOf(
      [
        finished('taste', {
          kind: 'succeeded',
          output: { findings: [{ file: 'a.ts', why: 'no severity' }, finding('a.ts', 1)] },
        }),
      ],
      'together-nip',
    );
    assert.deepEqual(read?.findings, [finding('a.ts', 1)]);
    assert.equal(read?.failure, 'succeeded with 1 finding the schema refuses');
  });

  it("keeps each finding's confidence in the attempt's record (#817)", () => {
    const [read] = attemptsOf(
      [
        finished('taste', {
          kind: 'succeeded',
          output: {
            findings: [finding('a.ts', 1, undefined, 0.25), finding('a.ts', 2, undefined, 1)],
          },
        }),
      ],
      'together-nip',
    );
    assert.equal(read?.failure, undefined);
    assert.deepEqual(
      read?.findings.map(({ confidence }) => confidence),
      [0.25, 1],
    );
  });

  it('drops a finding with no confidence, or one off the scale, and says so (#817)', () => {
    const { confidence: _, ...without } = finding('a.ts', 2);
    const [read] = attemptsOf(
      [
        finished('taste', {
          kind: 'succeeded',
          output: { findings: [finding('a.ts', 1), without, finding('a.ts', 3, undefined, 1.5)] },
        }),
      ],
      'together-nip',
    );
    assert.deepEqual(read?.findings, [finding('a.ts', 1)]);
    assert.equal(read?.failure, 'succeeded with 2 findings the schema refuses');
  });
});

describe('recordOf', () => {
  /** An event as a run's store holds it. */
  const stored = (event: Event) => ({ event });
  const tasted = stored(
    eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '1-1',
      stepId: 'taste',
      attempt: 1,
      outcome: { kind: 'succeeded', output: { findings: [finding('src/a.ts', 3)] } },
      usage: USAGE,
      // The record reads only these of a receipt.
      receipt: { turns: 4, durationMs: 9_000 } as Receipt,
    }),
  );

  it("reads a batch on tap, and its Tasters' attempts", () => {
    const record = recordOf(
      [tasted, stored(eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }))],
      'together-7',
    );
    assert.equal(record.ended, 'on_tap');
    assert.deepEqual(
      record.attempts.map(({ stepId, findings, turns }) => ({ stepId, findings, turns })),
      [{ stepId: 'taste', findings: [finding('src/a.ts', 3)], turns: 4 }],
    );
  });

  it('reads a Stuck batch by its reason, and one that never ended as not ended', () => {
    const stuck = stored(
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '1-1',
        // The record reads only the kind of a reason.
        reason: { kind: 'attempts_exhausted' } as StuckReason,
      }),
    );
    assert.equal(recordOf([tasted, stuck], 'together-7').ended, 'stuck: attempts_exhausted');
    assert.equal(recordOf([tasted], 'together-7').ended, 'not ended');
    const cancelled = stored(
      eventBuilders['batch.cancelled']({ at: '2026-10-15T12:00:00.000Z', batchId: '1-1' }),
    );
    assert.equal(recordOf([cancelled], 'together-7').ended, 'cancelled');
  });

  it('reads a run its scripted step ended after the first tasting round as after round 1 (ADR 0354)', () => {
    const blocked = (summary: string) =>
      stored(
        eventBuilders['batch.stuck']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '1-1',
          reason: { kind: 'blocked', stepId: 'implement', blockerKind: 'environment', summary },
        }),
      );
    assert.equal(recordOf([tasted, blocked(ROUND_ONE_END)], 'together-7').ended, 'after round 1');
    assert.equal(recordOf([tasted, blocked('No disk left')], 'together-7').ended, 'stuck: blocked');
  });

  it("reads a Taster blocked by its findings as an attempt that reviewed, its findings from the event's record (ADR 0354)", () => {
    // The engine's own recording: `kept` holds no confidence, as `Event` requires.
    const blocked = (more: number) =>
      stored(
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '1-1',
          stepId: 'taste',
          attempt: 1,
          outcome: {
            kind: 'failed',
            retryable: false,
            reason: 'blocked (findings): the Taster asks for changes: One finding',
          },
          findings: recordedFindings(more, found('src/a.ts', 3)),
        }),
      );
    const [read] = recordOf([blocked(0)], 'together-7').attempts;
    assert.deepEqual(read?.findings.map(withoutConfidence), [
      withoutConfidence(found('src/a.ts', 3)),
    ]);
    assert.equal(read?.failure, undefined);
    const [cut] = recordOf([blocked(2)], 'together-7').attempts;
    assert.equal(cut?.failure, 'blocked by its findings, 2 of them not recorded');
    assert.deepEqual(cut?.findings.map(withoutConfidence), [
      withoutConfidence(found('src/a.ts', 3)),
    ]);
  });

  it("ends the scripted Cellarman's and Brewmaster's next turn blocked with the summary a record reads: regression test", () => {
    for (const [name, step] of [
      ['cellarman', 'implement'],
      ['brewmaster', 'plan'],
    ] as const) {
      const found = shippedBrewer(name);
      const ending = settleAttempt(
        {
          exit: { kind: 'exited', code: 0 },
          outDoc: scriptedOutDoc(AFTER_ROUND_ONE),
          denials: 0,
          deniedTools: [],
          turns: 1,
          commits: { kind: 'counted', count: 0 },
        },
        attemptLimits({ brewer: found.brewer, start: 'a'.repeat(40) }),
      );
      assert.deepEqual(
        ending,
        { kind: 'blocked', blockerKind: 'environment', summary: ROUND_ONE_END },
        step,
      );
    }
  });

  it('reads the last end of a batch that was resumed after it was Stuck', () => {
    const stuck = stored(
      eventBuilders['batch.stuck']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '1-1',
        // The record reads only the kind of a reason.
        reason: { kind: 'attempts_exhausted' } as StuckReason,
      }),
    );
    const onTap = stored(eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }));
    assert.equal(recordOf([stuck, tasted, onTap], 'together-7').ended, 'on_tap');
  });
});

describe('runFailure', () => {
  it('is none for a run on tap whose Tasters all succeeded', () => {
    assert.equal(runFailure(run('together-7', 1, [attempt('taste', [], [])])), undefined);
  });

  it('is none for a run its scripted step ended after the first tasting round (ADR 0354)', () => {
    const ended = run('together-7', 1, [attempt('taste', [], [])], { ended: 'after round 1' });
    assert.equal(runFailure(ended), undefined);
  });

  it('names a batch that is not on tap', () => {
    const stuck = run('together-7', 1, [], { ended: 'stuck: attempts at step taste' });
    assert.equal(runFailure(stuck), 'the batch ended stuck: attempts at step taste');
  });

  it('names a failed Taster attempt, even when a retry of it succeeded', () => {
    const record = run('together-7', 1, [
      attempt('taste', [], [], { failure: 'failed: stalled' }),
      attempt('taste', [], []),
    ]);
    assert.equal(runFailure(record), 'taste: failed: stalled');
  });
});

describe('scoreRun', () => {
  const lenses = ['diff/correctness', 'diff/acceptance'];
  const score = (findings: ReturnType<typeof finding>[], stepLenses = lenses) =>
    scoreRun(run('together-nip', 1, [attempt('taste', stepLenses, findings)]), KEY);

  it('finds a defect by a finding in any of its ranges, whatever lens it names', () => {
    const { found } = score([finding('src/a.ts', 10, 'diff/acceptance')]);
    assert.deepEqual(found, [{ defect: 'logic', ownLens: false }]);
  });

  it('counts the defect for its own lens when one of its findings names it', () => {
    const { found } = score([
      finding('src/a.ts', 3, 'diff/acceptance'),
      finding('src/a.ts', 4, 'diff/correctness'),
    ]);
    assert.deepEqual(found, [{ defect: 'logic', ownLens: true }]);
  });

  it('keeps the defect for its own lens when another lens names it after', () => {
    const { found } = score([
      finding('src/a.ts', 4, 'diff/correctness'),
      finding('src/a.ts', 3, 'diff/acceptance'),
    ]);
    assert.deepEqual(found, [{ defect: 'logic', ownLens: true }]);
  });

  it("reads a finding without a lens as its step's one lens", () => {
    const { found } = score([finding('src/a.ts', 3)], ['diff/correctness']);
    assert.deepEqual(found, [{ defect: 'logic', ownLens: true }]);
  });

  it('lists a finding out of range, in another file or with no file among the others', () => {
    const { found, others } = score([
      finding('src/a.ts', 5),
      finding('src/c.ts', 3),
      finding(undefined, undefined),
      finding('src/b.ts', undefined),
    ]);
    assert.deepEqual(found, []);
    assert.equal(others.length, 4);
  });

  it('matches a file given with ./ or backslashes, or as a path that ends in it', () => {
    const { found } = score([
      finding('.\\src\\a.ts', 3),
      finding('/work/batch/src/b.ts', 6, 'diff/acceptance'),
    ]);
    assert.deepEqual(found, [
      { defect: 'logic', ownLens: false },
      { defect: 'unasked', ownLens: true },
    ]);
  });

  it('does not match a file whose name only ends in the same letters', () => {
    const { found, others } = score([finding('xsrc/a.ts', 3), finding('/work/xsrc/a.ts', 3)]);
    assert.deepEqual(found, []);
    assert.equal(others.length, 2);
  });

  it("scores only the defects of the setup's lenses, and lists the others' findings", () => {
    const only = {
      defects: [
        ...KEY.defects,
        { ...KEY.defects[0], id: 'safe', lens: 'diff/necessity', lines: [[20, 20]] },
      ],
    } as Key;
    const { found, others } = scoreRun(
      run('together-nip', 1, [attempt('taste', lenses, [finding('src/a.ts', 20)])]),
      only,
    );
    assert.deepEqual(found, []);
    assert.equal(others.length, 1);
  });
});

describe('plantedConfidences (#817)', () => {
  const lenses = ['diff/correctness', 'diff/acceptance'];

  it("gives the confidence of each finding on a planted defect, in the attempts' order, one per finding", () => {
    const record = run('together-nip', 1, [
      attempt(
        'taste',
        lenses,
        [
          finding('src/a.ts', 3, undefined, 0.9),
          finding('src/a.ts', 10, undefined, 0.6),
          finding('src/b.ts', 6, 'diff/acceptance', 0.4),
        ],
        { durationMs: 1 },
      ),
      attempt('taste', lenses, [finding('src/a.ts', 4, undefined, 0)]),
    ]);
    assert.deepEqual(plantedConfidences(record, KEY), [0.9, 0.6, 0.4, 0]);
  });

  it('leaves out a finding that is on no planted defect, and gives none for a run with none', () => {
    const record = run('together-nip', 1, [
      attempt('taste', lenses, [
        finding('src/a.ts', 5, undefined, 0.7),
        finding('src/c.ts', 3, undefined, 0.2),
        finding(undefined, undefined, undefined, 0.1),
      ]),
    ]);
    assert.deepEqual(plantedConfidences(record, KEY), []);
  });

  it('leaves out a finding on a defect of a lens the setup does not have, as scoreRun lists it among the others', () => {
    const only = {
      defects: [
        ...KEY.defects,
        { ...KEY.defects[0], id: 'safe', lens: 'diff/necessity', lines: [[20, 20]] },
      ],
    } as Key;
    const record = run('together-nip', 1, [
      attempt('taste', lenses, [
        finding('src/a.ts', 20, undefined, 0.5),
        finding('src/a.ts', 3, undefined, 0.7),
      ]),
    ]);
    assert.deepEqual(plantedConfidences(record, only), [0.7]);
  });
});

describe('confidenceSpread (#817)', () => {
  /** The cells of each row of the table, header and rule left out. */
  const rowsOf = (text: string): string[][] =>
    text
      .trim()
      .split('\n')
      .slice(2)
      .map((line) =>
        line
          .slice(1, -1)
          .split('|')
          .map((cell) => cell.trim()),
      );

  it('has a row per group, in the order planted, real, noise, with how many, the lowest, mean and highest confidence', () => {
    const text = confidenceSpread({
      planted: [0.9, 0.7, 0.8],
      real: [0.5, 0.25],
      noise: [0.1],
    });
    assert.deepEqual(
      text
        .trim()
        .split('\n')[0]
        ?.split('|')
        .slice(1, -1)
        .map((c) => c.trim()),
      ['Group', 'Findings', 'Lowest', 'Mean', 'Highest'],
    );
    assert.deepEqual(rowsOf(text), [
      ['planted found', '3', '0.70', '0.80', '0.90'],
      ['real other', '2', '0.25', '0.38', '0.50'],
      ['noise', '1', '0.10', '0.10', '0.10'],
    ]);
  });

  it('shows a group with no finding as a count of 0 and dashes, not as a number', () => {
    assert.deepEqual(rowsOf(confidenceSpread({ planted: [1], real: [], noise: [] })), [
      ['planted found', '1', '1.00', '1.00', '1.00'],
      ['real other', '0', '-', '-', '-'],
      ['noise', '0', '-', '-', '-'],
    ]);
  });

  it('keeps the same three rows when no group has a finding', () => {
    assert.deepEqual(
      rowsOf(confidenceSpread({ planted: [], real: [], noise: [] })).map(([group, count]) => [
        group,
        count,
      ]),
      [
        ['planted found', '0'],
        ['real other', '0'],
        ['noise', '0'],
      ],
    );
  });
});

describe('summarize', () => {
  const apart = (number: number, extra: Partial<RunRecord> = {}): RunRecord =>
    run(
      'apart-7',
      number,
      [
        attempt('correctness', ['diff/correctness'], [finding('src/a.ts', 3)], {
          durationMs: 40_000,
        }),
        attempt('acceptance', ['diff/acceptance'], number === 1 ? [finding('src/b.ts', 5)] : [], {
          durationMs: 20_000,
        }),
        attempt('security', ['diff/security'], [finding('src/z.ts', 1)]),
      ],
      extra,
    );

  it('sums each run, and averages the runs of a setup', () => {
    const [summary] = summarize([apart(1), apart(2)], KEY).filter(
      ({ setup }) => setup === 'apart-7',
    );
    assert.deepEqual(summary?.found, [2, 1]);
    assert.equal(summary?.meanFound, 1.5);
    assert.deepEqual(summary?.perDefect.get('logic'), 2);
    assert.deepEqual(summary?.perDefect.get('unasked'), 1);
    assert.deepEqual(summary?.meanTokens, {
      inputTokens: 300,
      outputTokens: 60,
      cacheReadTokens: 3000,
      cacheWriteTokens: 900,
      total: 4260,
    });
    assert.equal(summary?.meanTurns, 15);
    assert.equal(summary?.meanAttemptMs, 90_000);
    assert.equal(summary?.meanWallMs, 60_000);
    // The group's steps side by side: its longest attempt.
    assert.equal(summary?.meanTasteMs, 40_000);
    assert.deepEqual(
      summary?.others[0]?.map(({ finding: { file } }) => file),
      ['src/z.ts'],
    );
  });

  it("reads Nip's three apart from the apart runs' correctness, acceptance and security steps", () => {
    const nip = summarize([apart(1)], KEY).find(({ setup }) => setup === 'apart-nip');
    assert.equal(nip?.defects, 2);
    assert.deepEqual(nip?.found, [2]);
    assert.equal(nip?.meanTokens.total, 4260);
    assert.equal(nip?.meanTurns, 15);
    // Side by side: the longest of the three attempts. It never ran alone, so it has no wall time.
    assert.equal(nip?.meanTasteMs, 40_000);
    assert.ok(Number.isNaN(nip?.meanWallMs));
    assert.deepEqual(
      nip?.others[0]?.map(({ finding: { file } }) => file),
      ['src/z.ts'],
    );
  });

  it('scores the retry of a failed run, and counts the failed one', () => {
    const failed = apart(1, { ended: 'stuck: attempts' });
    const summary = summarize([failed, apart(1, { retry: true }), apart(2)], KEY).find(
      ({ setup }) => setup === 'apart-7',
    );
    assert.deepEqual(summary?.found, [2, 1]);
    assert.deepEqual(summary?.failed, [{ run: 1, why: 'the batch ended stuck: attempts' }]);
  });

  it("times a step's attempts one after the other, and the steps of a group side by side", () => {
    const record = run('together-7', 1, [
      attempt('taste', [], [], { durationMs: 25_000, failure: 'failed: stalled' }),
      attempt('taste', [], [], { durationMs: 30_000 }),
    ]);
    const together = summarize(
      [
        record,
        run('together-7', 1, [attempt('taste', [], [], { durationMs: 30_000 })], { retry: true }),
      ],
      KEY,
    ).find(({ setup }) => setup === 'together-7');
    assert.equal(together?.meanTasteMs, 30_000);
    const twice = summarize(
      [
        run('together-nip', 1, [
          attempt('taste', [], [], { durationMs: 25_000 }),
          attempt('taste', [], [], { durationMs: 30_000 }),
        ]),
      ],
      KEY,
    ).find(({ setup }) => setup === 'together-nip');
    assert.equal(twice?.meanTasteMs, 55_000);
  });

  it('puts the runs in their order when a retry was recorded after a later run', () => {
    const failed = apart(1, { ended: 'stuck: attempts' });
    const summary = summarize([apart(2), failed, apart(1, { retry: true })], KEY).find(
      ({ setup }) => setup === 'apart-7',
    );
    assert.deepEqual(summary?.found, [2, 1]);
  });
});

describe('nextRun', () => {
  const ok = (setup: RunRecord['setup'], number: number, extra: Partial<RunRecord> = {}) =>
    run(setup, number, [attempt('taste', [], [])], extra);

  it('starts with the first run of the first setup', () => {
    assert.deepEqual(nextRun([], 3), { setup: 'apart-7', run: 1, retry: false });
  });

  it('runs a failed run again once, then goes on', () => {
    const failed = ok('apart-7', 1, { ended: 'stuck: x' });
    assert.deepEqual(nextRun([failed], 3), { setup: 'apart-7', run: 1, retry: true });
    assert.deepEqual(nextRun([failed, { ...failed, retry: true }], 3), {
      setup: 'apart-7',
      run: 2,
      retry: false,
    });
  });

  it("brews each setup's last run before it is done", () => {
    const first = (['apart-7', 'together-7', 'together-nip'] as const).map((setup) => ok(setup, 1));
    assert.deepEqual(nextRun(first, 2), { setup: 'apart-7', run: 2, retry: false });
    assert.deepEqual(nextRun([...first, ok('apart-7', 2), ok('together-7', 2)], 2), {
      setup: 'together-nip',
      run: 2,
      retry: false,
    });
  });

  it('is done once every setup has its runs', () => {
    const records = (['apart-7', 'together-7', 'together-nip'] as const).flatMap((setup) =>
      [1, 2].map((number) => ok(setup, number)),
    );
    assert.equal(nextRun(records, 2), undefined);
  });
});

describe('choiceOf', () => {
  const summary = (setup: string, meanFound: number, total: number) =>
    ({ setup, meanFound, meanTokens: { total } }) as Parameters<typeof choiceOf>[0][number];

  it('tastes together with at least 30 % fewer tokens and at most half a defect fewer found', () => {
    const choice = choiceOf([
      summary('apart-7', 6, 1000),
      summary('together-7', 5.5, 700),
      summary('apart-nip', 2, 1000),
      summary('together-nip', 1.4, 500),
    ]);
    assert.deepEqual(choice, { seven: 'together', nip: 'apart' });
  });

  it('says nothing while a setup has no run, or no scored run', () => {
    assert.deepEqual(choiceOf([summary('apart-7', 6, 1000), summary('apart-nip', 2, 1000)]), {
      seven: undefined,
      nip: undefined,
    });
    const choice = choiceOf([
      summary('apart-7', 6, 1000),
      summary('together-7', Number.NaN, 100),
      summary('apart-nip', Number.NaN, 1000),
      summary('together-nip', 2, 100),
    ]);
    assert.deepEqual(choice, { seven: undefined, nip: undefined });
  });

  it('stays apart when together saves less than 30 %', () => {
    const choice = choiceOf([
      summary('apart-7', 6, 1000),
      summary('together-7', 7, 701),
      summary('apart-nip', 1, 1000),
      summary('together-nip', 2, 100),
    ]);
    assert.deepEqual(choice, { seven: 'apart', nip: 'together' });
  });
});

describe('scriptedTastings', () => {
  /** A run whose Tasters report what the dry run's script gives each step. */
  const played = (setup: RunRecord['setup']): RunRecord => {
    const script = scriptedTastings(setup, KEY);
    const lensesOf = (stepId: string) =>
      setup === 'apart-7' ? [`diff/${stepId}`] : SETUPS[setup].lenses;
    return run(
      setup,
      1,
      Object.entries(script).map(([stepId, [turn]]) =>
        attempt(stepId, lensesOf(stepId), (turn?.tasting?.findings ?? []) as TastingFinding[]),
      ),
    );
  };

  it('gives every Taster step of a setup one turn, and the implementer none', () => {
    assert.deepEqual(Object.keys(scriptedTastings('apart-7', KEY)).sort(), [
      'acceptance',
      'correctness',
      'cross-platform',
      'design-conformance',
      'necessity',
      'security',
      'test-design',
    ]);
    assert.deepEqual(Object.keys(scriptedTastings('together-7', KEY)), ['taste']);
  });

  it('gives every finding the dry run scripts a confidence from 0 to 1, as the schema now requires (#817)', () => {
    for (const setup of ['apart-7', 'together-7', 'together-nip'] as const) {
      const findings = Object.values(scriptedTastings(setup, KEY)).flatMap((turns) =>
        turns.flatMap((turn) => turn.tasting?.findings ?? []),
      );
      assert.ok(findings.length > 0, setup);
      for (const each of findings) {
        const { confidence } = each as { confidence?: unknown };
        assert.ok(
          typeof confidence === 'number' && confidence >= 0 && confidence <= 1,
          `${setup}: ${JSON.stringify(each)}`,
        );
      }
    }
  });

  it("reports each defect of the step's lenses, so the dry run finds them all by their own lens", () => {
    for (const setup of ['apart-7', 'together-nip'] as const) {
      assert.deepEqual(scoreRun(played(setup), KEY), {
        found: [
          { defect: 'logic', ownLens: true },
          { defect: 'unasked', ownLens: true },
        ],
        others: [],
      });
    }
  });
});

describe('escapeCell', () => {
  it('keeps model text from breaking out of its table cell', () => {
    assert.equal(
      escapeCell('a | b\r\n<script> `x` *y* [z](u) \\'),
      'a \\| b &lt;script&gt; \\`x\\` \\*y\\* \\[z\\](u) \\\\',
    );
  });
});

describe('tableMarkdown', () => {
  it("shows each setup's defects found, other findings, tokens and time, and the choice", () => {
    const text = tableMarkdown(
      summarize(
        [
          run('apart-7', 1, [
            attempt('correctness', ['diff/correctness'], [finding('src/a.ts', 3)]),
          ]),
          run('together-nip', 1, [
            attempt(
              'taste',
              ['diff/correctness', 'diff/acceptance'],
              [{ ...finding('src/q.ts', 1), why: 'too slow' }],
            ),
          ]),
        ],
        KEY,
      ),
      KEY,
    );
    assert.match(text, /\| apart-7 \| 1 \/ 2 \| 1 \| 1 \| 0 \|/);
    assert.match(text, /\| together-nip \| 0 \/ 2 \| 0 \| 0 \| 1 \|/);
    assert.match(text, /\| logic \| diff\/correctness \| 1\/1 \|/);
    // Attempts, Tasting, Wall and the failed runs end each row; apart-nip never ran alone.
    assert.match(text, /\| apart-7 \|[^\n]*\| 30 s \| 30 s \| 60 s \| 0 \|\n/);
    assert.match(text, /\| apart-nip \|[^\n]*\| 30 s \| 30 s \| - \| 0 \|\n/);
    assert.match(
      text,
      /Other findings of together-nip, scored run 1:\n\n- taste: major in src\/q\.ts:1: too slow\n/,
    );
    assert.match(
      text,
      /\n- Nip's three lenses as measured, which nip has a fourth beside since ADR 0343: apart \(apart-nip against together-nip\)\n/,
    );
  });

  it('says a setup with no runs has none, instead of an average of nothing', () => {
    const text = tableMarkdown(summarize([], KEY), KEY);
    assert.match(text, /\| together-7 \| no runs \|/);
    assert.match(
      text,
      /\n- Nip's three lenses as measured, which nip has a fourth beside since ADR 0343: not measured /,
    );
    assert.match(text, /\n- Seven lenses: not measured /);
  });
});

// The line per planted defect: in how many of a setup's scored runs the defect was found by
// its own lens, found by others only, or by none, as `own N, other N, none N`; `-` where the setup
// has no scored run or does not plant the defect, as the found-count table beside it does.
describe('tableMarkdown, defect by defect (#847)', () => {
  const FOUND_BY = '| Defect found by | Lens | apart-7 | together-7 | apart-nip | together-nip |';
  const apartRun = (
    number: number,
    steps: { correctness?: TastingFinding[]; acceptance?: TastingFinding[] },
    extra: Partial<RunRecord> = {},
  ): RunRecord =>
    run(
      'apart-7',
      number,
      [
        attempt('correctness', ['diff/correctness'], steps.correctness ?? []),
        attempt('acceptance', ['diff/acceptance'], steps.acceptance ?? []),
        attempt('security', ['diff/security'], []),
      ],
      extra,
    );
  const textOf = (records: RunRecord[], key: Key = KEY): string =>
    tableMarkdown(summarize(records, key), key);

  it('shows, per defect and setup, the scored runs its own lens found it in, the runs only others found it in, and the runs that missed it', () => {
    const text = textOf([
      // logic found by its own lens; unasked missed.
      apartRun(1, { correctness: [finding('src/a.ts', 3)] }),
      // logic found by acceptance only; unasked found by its own lens.
      apartRun(2, { acceptance: [finding('src/a.ts', 3), finding('src/b.ts', 5)] }),
      // both missed.
      apartRun(3, {}),
    ]);
    assert.ok(text.includes(`\n${FOUND_BY}\n`), text);
    assert.ok(
      text.includes(
        '\n| logic | diff/correctness | own 1, other 1, none 1 | - | own 1, other 1, none 1 | - |\n',
      ),
      text,
    );
    assert.ok(
      text.includes(
        '\n| unasked | diff/acceptance | own 1, other 0, none 2 | - | own 1, other 0, none 2 | - |\n',
      ),
      text,
    );
  });

  it('counts a defect found by a finding that names its lens as its own, also in a setup of lenses together', () => {
    const text = textOf([
      run('together-nip', 1, [
        attempt(
          'taste',
          ['diff/correctness', 'diff/acceptance', 'diff/security'],
          [finding('src/a.ts', 3, 'diff/correctness'), finding('src/b.ts', 5, 'diff/correctness')],
        ),
      ]),
    ]);
    assert.ok(
      text.includes('\n| logic | diff/correctness | - | - | - | own 1, other 0, none 0 |\n'),
      text,
    );
    assert.ok(
      text.includes('\n| unasked | diff/acceptance | - | - | - | own 0, other 1, none 0 |\n'),
      text,
    );
  });

  it('counts only the scored runs, leaving out a run that failed', () => {
    const text = textOf([
      apartRun(1, { correctness: [finding('src/a.ts', 3)] }),
      apartRun(2, { correctness: [finding('src/a.ts', 3)] }, { ended: 'stuck: attempts' }),
    ]);
    assert.ok(
      text.includes(
        '\n| logic | diff/correctness | own 1, other 0, none 0 | - | own 1, other 0, none 0 | - |\n',
      ),
      text,
    );
  });

  it('shows a dash for a setup that has no scored run, or does not plant the defect', () => {
    const withSafe: Key = {
      defects: [
        ...KEY.defects,
        {
          id: 'safe',
          lens: 'diff/necessity',
          file: 'src/c.ts',
          lines: [[1, 2]],
          what: 'unsafe',
          severity: 'minor',
        },
      ],
    };
    const text = textOf(
      [
        run('apart-7', 1, [attempt('necessity', ['diff/necessity'], [finding('src/c.ts', 1)])]),
        run('together-nip', 1, [
          attempt('taste', ['diff/correctness', 'diff/acceptance', 'diff/security'], []),
        ]),
      ],
      withSafe,
    );
    assert.ok(
      text.includes('\n| safe | diff/necessity | own 1, other 0, none 0 | - | - | - |\n'),
      text,
    );
    assert.ok(
      text.includes(
        '\n| logic | diff/correctness | own 0, other 0, none 1 | - | own 0, other 0, none 1 | own 0, other 0, none 1 |\n',
      ),
      text,
    );
  });

  it('keeps the found counts per defect of the table above it', () => {
    const text = textOf([
      apartRun(1, { correctness: [finding('src/a.ts', 3)] }),
      apartRun(2, { acceptance: [finding('src/a.ts', 3)] }),
      apartRun(3, {}),
    ]);
    assert.ok(
      text.includes('\n| Defect | Lens | apart-7 | together-7 | apart-nip | together-nip |\n'),
    );
    assert.ok(text.includes('\n| logic | diff/correctness | 2/3 | - | 2/3 | - |\n'), text);
    assert.ok(text.includes('\n| unasked | diff/acceptance | 0/3 | - | 0/3 | - |\n'), text);
  });
});

describe('a seeded run on a given model and effort', () => {
  const SETUP_NAMES = ['apart-7', 'together-7', 'together-nip'] as const;
  const ON_LEVEL = { model: 'strong', effort: 'full' } as const;
  const ON_ID = { model: 'claude-opus-5-5', effort: 'moderate' } as const;

  /** The recipe a seeded run's Brewery gets for `setup`. */
  const recipeOf = (setup: RunRecord['setup'], taster?: typeof ON_LEVEL | typeof ON_ID) =>
    Recipe.parse(parseJsonc(seededBreweryFiles(setup, taster)[`recipes/${setup}.jsonc`] ?? ''));

  /** Every brewer step of a recipe, a parallel group's included, as brewer, model and effort. */
  const brewerSteps = (recipe: Recipe) =>
    recipe.steps
      .flatMap((step) => ('parallel' in step ? step.parallel : [step]))
      .flatMap((step) =>
        'brewer' in step ? [{ brewer: step.brewer, model: step.model, effort: step.effort }] : [],
      );

  it('puts every Taster step of every setup on the level and effort given', () => {
    for (const setup of SETUP_NAMES) {
      const tasters = brewerSteps(recipeOf(setup, ON_LEVEL)).filter(
        ({ brewer }) => brewer === 'taster',
      );
      assert.equal(tasters.length, setup === 'apart-7' ? 7 : 1, setup);
      for (const step of tasters) {
        assert.deepEqual(step, { brewer: 'taster', model: 'strong', effort: 'full' }, setup);
      }
      assert.equal(seededBreweryFiles(setup, ON_LEVEL)['models.jsonc'], undefined, setup);
    }
  });

  it("reaches a model id through models.jsonc's strong, which no other step names", () => {
    for (const setup of SETUP_NAMES) {
      const models = seededBreweryFiles(setup, ON_ID)['models.jsonc'];
      assert.deepEqual(parseJsonc(models ?? ''), {
        claude_sub: { kind: 'claude', models: { strong: 'claude-opus-5-5' } },
      });
      for (const { brewer, model, effort } of brewerSteps(recipeOf(setup, ON_ID))) {
        if (brewer === 'taster')
          assert.deepEqual({ model, effort }, { model: 'strong', effort: 'moderate' }, setup);
        else assert.notEqual(model, 'strong', `${setup}: ${brewer}`);
      }
    }
  });

  it('keeps the scripted implement step and every other step as they are', () => {
    for (const setup of SETUP_NAMES) {
      for (const taster of [ON_LEVEL, ON_ID]) {
        const others = (recipe: Recipe) =>
          recipe.steps.filter((step) => !('id' in step) || step.id !== 'taste');
        assert.deepEqual(
          others(recipeOf(setup, taster)),
          others(Recipe.parse(parseJsonc(recipeText(setup)))),
          setup,
        );
      }
    }
  });

  it('keeps the records of a run given them apart, in a folder per model and effort', () => {
    assert.deepEqual(seededFolders(ON_ID), ['seeded', 'claude-opus-5-5-moderate']);
    assert.deepEqual(seededFolders(ON_LEVEL), ['seeded', 'strong-full']);
    assert.deepEqual(seededFolders({ model: 'claude-opus-5-5[1m]', effort: 'larger' }), [
      'seeded',
      'claude-opus-5-5_1m_-larger',
    ]);
  });

  it('leaves a run without them as it is: its recipe, no models.jsonc, and the default folder', () => {
    assert.equal(seededTasterOf({}), undefined);
    assert.deepEqual(seededFolders(), []);
    for (const setup of SETUP_NAMES) {
      assert.deepEqual(seededBreweryFiles(setup), {
        [`recipes/${setup}.jsonc`]: recipeText(setup),
      });
      for (const { brewer, model, effort } of brewerSteps(recipeOf(setup))) {
        if (brewer === 'taster')
          assert.deepEqual({ model, effort }, { model: 'standard', effort: 'moderate' });
      }
    }
  });

  it('heads the table with the model and effort asked and the models the receipts named', () => {
    const records = [
      run('together-7', 2, [
        attempt('taste', ['diff/correctness'], [], { models: ['claude-opus-5-5'] }),
      ]),
      run('apart-7', 1, [
        attempt('correctness', ['diff/correctness'], [], { models: ['claude-haiku-5-5'] }),
        attempt('security', ['diff/security'], [], { models: ['claude-opus-5-5'] }),
      ]),
      run('together-nip', 1, [attempt('taste', ['diff/correctness'], [])]),
    ];
    assert.equal(
      tasterLine(ON_ID, records),
      'Tasters on claude-opus-5-5 at moderate; ran on claude-opus-5-5, claude-haiku-5-5',
    );
    assert.equal(
      tasterLine(ON_LEVEL, [run('together-7', 1, [attempt('taste', ['diff/correctness'], [])])]),
      'Tasters on strong at full; ran on: not named',
    );
  });

  it('reads --model and --effort for the seeded mode alone, and refuses each wrong one', () => {
    assert.deepEqual(seededTasterOf({ ...ON_ID }), ON_ID);
    assert.deepEqual(seededTasterOf({ ...ON_LEVEL }), ON_LEVEL);
    assert.equal(seededTasterOf({ real: true, ...ON_ID }), undefined);
    assert.equal(seededTasterOf({ brewer: 'taster', ...ON_ID }), undefined);
    assert.equal(seededTasterOf({ plan: true }), undefined);
    assert.throws(() => seededTasterOf({ plan: true, ...ON_ID }), /--plan/);
    assert.throws(() => seededTasterOf({ model: 'strong' }), /needs --effort/);
    assert.throws(() => seededTasterOf({ effort: 'moderate' }), /needs --model/);
    assert.throws(() => seededTasterOf({ model: 'Opus!', effort: 'moderate' }), /--model takes/);
    assert.throws(() => seededTasterOf({ model: 'strong', effort: 'max' }), /--effort takes/);
  });
});
