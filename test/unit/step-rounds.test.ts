// The Gauger's rounds as the checks read them (ADR 1798a): the places a rewind leaves a round whole,
// cuts it or drops it, and the readers that lay the rounds' files end to end.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keptTestsOf } from '../../src/checks/kept-findings.ts';
import { judgeMapped } from '../../src/checks/red-proof.ts';
import {
  keptPaths,
  type Rounds,
  readRounds,
  spanOf,
  stepCommits,
} from '../../src/checks/step-commits.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import { parseJunit } from '../../src/formats/junit.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { isAncestorOf, lineOf, type Parents } from '../helpers/commit-history.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { batchOf, deadlineAt } from '../helpers/rewind-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const sha = (letter: string): string => letter.repeat(40);
const START = sha('a');
const T1 = sha('b');
const CODE = sha('c');
const T2 = sha('d');
/** A commit inside the Gauger's second round, which no attempt started at or recorded as its tip. */
const INSIDE = sha('e');
const T3 = sha('f');
const failed: StepOutcome = { kind: 'failed', retryable: false, reason: 'tests fail' };

/**
 * Attempt `attempt` of step `stepId`, started in a worktree at `from` (none when `from` is
 * undefined) and ended as `outcome` with `tip` recorded; never ended when `outcome` is undefined.
 */
const attemptOf = (
  stepId: string,
  attempt: number,
  from: string | undefined,
  {
    tip,
    outcome = { kind: 'succeeded', output: null },
  }: { tip?: string; outcome?: StepOutcome } = {},
): Event[] => {
  const ids = { batchId: '12-1', stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ids, deadlineAt }),
    eventBuilders['step.started']({
      at,
      ...ids,
      ...(from === undefined
        ? {}
        : {
            worktree: {
              repo: 'acme/api',
              path: `/work/acme.api/attempts/12-1/${stepId}/${attempt}`,
              branch: `foedrum/12-1/${stepId}/${attempt}`,
              commit: from,
            },
          }),
    }),
    eventBuilders['step.finished']({
      at,
      ...ids,
      outcome,
      ...(tip === undefined ? {} : { tip }),
    }),
  ];
};

const rewoundTo = (toStepId: string, commit: string, repo = 'acme/api'): Event =>
  eventBuilders['batch.rewound']({
    batchId: '12-1',
    toStepId,
    by: 'maintainer',
    via: 'terminal',
    shas: { [repo]: commit },
  });

/** A commit in the Cellarman's code between the Gauger's rounds, and one in its code after the last. */
const BETWEEN = sha('7');
const AFTER = sha('8');

/**
 * The history of `twoRounds`: the Gauger's first round, the Cellarman's code, and the second round,
 * which holds `INSIDE`; the Cellarman's code after it reaches `AFTER`.
 */
const lineOfRounds = lineOf(START, T1, BETWEEN, CODE, INSIDE, T2, AFTER);

/**
 * The commits of the gauge step after `events`, with git answering ancestry from `history`: a
 * commit it lacks is git failing, so a test that names no history shows that nothing was asked.
 */
const commitsOf = async (
  events: Event[],
  history: Parents = {},
  asked: [commit: string, of: string][] = [],
) => {
  const ancestry = isAncestorOf(history);
  return stepCommits(batchOf(events), 'gauge', (commit, of) => {
    asked.push([commit, of]);
    return ancestry(commit, of);
  });
};

/** The Gauger's first round, the Cellarman's code, and the Gauger's second round. */
const twoRounds: Event[] = [
  ...attemptOf('gauge', 1, START, { tip: T1 }),
  ...attemptOf('implement', 1, T1, { tip: CODE }),
  ...attemptOf('gauge', 2, CODE, { tip: T2 }),
];

describe('stepCommits: which rounds of the Gauger it gives (ADR 1798a)', () => {
  it('has no commits for a step the batch has none of', async () => {
    assert.equal(await stepCommits(batchOf([]), 'gauge', isAncestorOf({})), undefined);
  });

  it('gives no range for a round that recorded no tip or whose worktree is not known, and keeps the rest', async () => {
    const events = [
      ...attemptOf('gauge', 1, START, { tip: T1 }),
      ...attemptOf('gauge', 2, CODE),
      ...attemptOf('gauge', 3, undefined, { tip: T3 }),
    ];
    assert.deepEqual(await commitsOf(events), [{ from: START, to: T1 }]);
    assert.equal(await commitsOf(attemptOf('gauge', 1, undefined, { tip: T1 })), undefined);
  });

  it('asks git nothing when the batch was never rewound: regression test', async () => {
    const asked: [string, string][] = [];
    assert.deepEqual(await commitsOf(twoRounds, lineOfRounds, asked), [
      { from: START, to: T1 },
      { from: CODE, to: T2 },
    ]);
    assert.deepEqual(asked, []);
  });

  it('keeps a round whole when the rewind names another repository than the Gauger worked in', async () => {
    const asked: [string, string][] = [];
    const events = [...twoRounds, rewoundTo('implement', T1, 'other/repo')];
    assert.deepEqual(await commitsOf(events, lineOfRounds, asked), [
      { from: START, to: T1 },
      { from: CODE, to: T2 },
    ]);
    assert.deepEqual(asked, []);
  });

  it('leaves out a round of the code between the rounds that started after the commit a rewind put the batch at', async () => {
    // Rewound to the Cellarman at T1, where its first attempt started: its code and the round after it are gone.
    assert.deepEqual(await commitsOf([...twoRounds, rewoundTo('implement', T1)], lineOfRounds), [
      { from: START, to: T1 },
    ]);
  });

  it('leaves out the rounds a first rewind dropped when a second rewind follows, whichever commit it names', async () => {
    const events = [
      ...twoRounds,
      // Rewound to the Gauger at the start: the second round and the code before it run again.
      rewoundTo('gauge', START),
      ...attemptOf('gauge', 3, START, { tip: T3 }),
      ...attemptOf('implement', 2, T3, { tip: sha('6'), outcome: failed }),
      rewoundTo('implement', T3),
    ];
    // The third round branches off the start: the first two rounds lie on no line through T3.
    const history = { ...lineOfRounds, [T3]: START };
    assert.deepEqual(await commitsOf(events, history), [{ from: START, to: T3 }]);
  });

  it('cuts the last round at the commit a rewind put the batch inside it, though the Cellarman ran after it', async () => {
    const events = [
      ...twoRounds,
      ...attemptOf('implement', 2, T2, { outcome: failed }),
      rewoundTo('implement', INSIDE),
    ];
    assert.deepEqual(await commitsOf(events, lineOfRounds), [
      { from: START, to: T1 },
      { from: CODE, to: INSIDE },
    ]);
  });

  it('keeps that cut once the Cellarman started again at the commit the rewind put the batch', async () => {
    const events = [
      ...twoRounds,
      rewoundTo('implement', INSIDE),
      ...attemptOf('implement', 2, INSIDE, { outcome: failed }),
    ];
    assert.deepEqual(await commitsOf(events, lineOfRounds), [
      { from: START, to: T1 },
      { from: CODE, to: INSIDE },
    ]);
  });

  it('cuts the last round before the one the Gauger starts at the commit a rewind to it put the batch inside', async () => {
    const events = [
      ...twoRounds,
      rewoundTo('gauge', INSIDE),
      ...attemptOf('gauge', 3, INSIDE, { tip: T3 }),
    ];
    const history = { ...lineOfRounds, [T3]: INSIDE };
    assert.deepEqual(await commitsOf(events, history), [
      { from: START, to: T1 },
      { from: CODE, to: INSIDE },
      { from: INSIDE, to: T3 },
    ]);
  });
});

// Each row is a rewind of the batch at `commit` to `step`, after `twoRounds` and, when `cellarman`
// says so, the Cellarman's second attempt, which ran after the last round and wrote the code
// `AFTER` ends. `kept` is what the Gauger's commits are afterwards (ADR 1798a).
describe('stepCommits: where a rewind put the batch, by ancestry (ADR 1798a)', () => {
  const rounds = {
    first: { from: START, to: T1 },
    second: { from: CODE, to: T2 },
    cut: { from: CODE, to: INSIDE },
  };
  const rows: {
    name: string;
    step: string;
    commit: string;
    cellarman: boolean;
    kept: { from: string; to: string }[];
    unchanged?: true;
  }[] = [
    {
      name: 'in the Cellarman’s code after the last round, which the last round does not hold',
      step: 'implement',
      commit: AFTER,
      cellarman: true,
      kept: [rounds.first, rounds.second],
    },
    {
      name: 'in the Cellarman’s code between the two rounds, which no round holds',
      step: 'implement',
      commit: BETWEEN,
      cellarman: false,
      kept: [rounds.first],
    },
    {
      name: 'in the last round',
      step: 'implement',
      commit: INSIDE,
      cellarman: true,
      kept: [rounds.first, rounds.cut],
      unchanged: true,
    },
    {
      name: 'at the tip of the last round',
      step: 'implement',
      commit: T2,
      cellarman: true,
      kept: [rounds.first, rounds.second],
      unchanged: true,
    },
    {
      name: 'at the start of the last round',
      step: 'gauge',
      commit: CODE,
      cellarman: false,
      kept: [rounds.first],
      unchanged: true,
    },
  ];

  for (const { name, step, commit, cellarman, kept, unchanged } of rows) {
    const regression = unchanged === true ? ': regression test' : '';
    // The attempt the rewind schedules: the next one of its step, after those of `twoRounds` and the Cellarman's second.
    const nextAttempt = step === 'gauge' || cellarman ? 3 : 2;
    for (const next of [false, true]) {
      it(`rewound to the ${step} step ${name}, ${next ? 'once its next attempt ran' : 'before it ran'}${regression}`, async () => {
        const events = [
          ...twoRounds,
          ...(cellarman ? attemptOf('implement', 2, T2, { outcome: failed }) : []),
          rewoundTo(step, commit),
          ...(next ? attemptOf(step, nextAttempt, commit, { outcome: failed }) : []),
        ];
        assert.deepEqual(await commitsOf(events, lineOfRounds), kept);
      });
    }
  }

  it('keeps the cut of a round a first rewind cut when a second rewind puts the batch on the new line', async () => {
    const events = [
      ...twoRounds,
      rewoundTo('gauge', INSIDE),
      ...attemptOf('gauge', 3, INSIDE, { tip: T3 }),
      ...attemptOf('implement', 2, T3, { outcome: failed }),
      rewoundTo('implement', T3),
      ...attemptOf('implement', 3, T3, { outcome: failed }),
    ];
    assert.deepEqual(await commitsOf(events, { ...lineOfRounds, [T3]: INSIDE }), [
      rounds.first,
      rounds.cut,
      { from: INSIDE, to: T3 },
    ]);
  });

  it('keeps a round of the run after the rewind when a recipe is chosen after it', async () => {
    const events = [
      ...twoRounds,
      rewoundTo('gauge', START),
      ...attemptOf('gauge', 3, START, { tip: T3 }),
      recipeChosenBy.label({ batchId: '12-1', recipe: 'deep-brew', reason: 'label' }),
    ];
    assert.deepEqual(await commitsOf(events, { ...lineOfRounds, [T3]: START }), [
      { from: START, to: T3 },
    ]);
  });
});

describe('spanOf and readRounds (ADR 1798a)', () => {
  const rounds: Rounds = [
    { from: START, to: T1 },
    { from: CODE, to: T2 },
  ];
  const added = (path: string, lines: string[]): string =>
    [
      `diff --git a/${path} b/${path}`,
      '--- /dev/null',
      `+++ b/${path}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
      '',
    ].join('\n');
  const reading = (answers: Record<string, string>) => {
    const asked: string[] = [];
    const git: Git = async (_cwd, args) => {
      const range = `${args.at(-3)}..${args.at(-2)}`;
      asked.push(range);
      const answer = answers[range];
      return answer === undefined
        ? { code: 128, stdout: '', stderr: 'fatal: bad revision\n' }
        : { code: 0, stdout: answer, stderr: '' };
    };
    return { git, asked };
  };

  it('spans from the first round’s start to the last round’s tip', () => {
    assert.deepEqual(spanOf(rounds), { from: START, to: T2 });
    assert.deepEqual(spanOf([{ from: CODE, to: T1 }]), { from: CODE, to: T1 });
  });

  it('reads each round in its own range, one after the other', async () => {
    const { git, asked } = reading({
      [`${START}..${T1}`]: added('test/a.test.ts', ['one']),
      [`${CODE}..${T2}`]: added('test/b.test.ts', ['two']),
    });
    const read = await readRounds(git, '/clone', rounds, { removedAt: true });
    assert.deepEqual(asked, [`${START}..${T1}`, `${CODE}..${T2}`]);
    assert.ok('files' in read);
    assert.deepEqual(
      read.files.map(({ newPath, added, removedAt }) => [newPath, added, removedAt]),
      [
        ['test/a.test.ts', ['one'], []],
        ['test/b.test.ts', ['two'], []],
      ],
    );
  });

  it('gives the error of the round git cannot read, and reads no round after it', async () => {
    const { git, asked } = reading({ [`${CODE}..${T2}`]: added('test/b.test.ts', ['two']) });
    assert.deepEqual(await readRounds(git, '/clone', rounds), { error: 'fatal: bad revision' });
    assert.deepEqual(asked, [`${START}..${T1}`]);
  });
});

describe('what the readers keep of files that two rounds changed (ADR 1798a)', () => {
  const file = (path: string, lines: number[], oldPath: string | undefined = path): DiffFile => ({
    ...(oldPath === undefined ? {} : { oldPath }),
    newPath: path,
    added: lines.map((line) => `line ${line}`),
    addedAt: lines,
    removed: [],
  });
  const deleted = (path: string): DiffFile => ({ oldPath: path, added: [], removed: ['x'] });

  it('names each kept path once, and none a later round deleted', () => {
    const diff = [
      file('test/a.test.ts', [1], undefined),
      file('test/b.test.ts', [1], undefined),
      file('test/a.test.ts', [5]),
      deleted('test/b.test.ts'),
    ];
    assert.deepEqual(keptPaths(diff), ['test/a.test.ts']);
  });

  it('names a path a later round added again after an earlier round deleted it', () => {
    const diff = [deleted('test/a.test.ts'), file('test/a.test.ts', [1], undefined)];
    assert.deepEqual(keptPaths(diff), ['test/a.test.ts']);
  });

  it('keeps the lines of every round for a file, and none for a file a later round deleted', () => {
    const red = [
      file('test/a.test.ts', [1, 2], undefined),
      file('test/b.test.ts', [1], undefined),
      file('src/c.ts', [1], undefined),
      file('test/a.test.ts', [7]),
      deleted('test/b.test.ts'),
    ];
    const kept = keptTestsOf({
      held: new Set(),
      red,
      isTest: (path) => path.startsWith('test/'),
    });
    assert.deepEqual(
      [...kept.lines].map(([path, lines]) => [path, [...lines].sort((a, b) => a - b)]),
      [['test/a.test.ts', [1, 2, 7]]],
    );
  });

  it('judges a skip a first round added in a file a second round changed elsewhere', () => {
    const module: TestMapModule = {
      name: 'ts',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'junit', path: 'report.xml' },
      coverage: 'none',
    };
    const modules: EffectiveModule[] = [{ module, added: false }];
    const parsed = parseJunit(`<testsuites>
  <testcase name="multiplies" file="test/calc.test.ts" line="18"><failure message="not implemented"/></testcase>
  <testcase name="skipped later" file="test/calc.test.ts" line="30"><skipped/></testcase>
</testsuites>`);
    assert.ok(parsed.readable);
    const verdict = judgeMapped({
      reports: [parsed.report],
      unreported: [],
      // The first round added line 30, the second line 18, in the same file.
      diff: [file('test/calc.test.ts', [30], undefined), file('test/calc.test.ts', [18])],
      modules,
      root: '/work/acme.api',
      foldCase: false,
    });
    assert.deepEqual(verdict, {
      proven: false,
      why: 'test "skipped later" is skipped at test/calc.test.ts:30, a line the step added, so it proves nothing',
    });
  });
});
