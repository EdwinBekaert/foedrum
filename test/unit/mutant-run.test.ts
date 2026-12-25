// Brett's mutants run around the brewer runner: once a Brett attempt succeeded, the
// engine checks its mutants against the change, runs the test files each mutant names, and the
// batch's, once unmutated in a scratch tree and once per valid mutant in a fresh one, and records
// each verdict on the attempt's end. A fake git, fake scratch trees and a fake test run.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { diffArgs, writtenLines } from '../../src/checks/adr-list.ts';
import type { TestRun, TestRunEnd, TestScope } from '../../src/checks/check-runner.ts';
import { mutated } from '../../src/checks/mutant-run.ts';
import { mutantCheck } from '../../src/checks/mutants.ts';
import type { MappedReport } from '../../src/checks/red-proof.ts';
import type { MapRead, ReadTestMapAt } from '../../src/checks/test-map.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { TestResult } from '../../src/formats/test-report.ts';
import { messageOf } from '../../src/platform/errors.ts';
import { Event, MAX_MUTANT_TEXT, type MutantRecord } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import type { CommitTree } from '../../src/workspace/merge-tree-git.ts';
import { moved as movedColour, written as writtenColour } from '../helpers/adr-list.ts';
import { baselineRecord, baselinesOf } from '../helpers/baselines.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import {
  afterOnlyMove,
  afterSharedMove,
  beforeSharedMove,
  colouredMoveDiff,
  colouredOnlyMoveDiff,
  colouredSharedMoveDiff,
  FRESH,
  KEEP,
  LIMIT,
  movedFile,
  plainMoveDiff,
  plainOnlyMoveDiff,
  plainSharedMoveDiff,
  RATE,
  SHARED,
  TOTAL,
} from '../helpers/moved-diff.ts';
import { type Mutant, mutantEdit } from '../helpers/mutant-edit.ts';
import { onTheLineTo } from '../helpers/on-the-line-to.ts';

const t0 = new Date('2026-11-03T12:00:00.000Z');
const deadlineAt = '2026-11-03T12:20:00.000Z';
const root = join('/work', 'acme.api', 'attempts', '12-1');
const clone = join('/work', 'acme.api', 'clone.git');
const base = 'a'.repeat(40);
const head = 'c'.repeat(40);
const ref: AttemptRef = { batchId: '12-1', stepId: 'brett', attempt: 1 };

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join(root, stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});

/** The batch: its implement step started at `base` and succeeded, then Brett started at `head`. */
const eventsOf = (brettDeadline = deadlineAt): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l' }),
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    deadlineAt,
  }),
  eventBuilders['step.started']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    at: t0.toISOString(),
    worktree: worktree('implement', base),
  }),
  eventBuilders['step.finished']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    at: t0.toISOString(),
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt: brettDeadline }),
  eventBuilders['step.started']({
    ...ref,
    at: t0.toISOString(),
    worktree: worktree('brett', head),
  }),
];

/** The code the change added, at `head`. */
const code = [
  'export const add = (a, b) => a + b;',
  'export const clamp = (n) => (n > 10 ? 10 : n);',
  '',
].join('\n');

const diff = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/add.mjs',
  '@@ -0,0 +1,2 @@',
  '+export const add = (a, b) => a + b;',
  '+export const clamp = (n) => (n > 10 ? 10 : n);',
  '',
].join('\n');

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/** What git shows of a commit that added `path`, one line long. */
const addedFile = (path: string): string =>
  [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    '@@ -0,0 +1,1 @@',
    '+// a line',
    '',
  ].join('\n');

/** The files that exist at the attempt's commit besides the code: the test files, and a document. */
const existing = [
  'test/unit/add.test.ts',
  'test/unit/clamp.test.ts',
  'test/unit/shared.test.ts',
  'test/unit/batch.test.ts',
  'test/unit/later.test.ts',
  'docs/readme.md',
];

/**
 * Whether git is asked about one of `paths` at `commit`: by `commit:path`, or by the commit and the
 * path as two arguments. A named file exists when the clone's git finds it at the attempt's commit,
 * however the engine asks (`cat-file`, `ls-tree`, `ls-files`).
 */
const knownAt = (args: readonly string[], commit: string, paths: readonly string[]) =>
  paths.find(
    (path) => args.includes(`${commit}:${path}`) || (args.includes(commit) && args.includes(path)),
  );

/**
 * The clone: the change from `base` to `head`, which also changed the files in `batch` (each added
 * by the batch), and the files at `head`.
 */
const gitWith =
  (batch: readonly string[] = [], present: readonly string[] = existing): Git =>
  async (cwd, args) => {
    assert.equal(cwd, clone);
    if (args.includes('diff') && args.includes(base) && args.includes(head)) {
      return ok([diff, ...batch.map(addedFile)].join(''));
    }
    if (args.includes('cat-file') && args.includes(`${head}:src/add.mjs`)) return ok(code);
    const found = knownAt(args, head, [...batch, ...present]);
    const asks = ['cat-file', 'ls-tree', 'ls-files'].some((word) => args.includes(word));
    if (asks && found !== undefined) return ok(`${found}\n`);
    return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
  };

const git = gitWith();

const map: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  },
};

const mutant = (
  original: string,
  replacement: string,
  line: number,
  description: string,
  tests: string[] = ['test/unit/add.test.ts'],
): Mutant => mutantEdit({ line, original, replacement, description, tests });

const subtracts = mutant(
  'export const add = (a, b) => a + b;',
  'export const add = (a, b) => a - b;',
  1,
  'add subtracts',
);
const boundary = mutant(
  'export const clamp = (n) => (n > 10 ? 10 : n);',
  'export const clamp = (n) => (n >= 10 ? 10 : n);',
  2,
  'clamp at ten',
);
const adds = mutant(
  'export const add = (a, b) => a + b;',
  'export const add = (a, b) => a + b + c;',
  1,
  'add a third',
);
const loops = mutant(
  'export const clamp = (n) => (n > 10 ? 10 : n);',
  'export const clamp = (n) => (n > 10 ? 10 : n);;',
  2,
  'clamp loops',
);

/** A Brett attempt that ends with `end`, or done with `mutants`. */
const brett = (mutants: readonly Mutant[], end?: AttemptEnd): BrewerRunner => ({
  start: () => ({
    ended: Promise.resolve(
      end ?? {
        ending: {
          kind: 'succeeded',
          output: {
            status: 'done',
            summary: 'Mutants',
            mutants: mutants.map((each) => ({ ...each, tests: [...each.tests] })),
          },
        },
      },
    ),
    stop: () => {},
  }),
  progress: () => undefined,
});

type Outcomes = Readonly<Record<string, TestResult>>;

/** A mutant tree's file as its edit rewrote the commit's text. */
interface Edited {
  file: string;
  content: string;
}

/** One run of the tests: the edit in its tree, what it was asked to run, and its deadline. */
interface Call {
  edit: Edited | undefined;
  scope: TestScope | undefined;
  deadline: string;
}

/** A report of module api with these tests, in this order. */
const report = (outcomes: Outcomes): MappedReport => ({
  module: 'api',
  other: '',
  tests: Object.entries(outcomes).map(([name, result]) => ({
    name,
    result,
    leaf: true,
    detail: '',
  })),
});

const exited = (exitCode: number) =>
  ({
    result: 'exited',
    check: 'test',
    command: 'npm test',
    durationMs: 0,
    exitCode,
    tail: '',
  }) as const;

/** What a run reads: its tests, as they came out. */
const ran = (outcomes: Outcomes): TestRunEnd => ({
  kind: 'ran',
  reading: exited(Object.values(outcomes).includes('failed') ? 1 : 0),
  reports: [report(outcomes)],
});

const baseline: Outcomes = {
  'adds two numbers': 'passed',
  'adds negatives': 'passed',
  'clamps big numbers': 'passed',
};

/**
 * The wrapper over `runner`, with scratch trees that record what they were opened with and when
 * they went, and a test run that answers by the tree's edit: `runs` gives each edit's outcome.
 */
const setup = ({
  runner,
  mutates = true,
  events = eventsOf(),
  runs = () => ran(baseline),
  clock = () => t0,
  checkedOut = code,
  batch = [],
  clonedGit = gitWith(batch),
  mapAt = map,
  testMap = async () => mapAt,
  blocking = false,
  attempt = ref,
  testFiles = true,
}: {
  runner: BrewerRunner;
  /**
   * Whether the repository names a `testFiles` command. Without it the real runner runs the whole
   * check whatever the scope, and its end names no files.
   */
  testFiles?: boolean;
  /** The Brett attempt that runs, attempt 1 unless given. */
  attempt?: AttemptRef;
  mutates?: boolean;
  events?: Event[];
  runs?: (
    edit: Edited | undefined,
    deadlineAt: string,
    scope: TestScope | undefined,
  ) => TestRunEnd | Promise<TestRunEnd>;
  clock?: () => Date;
  /** The mutant's file as git checks it out in a scratch tree. */
  checkedOut?: string;
  /** The files, besides the code, that the batch's change added. */
  batch?: readonly string[];
  /** git in the clone, where the change and the mutant's file are read. */
  clonedGit?: Git;
  /** The test map at every commit. */
  mapAt?: MapRead;
  /** The test map by commit, `mapAt` at every one unless given. */
  testMap?: ReadTestMapAt;
  /** Whether the step blocks on a survivor. */
  blocking?: boolean;
}) => {
  const opened: { commit: string; edit?: Edited; path: string }[] = [];
  const removed: string[] = [];
  const edits = new Map<string, Edited | undefined>();
  const tree: CommitTree = async (commit, use, options = {}) => {
    const path = join('/scratch', String(opened.length + 1));
    const edit =
      options.edit === undefined
        ? undefined
        : { file: options.edit.file, content: options.edit.rewrite(checkedOut) };
    opened.push({ commit, path, ...(edit === undefined ? {} : { edit }) });
    edits.set(path, edit);
    try {
      return await use(path);
    } finally {
      removed.push(path);
    }
  };
  const runDeadlines: string[] = [];
  /** What each run was asked for besides the whole test check, in order. */
  const scopes: (TestScope | undefined)[] = [];
  /** Each run in order: the mutant's edit in its tree (none when unmutated), its scope, its deadline. */
  const calls: Call[] = [];
  const testRun: TestRun = async (at, modules, runDeadline, _signal, scope) => {
    assert.equal(at.repo, 'acme/api');
    assert.deepStrictEqual(
      modules.map(({ module }) => module.name),
      ['api'],
    );
    runDeadlines.push(runDeadline);
    scopes.push(scope);
    calls.push({ edit: edits.get(at.path), scope, deadline: runDeadline });
    const asked = testFiles ? scope : undefined;
    const ended = await runs(edits.get(at.path), runDeadline, asked);
    // As the real runner's end: a run its `testFiles` command scoped names the files it ran.
    return ended.kind === 'ran' && asked?.files !== undefined && ended.files === undefined
      ? { ...ended, files: asked.files }
      : ended;
  };
  const state = fold(events);
  const wrapped = mutated({
    runner,
    state: () => state,
    mutates: () => mutates,
    git: clonedGit,
    clone: () => clone,
    testMap,
    tree: () => tree,
    testRun,
    platform: 'linux',
    clock,
  });
  const limits = { outDoc: { file: 'mutants.md', schema: MutantsOutDoc }, blocking };
  const start = () => wrapped.start({ ref: attempt, limits });
  const end = () => start().ended;
  return { end, start, wrapped, opened, removed, runDeadlines, scopes, calls };
};

/** The test files a run was asked for: none for the whole test check. */
const filesOf = (call: Call): readonly string[] | undefined => call.scope?.files;

/** Every run with a mutant's edit in its tree fails a test; the unmutated ones pass. */
const killing = (edit: Edited | undefined): TestRunEnd =>
  ran(edit === undefined ? baseline : { ...baseline, 'adds two numbers': 'failed' });

/** The verdicts of a step's mutants, in Brett's order. */
const verdictsOf = (ended: AttemptEnd) => ended.mutants?.map(({ verdict }) => verdict);

/** Each run's outcome by the mutant its tree holds. */
const byEdit =
  (outcomes: ReadonlyMap<string, Outcomes>) =>
  (edit: Edited | undefined): TestRunEnd => {
    if (edit === undefined) return ran(baseline);
    const found = [...outcomes].find(([replacement]) => edit.content.includes(replacement));
    return ran(found === undefined ? baseline : found[1]);
  };

describe('mutated', () => {
  it('a brewer that writes no mutants out doc runs as today (regression test)', async () => {
    const end: AttemptEnd = {
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Brewed' } },
    };
    const { end: ended, opened } = setup({ runner: brett([], end), mutates: false });
    assert.deepStrictEqual(await ended(), end);
    assert.deepStrictEqual(opened, []);
  });

  it('a Brett attempt that failed or asked runs no mutant (regression test)', async () => {
    const endings: AttemptEnd['ending'][] = [
      { kind: 'failed', retryable: true, reason: 'the session ended early' },
      {
        kind: 'needs_input',
        questions: [
          { q: 'Which file?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'Two changes' },
        ],
      },
    ];
    for (const ending of endings) {
      const end: AttemptEnd = { ending };
      const { end: ended, opened } = setup({ runner: brett([subtracts], end) });
      assert.deepStrictEqual(await ended(), end);
      assert.deepStrictEqual(opened, []);
    }
  });

  it('a store without mutants folds as today (regression test)', () => {
    const state = fold([
      ...eventsOf(),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        outcome: { kind: 'succeeded', output: null },
      }),
    ]);
    const attempt = state.batches.get('12-1')?.steps.get('brett')?.attempts.get(1);
    assert.equal(attempt?.phase, 'finished');
    assert.equal(attempt !== undefined && 'mutants' in attempt, false);
  });
});

describe('mutated, judging mutants', () => {
  it('a mutant the tests catch is killed by the first test that fails against it', async () => {
    const runs = byEdit(
      new Map([
        [
          'a - b',
          {
            'adds two numbers': 'failed',
            'adds negatives': 'failed',
            'clamps big numbers': 'passed',
          },
        ],
      ]),
    );
    const { end } = setup({ runner: brett([subtracts]), runs });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(ended.mutants, [
      {
        file: 'src/add.mjs',
        line: 1,
        description: 'add subtracts',
        verdict: { kind: 'killed', by: 'adds two numbers' },
        // The clock stands still: its run took no time.
        durationMs: 0,
      },
    ]);
  });

  it('a mutant no test catches survives', async () => {
    const { end, opened } = setup({ runner: brett([boundary]) });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(ended.mutants, [
      {
        file: 'src/add.mjs',
        line: 2,
        description: 'clamp at ten',
        original: 'export const clamp = (n) => (n > 10 ? 10 : n);',
        replacement: 'export const clamp = (n) => (n >= 10 ? 10 : n);',
        verdict: { kind: 'survived' },
        durationMs: 0,
      },
    ]);
    // The mutant's tree holds the file as the mutant left it.
    const [, mutantTree] = opened;
    assert.equal(mutantTree?.edit?.file, 'src/add.mjs');
    assert.equal(
      mutantTree?.edit?.content,
      code.replace('(n > 10 ? 10 : n)', '(n >= 10 ? 10 : n)'),
    );
  });

  it('an invalid mutant is recorded with its reason and never run', async () => {
    const change = {
      inCode: () => true,
      changed: () => ({ content: code, added: new Set([1, 2]) }),
    };
    const reason = mutantCheck(adds, change);
    assert.equal(reason.ok, false);
    const { end, opened } = setup({ runner: brett([adds]) });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(ended.mutants, [
      {
        file: 'src/add.mjs',
        line: 1,
        description: 'add a third',
        verdict: { kind: 'invalid', reason: reason.ok ? '' : reason.reason },
        durationMs: 0,
      },
    ]);
    // No valid mutant: not even the baseline runs.
    assert.deepStrictEqual(opened, []);
  });

  it('a mutant is judged against a fresh baseline, so a test that already failed kills nothing', async () => {
    const broken = { ...baseline, 'clamps big numbers': 'failed' } as const;
    // The baseline fails one test; the mutant fails the same one, and no other.
    const runs = () => ran(broken);
    const { end, opened, removed } = setup({ runner: brett([boundary, subtracts]), runs });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'survived' }, { kind: 'survived' }],
    );
    // The unmutated run of the files in a tree of its own at the attempt's commit, then a fresh tree
    // per mutant, each gone before the next opens.
    const kinds = opened.map(({ commit, edit }) => [
      commit,
      edit?.content.includes('>=') ?? 'none',
    ]);
    assert.deepStrictEqual(kinds, [
      [head, 'none'],
      [head, true],
      [head, false],
    ]);
    assert.equal(new Set(opened.map(({ path }) => path)).size, 3);
    assert.deepStrictEqual(
      removed,
      opened.map(({ path }) => path),
    );
  });

  it('the scratch trees are removed when the runs end, also when one fails', async () => {
    const runs = (edit: Edited | undefined) => {
      if (edit?.content.includes('a - b')) throw new Error('the tree is gone');
      return ran(baseline);
    };
    const { end, opened, removed } = setup({ runner: brett([subtracts, boundary]), runs });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notJudged', why: 'its test run failed: the tree is gone' }, { kind: 'survived' }],
    );
    // The unmutated run and the two mutants.
    assert.equal(opened.length, 3);
    assert.deepStrictEqual(
      removed,
      opened.map(({ path }) => path),
    );
  });

  // Each mutant's run is the engine's own work in Brett's step, and its record says how
  // long it took; a mutant that was never run took no time, whatever the clock did meanwhile.
  it("a mutant's record says how long its run took, and an invalid mutant's none", async () => {
    let now = t0.getTime();
    const runs = (edit: Edited | undefined): TestRunEnd => {
      // The unmutated run takes a minute, the subtracting mutant twenty seconds, the clamping one 45.
      now += edit === undefined ? 60_000 : edit.content.includes('a - b') ? 20_000 : 45_000;
      return killing(edit);
    };
    const { end } = setup({
      runner: brett([subtracts, adds, boundary]),
      runs,
      clock: () => new Date(now),
    });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, verdict, durationMs }) => [line, verdict.kind, durationMs]),
      [
        [1, 'killed', 20_000],
        [1, 'invalid', 0],
        [2, 'killed', 45_000],
      ],
    );
  });

  // A throw records every mutant not judged, so a blocking step blocks nothing, and keeps the time
  // of each that ran.
  it('keeps the time of each mutant that ran when judging throws, every mutant not judged', async () => {
    let now = t0.getTime();
    let runsSeen = 0;
    let readsAfter = 0;
    const runs = (edit: Edited | undefined): TestRunEnd => {
      runsSeen += 1;
      now += edit === undefined ? 60_000 : 20_000;
      return killing(edit);
    };
    // The clock fails as the second mutant is about to run, after the first one's time is read.
    const clock = (): Date => {
      if (runsSeen >= 2) readsAfter += 1;
      if (readsAfter > 1) throw new Error('the clock stopped');
      return new Date(now);
    };
    const { end } = setup({ runner: brett([subtracts, boundary]), runs, clock });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, verdict, durationMs }) => [line, verdict.kind, durationMs]),
      [
        [1, 'notJudged', 20_000],
        [2, 'notJudged', 0],
      ],
    );
  });

  // Each time goes with its own mutant, also after one that never ran.
  it('keeps the time of the mutant that ran, after an invalid one, when judging throws', async () => {
    let now = t0.getTime();
    let runsSeen = 0;
    let readsAfter = 0;
    const runs = (edit: Edited | undefined): TestRunEnd => {
      runsSeen += 1;
      now += edit === undefined ? 60_000 : 20_000;
      return killing(edit);
    };
    // The clock fails as the third mutant is about to run, after the second one's time is read.
    const clock = (): Date => {
      if (runsSeen >= 2) readsAfter += 1;
      if (readsAfter > 1) throw new Error('the clock stopped');
      return new Date(now);
    };
    const { end } = setup({ runner: brett([adds, subtracts, boundary]), runs, clock });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, verdict, durationMs }) => [line, verdict.kind, durationMs]),
      [
        [1, 'notJudged', 0],
        [1, 'notJudged', 20_000],
        [2, 'notJudged', 0],
      ],
    );
  });

  // A throw while a mutant's finished run is judged keeps that run's time too.
  it('keeps the time of a mutant whose run ended when judging its run throws', async () => {
    let now = t0.getTime();
    const runs = (edit: Edited | undefined): TestRunEnd => {
      if (edit === undefined) {
        now += 60_000;
        return ran(baseline);
      }
      now += 20_000;
      // Reports the judge cannot read: it throws once the run has ended.
      return { kind: 'ran', reading: exited(0), reports: null as unknown as MappedReport[] };
    };
    const { end } = setup({ runner: brett([subtracts]), runs, clock: () => new Date(now) });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, verdict, durationMs }) => [line, verdict.kind, durationMs]),
      [[1, 'notJudged', 20_000]],
    );
  });

  it('a mutant that timed out says how long it ran, up to its own deadline', async () => {
    let now = t0.getTime();
    const runs = (edit: Edited | undefined, runDeadline: string): TestRunEnd => {
      if (edit === undefined) {
        now += 60_000;
        return ran(baseline);
      }
      now = Date.parse(runDeadline);
      return {
        kind: 'ran',
        reading: {
          result: 'killed',
          check: 'test',
          command: 'npm test',
          // Not the clock's: the record's time is the clock's, from its run's start.
          durationMs: 1,
          killed: 'timed-out',
          tail: '',
        },
        reports: [],
      };
    };
    const { end } = setup({ runner: brett([loops]), runs, clock: () => new Date(now) });
    const [looped] = (await end()).mutants ?? [];
    assert.equal(looped?.verdict.kind, 'timedOut');
    // Three baselines, from the end of the baseline's run.
    assert.equal(looped?.durationMs, 180_000);
  });

  it('a mutant whose run passes three times the baseline time times out, which kills it', async () => {
    let now = t0.getTime();
    const runs = (edit: Edited | undefined, runDeadline: string): TestRunEnd => {
      // The baseline takes a minute; the looping mutant runs until its deadline.
      if (edit === undefined) {
        now += 60_000;
        return ran(baseline);
      }
      now = Date.parse(runDeadline);
      return {
        kind: 'ran',
        reading: {
          result: 'killed',
          durationMs: 0,
          check: 'test',
          command: 'npm test',
          killed: 'timed-out',
          tail: '',
        },
        reports: [],
      };
    };
    const { end, runDeadlines } = setup({
      runner: brett([loops]),
      runs,
      clock: () => new Date(now),
    });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'timedOut' }],
    );
    // The baseline until a minute before the step's deadline; the mutant three baselines long.
    assert.deepStrictEqual(runDeadlines, [
      '2026-11-03T12:19:00.000Z',
      new Date(t0.getTime() + 60_000 + 180_000).toISOString(),
    ]);
  });

  it("mutants left when the step's deadline nears are not judged, and the attempt still succeeds", async () => {
    let now = t0.getTime();
    // The baseline takes until three minutes before the step's deadline.
    const runs = (edit: Edited | undefined, runDeadline: string): TestRunEnd => {
      now = edit === undefined ? Date.parse(deadlineAt) - 3 * 60_000 : Date.parse(runDeadline);
      return edit === undefined
        ? ran(baseline)
        : {
            kind: 'ran',
            reading: {
              result: 'killed',
              durationMs: 0,
              check: 'test',
              command: 'npm test',
              killed: 'timed-out',
              tail: '',
            },
            reports: [],
          };
    };
    const { end, opened } = setup({
      runner: brett([subtracts, boundary]),
      runs,
      clock: () => new Date(now),
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    // The first mutant runs until a minute before the deadline and is cut off there; the second
    // has no time left to run.
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [
        { kind: 'notJudged', why: "the step's deadline came before its run ended" },
        { kind: 'notJudged', why: "the step's deadline came before it could run" },
      ],
    );
    assert.equal(opened.length, 2);
  });

  it('a mutant whose module passed no test at the baseline is not judged', async () => {
    const runs = () => ran({ 'adds two numbers': 'failed' });
    const { end } = setup({ runner: brett([subtracts]), runs });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notJudged', why: 'no test of module "api" passed at the baseline' }],
    );
  });

  it('a mutant tree keeps the line endings git checked out', async () => {
    // As Git for Windows checks a text file out with core.autocrlf.
    const crlf = code.replace(/\n/g, '\r\n');
    const { end, opened } = setup({ runner: brett([boundary]), checkedOut: crlf });
    await end();
    assert.equal(opened[1]?.edit?.content, crlf.replace('(n > 10 ? 10 : n)', '(n >= 10 ? 10 : n)'));
  });

  it('a mutant that breaks the build is not judged, and its reason says so', async () => {
    // The module wrote no report and its test check failed: a compile error.
    const runs = (edit: Edited | undefined): TestRunEnd =>
      edit === undefined ? ran(baseline) : { kind: 'ran', reading: exited(1), reports: [] };
    const { end } = setup({ runner: brett([subtracts]), runs });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [
        {
          kind: 'notJudged',
          why: 'the mutant broke the build: module "api" wrote no test report and its test check failed',
        },
      ],
    );
  });
});

describe('mutated, on a blocking step (ADR 0319)', () => {
  it('a blocking Brett step whose mutants the tests all kill succeeds (regression test)', async () => {
    const runs = byEdit(new Map([['a - b', { ...baseline, 'adds two numbers': 'failed' }]]));
    const { end } = setup({ runner: brett([subtracts]), runs, blocking: true });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'killed', by: 'adds two numbers' }],
    );
  });

  it('a blocking Brett step with two survivors is blocked by both, each named in its summary (regression test)', async () => {
    const { end } = setup({ runner: brett([boundary, subtracts]), blocking: true });
    const ended = await end();
    assert.deepStrictEqual(ended.ending, {
      kind: 'blocked',
      blockerKind: 'findings',
      summary:
        'the tests let 2 mutants survive: src/add.mjs:2: - export const clamp = (n) => (n > 10 ? 10 : n); / + export const clamp = (n) => (n >= 10 ? 10 : n);: clamp at ten; src/add.mjs:1: - export const add = (a, b) => a + b; / + export const add = (a, b) => a - b;: add subtracts',
      findings: [
        {
          file: 'src/add.mjs',
          line: 2,
          severity: 'major',
          why: 'the tests let a mutant survive: - export const clamp = (n) => (n > 10 ? 10 : n); / + export const clamp = (n) => (n >= 10 ? 10 : n);: clamp at ten',
          introduced: true,
          confidence: 1,
        },
        {
          file: 'src/add.mjs',
          line: 1,
          severity: 'major',
          why: 'the tests let a mutant survive: - export const add = (a, b) => a + b; / + export const add = (a, b) => a - b;: add subtracts',
          introduced: true,
          confidence: 1,
        },
      ],
    });
    // The verdicts stay on the attempt's end beside the blocked ending.
    assert.equal(ended.mutants?.length, 2);
  });
});

/**
 * What a scoped run reports as node's TAP reporter writes it: each test by its name, a passing test
 * with no location, as only a failing test has one. Each file holds some tests; a run
 * of some files reports the tests of those files, and the run of no file the tests of all.
 */
const testsOf: Readonly<Record<string, readonly string[]>> = {
  'test/unit/add.test.ts': ['adds two numbers', 'adds negatives'],
  'test/unit/clamp.test.ts': ['clamps big numbers'],
  'test/unit/shared.test.ts': ['shared case'],
  'test/unit/batch.test.ts': ['the batch case'],
};

/**
 * Runs that answer as a real one does: a run reads the tests of its files (all without a scope),
 * each passing but the tests in `failing`, none of them with a location.
 */
const tapRuns =
  (failing: (edit: Edited | undefined, scope: TestScope | undefined) => readonly string[]) =>
  (edit: Edited | undefined, _until: string, scope: TestScope | undefined): TestRunEnd => {
    const files = scope?.files;
    const fails = failing(edit, scope);
    return {
      kind: 'ran',
      reading: exited(fails.length > 0 ? 1 : 0),
      reports: [
        {
          module: 'api',
          other: '',
          tests: Object.entries(testsOf)
            .filter(([file]) => files === undefined || files.includes(file))
            .flatMap(([, names]) =>
              names.map((name) => ({
                name,
                result: fails.includes(name) ? ('failed' as const) : ('passed' as const),
                leaf: true,
                detail: '',
              })),
            ),
        },
      ],
      ...(files === undefined ? {} : { files }),
    };
  };

/** A mutant that subtracts fails the add tests, in a run that reads them. */
const subtractFails = tapRuns((edit) =>
  edit?.content.includes('a - b') ? ['adds two numbers'] : [],
);

describe("mutated, a mutant runs the test files Brett names and the batch's (ADR 0489)", () => {
  it('a mutant runs only the test files Brett names for it, sorted and without repeats', async () => {
    const named = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', [
      'test/unit/shared.test.ts',
      'test/unit/add.test.ts',
      'test/unit/shared.test.ts',
    ]);
    const { end, calls } = setup({ runner: brett([named]), runs: subtractFails });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'adds two numbers' }]);
    const files = ['test/unit/add.test.ts', 'test/unit/shared.test.ts'];
    assert.deepStrictEqual(calls.filter(({ edit }) => edit !== undefined).map(filesOf), [files]);
  });

  it("the batch's test files run with every mutant, with Brett's, sorted and without repeats", async () => {
    const named = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', [
      'test/unit/clamp.test.ts',
      'test/unit/batch.test.ts',
      'test/unit/add.test.ts',
    ]);
    const other = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
      'test/unit/add.test.ts',
    ]);
    // The batch also changed a document, which no test area holds, and the code.
    const { end, calls } = setup({
      runner: brett([named, other]),
      runs: killing,
      batch: ['test/unit/batch.test.ts', 'docs/notes.md'],
    });
    await end();
    assert.deepStrictEqual(calls.filter(({ edit }) => edit !== undefined).map(filesOf), [
      ['test/unit/add.test.ts', 'test/unit/batch.test.ts', 'test/unit/clamp.test.ts'],
      ['test/unit/add.test.ts', 'test/unit/batch.test.ts'],
    ]);
  });

  it("a mutant that names no test runs the batch's test files", async () => {
    const bare = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', []);
    const { end, calls } = setup({
      runner: brett([bare]),
      runs: tapRuns((edit) => (edit === undefined ? [] : ['the batch case'])),
      batch: ['test/unit/batch.test.ts'],
    });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'the batch case' }]);
    assert.deepStrictEqual(calls.map(filesOf), [
      ['test/unit/batch.test.ts'],
      ['test/unit/batch.test.ts'],
    ]);
  });

  it('a batch file that is no test file, or that the batch deleted, never runs', async () => {
    const deleted = [
      'diff --git a/test/unit/clamp.test.ts b/test/unit/clamp.test.ts',
      'deleted file mode 100644',
      '--- a/test/unit/clamp.test.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-// a line',
      '',
    ].join('\n');
    const inner = gitWith(['docs/notes.md']);
    const clonedGit: Git = async (cwd, args, options) => {
      const read = await inner(cwd, args, options);
      return args.includes('diff') ? ok(`${read.stdout}${deleted}`) : read;
    };
    const { end, calls } = setup({ runner: brett([subtracts]), runs: killing, clonedGit });
    await end();
    assert.deepStrictEqual(calls.map(filesOf), [
      ['test/unit/add.test.ts'],
      ['test/unit/add.test.ts'],
    ]);
  });

  it('the unmutated tree runs each set of files once, before the first mutant that uses it', async () => {
    const onAdd = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts');
    const onClamp = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
      'test/unit/clamp.test.ts',
    ]);
    const again = mutant(loops.original, loops.replacement, 2, 'clamp loops');
    const { end, calls } = setup({ runner: brett([onAdd, onClamp, again]), runs: killing });
    await end();
    const first = (files: string[], mutated: boolean) =>
      calls.findIndex(
        (call) => (call.edit !== undefined) === mutated && filesOf(call)?.[0] === files[0],
      );
    const unmutated = calls.filter(({ edit }) => edit === undefined).map(filesOf);
    // Two sets of files, so two unmutated runs, never the whole check.
    assert.deepStrictEqual(unmutated, [['test/unit/add.test.ts'], ['test/unit/clamp.test.ts']]);
    assert.ok(first(['test/unit/add.test.ts'], false) < first(['test/unit/add.test.ts'], true));
    assert.ok(first(['test/unit/clamp.test.ts'], false) < first(['test/unit/clamp.test.ts'], true));
    assert.equal(calls.filter(({ edit }) => edit !== undefined).length, 3);
    assert.equal(calls[0]?.edit, undefined);
  });

  it('each set of files has the time limit of its own unmutated run: three times it', async () => {
    let now = t0.getTime();
    // The add tests take a minute and a half, the clamp tests two minutes, unmutated.
    const taken: Record<string, number> = {
      'test/unit/add.test.ts': 90_000,
      'test/unit/clamp.test.ts': 120_000,
    };
    const started: number[] = [];
    const runs = (edit: Edited | undefined, runDeadline: string, scope?: TestScope): TestRunEnd => {
      started.push(now);
      if (edit === undefined) {
        now += taken[scope?.files?.[0] ?? ''] ?? 0;
        return ran(baseline);
      }
      now = Date.parse(runDeadline);
      return {
        kind: 'ran',
        reading: {
          result: 'killed',
          durationMs: 0,
          check: 'test',
          command: 'npm test',
          killed: 'timed-out',
          tail: '',
        },
        reports: [],
      };
    };
    const onAdd = mutant(loops.original, loops.replacement, 2, 'clamp loops');
    const onClamp = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
      'test/unit/clamp.test.ts',
    ]);
    const { end, calls } = setup({
      runner: brett([onAdd, onClamp]),
      runs,
      clock: () => new Date(now),
    });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'timedOut' }, { kind: 'timedOut' }]);
    const budgets = calls.flatMap(({ edit, scope, deadline }, index) =>
      edit === undefined ? [] : [[scope?.files?.[0], Date.parse(deadline) - (started[index] ?? 0)]],
    );
    assert.deepStrictEqual(budgets, [
      ['test/unit/add.test.ts', 270_000],
      ['test/unit/clamp.test.ts', 360_000],
    ]);
  });

  it('a baseline that did not pass leaves every mutant not judged (regression test)', async () => {
    const runs = (): TestRunEnd => ({ kind: 'unrun', why: 'no shell' });
    const { end, opened } = setup({ runner: brett([subtracts, boundary]), runs });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [
        { kind: 'notJudged', why: 'the baseline did not run: no shell' },
        { kind: 'notJudged', why: 'the baseline did not run: no shell' },
      ],
    );
    assert.equal(opened.length, 1);
  });

  it('a mutant is judged by the names of the tests, which a passing test in a TAP report has without a location', async () => {
    // Nothing in the reports places a test in a file, as node's TAP reporter writes a passing test.
    const { end } = setup({ runner: brett([subtracts, boundary]), runs: subtractFails });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [
      { kind: 'killed', by: 'adds two numbers' },
      { kind: 'survived' },
    ]);
  });
});

describe('mutated, a survivor of its own test files (ADR 1808)', () => {
  it('a mutant that survives its files is survived, with no run of the whole test check', async () => {
    const { end, calls } = setup({ runner: brett([boundary]), runs: subtractFails });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'survived' }]);
    const shape = calls.map((call) => [call.edit?.content.includes('>=') ?? 'none', filesOf(call)]);
    assert.deepStrictEqual(shape, [
      ['none', ['test/unit/add.test.ts']],
      [true, ['test/unit/add.test.ts']],
    ]);
  });

  it('a mutant its files kill is killed by them, with no run of the whole test check', async () => {
    const { end, calls } = setup({ runner: brett([subtracts]), runs: subtractFails });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'adds two numbers' }]);
    assert.ok(
      calls.every((call) => filesOf(call) !== undefined),
      JSON.stringify(calls.map(filesOf)),
    );
  });
});

describe('mutated, a mutant no test covers is not covered (ADR 0489)', () => {
  const notCovered = { kind: 'notCovered' };
  const uncovered = (tests: string[] = []) =>
    mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', tests);

  it('a mutant with no named test and no batch test file does not run, and is recorded not covered', async () => {
    const { end, opened, calls } = setup({ runner: brett([uncovered()]), runs: killing });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.equal(ended.mutants?.length, 1);
    const [only] = ended.mutants ?? [];
    assert.deepStrictEqual(only?.verdict, notCovered);
    assert.deepStrictEqual(
      [only?.file, only?.line, only?.description, only?.durationMs],
      ['src/add.mjs', 2, 'clamp at ten', 0],
    );
    // Not even the unmutated run: no run is spent on it.
    assert.deepStrictEqual(opened, []);
    assert.deepStrictEqual(calls, []);
  });

  it('it records no time while the clock moves on', async () => {
    let now = t0.getTime();
    const { end } = setup({
      runner: brett([
        uncovered(),
        mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts'),
      ]),
      runs: (edit) => {
        now += 60_000;
        return killing(edit);
      },
      clock: () => new Date(now),
    });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict, durationMs }) => [verdict.kind, durationMs]),
      [
        ['notCovered', 0],
        ['killed', 60_000],
      ],
    );
  });

  it('a mutant that names only files left out is not covered, and the other mutants run', async () => {
    const lost = uncovered(['test/unit/missing.test.ts', 'docs/readme.md']);
    const { end, calls } = setup({
      runner: brett([lost, subtracts]),
      runs: killing,
    });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [
      notCovered,
      { kind: 'killed', by: 'adds two numbers' },
    ]);
    assert.deepStrictEqual(calls.map(filesOf), [
      ['test/unit/add.test.ts'],
      ['test/unit/add.test.ts'],
    ]);
  });

  it('a mutant the batch has a test file for is covered, though it names no test', async () => {
    const { end } = setup({
      runner: brett([uncovered()]),
      runs: killing,
      batch: ['test/unit/batch.test.ts'],
    });
    assert.deepStrictEqual(verdictsOf(await end()), [{ kind: 'killed', by: 'adds two numbers' }]);
  });

  // The red proof names no helper, fixture or data file to the runner: neither does Brett.
  it('a batch that changed only a test helper covers no mutant: not covered, and no run is spent', async () => {
    const { end, opened, calls } = setup({
      runner: brett([uncovered()]),
      runs: killing,
      batch: ['test/helpers/x.ts', 'test/unit/cases.json'],
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(verdictsOf(ended), [notCovered]);
    assert.deepStrictEqual(opened, []);
    assert.deepStrictEqual(calls, []);
  });

  it("only the batch's test files run with a mutant, not its helpers, fixtures or data files", async () => {
    const { end, calls } = setup({
      runner: brett([subtracts]),
      runs: killing,
      batch: [
        'test/helpers/x.ts',
        'test/fixtures/data.ts',
        'test/unit/cases.json',
        'test/unit/batch.test.ts',
        // A file named as a test is one, in a helper folder too, as the red proof reads it.
        'test/helpers/cases.test.ts',
      ],
    });
    assert.deepStrictEqual(verdictsOf(await end()), [{ kind: 'killed', by: 'adds two numbers' }]);
    const files = [
      'test/helpers/cases.test.ts',
      'test/unit/add.test.ts',
      'test/unit/batch.test.ts',
    ];
    assert.deepStrictEqual(calls.map(filesOf), [files, files]);
  });

  it('a helper Brett names is not run, and the summary says it was left out', async () => {
    const named = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', [
      'test/unit/add.test.ts',
      'test/helpers/x.ts',
    ]);
    const { end, calls } = setup({
      runner: brett([named]),
      runs: killing,
      clonedGit: gitWith([], [...existing, 'test/helpers/x.ts']),
    });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'adds two numbers' }]);
    assert.deepStrictEqual(calls.map(filesOf), [
      ['test/unit/add.test.ts'],
      ['test/unit/add.test.ts'],
    ]);
    const output = ended.ending.kind === 'succeeded' ? ended.ending.output : undefined;
    const summary = String((output as { summary?: unknown } | undefined)?.summary);
    assert.ok(summary.includes('test/helpers/x.ts'), summary);
  });

  it('a mutant not covered does not block a blocking step', async () => {
    const { end, opened } = setup({ runner: brett([uncovered()]), blocking: true });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(verdictsOf(ended), [notCovered]);
    assert.deepStrictEqual(opened, []);
  });

  it('a blocking step with a survivor and a mutant not covered is blocked by the survivor only', async () => {
    const { end } = setup({
      runner: brett([uncovered(), subtracts]),
      blocking: true,
    });
    const ended = await end();
    const planted =
      '- export const add = (a, b) => a + b; / + export const add = (a, b) => a - b;: add subtracts';
    assert.deepStrictEqual(ended.ending, {
      kind: 'blocked',
      blockerKind: 'findings',
      summary: `the tests let a mutant survive: src/add.mjs:1: ${planted}`,
      findings: [
        {
          file: 'src/add.mjs',
          line: 1,
          severity: 'major',
          why: `the tests let a mutant survive: ${planted}`,
          introduced: true,
          confidence: 1,
        },
      ],
    });
    assert.deepStrictEqual(verdictsOf(ended), [notCovered, { kind: 'survived' }]);
  });
});

describe('mutated, the files Brett names that no run can use (ADR 0489)', () => {
  /** The step's summary, as its out doc holds it once the engine has judged the mutants. */
  const summaryOf = (ended: AttemptEnd): string => {
    const output = ended.ending.kind === 'succeeded' ? ended.ending.output : undefined;
    return typeof output === 'object' && output !== null && 'summary' in output
      ? String(output.summary)
      : '';
  };

  /** A clone whose git finds every file it is asked about, whatever its name. */
  const everything: Git = async (cwd, args, options) => {
    const read = await git(cwd, args, options);
    if (read.code === 0 || args.includes('diff')) return read;
    return ['cat-file', 'ls-tree', 'ls-files'].some((word) => args.includes(word))
      ? ok('x\n')
      : read;
  };

  it('a named file that does not exist, or is outside the test areas, is left out and named in the summary', async () => {
    const named = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', [
      'test/unit/add.test.ts',
      'test/unit/missing.test.ts',
      'src/add.mjs',
      'docs/readme.md',
    ]);
    const { end, calls } = setup({ runner: brett([named]), runs: killing });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'adds two numbers' }]);
    assert.deepStrictEqual(calls.map(filesOf), [
      ['test/unit/add.test.ts'],
      ['test/unit/add.test.ts'],
    ]);
    const summary = summaryOf(ended);
    for (const left of ['test/unit/missing.test.ts', 'src/add.mjs', 'docs/readme.md']) {
      assert.ok(summary.includes(left), `${left} is not named in ${summary}`);
    }
  });

  it('a file name a command line cannot carry, or that leaves the repository, never reaches a run', async () => {
    const hostile = [
      '../outside.test.ts',
      '/etc/passwd',
      'test/unit/a b.test.ts',
      'test/$(id).test.ts',
      'test/unit/add.test.ts; rm -rf x',
      'test\\unit\\add.test.ts',
      'test/unit/`id`.test.ts',
      '--require=evil.js',
    ];
    const named = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', [
      ...hostile,
      'test/unit/add.test.ts',
    ]);
    const { end, calls } = setup({ runner: brett([named]), runs: killing, clonedGit: everything });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'adds two numbers' }]);
    // The mutant still runs the one name that is fine; none of the others is run.
    assert.deepStrictEqual(calls.map(filesOf), [
      ['test/unit/add.test.ts'],
      ['test/unit/add.test.ts'],
    ]);
  });

  it('a mutant that names only names a command line cannot carry is not covered', async () => {
    const named = mutant(subtracts.original, subtracts.replacement, 1, 'add subtracts', [
      'test/$(id).test.ts',
      '../outside.test.ts',
    ]);
    const { end, calls } = setup({ runner: brett([named]), runs: killing, clonedGit: everything });
    assert.deepStrictEqual(verdictsOf(await end()), [{ kind: 'notCovered' }]);
    assert.deepStrictEqual(calls, []);
  });
});

describe('mutated, no baseline run of the whole test check or of its coverage (ADR 0489)', () => {
  it('no run comes before the mutants: the first run is the unmutated one of their files', async () => {
    const { end, calls } = setup({ runner: brett([subtracts, boundary]), runs: subtractFails });
    await end();
    const [first] = calls;
    assert.equal(first?.edit, undefined);
    assert.deepStrictEqual(first === undefined ? undefined : filesOf(first), [
      'test/unit/add.test.ts',
    ]);
    // No run of the whole check at all: a survivor stands on its own files.
    assert.deepStrictEqual(
      calls.filter((call) => filesOf(call) === undefined),
      [],
    );
  });

  it('no run asks for coverage, which would set NODE_V8_COVERAGE in its environment', async () => {
    const { end, scopes } = setup({
      runner: brett([subtracts, boundary]),
      runs: subtractFails,
    });
    await end();
    assert.ok(scopes.length >= 3);
    for (const scope of scopes) {
      assert.equal(scope !== undefined && 'coverage' in scope, false, JSON.stringify(scope));
    }
  });
});

describe('mutated, a repository without testFiles runs the whole check', () => {
  it('makes one unmutated run for every set of files, and no confirming run for a survivor', async () => {
    const onClamp = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
      'test/unit/clamp.test.ts',
    ]);
    const runs = tapRuns((edit) => (edit?.content.includes('a - b') ? ['adds two numbers'] : []));
    const { end, calls, opened } = setup({
      runner: brett([subtracts, onClamp]),
      runs,
      testFiles: false,
    });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [
      { kind: 'killed', by: 'adds two numbers' },
      { kind: 'survived' },
    ]);
    // One unmutated run, then one run per mutant: the survivor's run was the whole check already.
    assert.deepStrictEqual(
      calls.map(({ edit }) =>
        edit === undefined
          ? 'unmutated'
          : edit.content.includes('a - b')
            ? 'subtracts'
            : 'boundary',
      ),
      ['unmutated', 'subtracts', 'boundary'],
    );
    assert.equal(opened.length, 3);
  });

  it('judges a survivor against that one unmutated run, so a test that already failed kills nothing', async () => {
    const onClamp = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
      'test/unit/clamp.test.ts',
    ]);
    const { end, calls } = setup({
      runner: brett([boundary, onClamp]),
      runs: tapRuns(() => ['clamps big numbers']),
      testFiles: false,
    });
    assert.deepStrictEqual(verdictsOf(await end()), [{ kind: 'survived' }, { kind: 'survived' }]);
    assert.equal(calls.filter(({ edit }) => edit === undefined).length, 1);
    assert.equal(calls.length, 3);
  });
});

describe('mutated, its edges', () => {
  it('a judge that throws records every mutant not judged, and the attempt keeps its end', async () => {
    const throwing: ReadTestMapAt = async () => {
      throw new Error('the clone is gone');
    };
    for (const blocking of [false, true]) {
      const { end } = setup({ runner: brett([boundary, subtracts]), testMap: throwing, blocking });
      // A rejection would make the driver record the attempt blocked by its environment.
      const ended = await end().catch((error: unknown) => ({ rejected: messageOf(error) }));
      assert.ok('ending' in ended, JSON.stringify(ended));
      assert.equal(ended.ending.kind, 'succeeded', `blocking: ${blocking}`);
      const why = 'the mutants could not be run: the clone is gone';
      assert.deepStrictEqual(
        ended.mutants?.map(({ line, verdict }) => [line, verdict]),
        [
          [2, { kind: 'notJudged', why }],
          [1, { kind: 'notJudged', why }],
        ],
      );
    }
  });

  it('a judge that throws with no mutant to record keeps the end as it was', async () => {
    let asked = 0;
    // A later round that proposes no mutant: it judges the round's change, and records none.
    const { end } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd] }], head2),
      runner: brett([]),
      clonedGit: subRound(),
      testMap: async () => {
        asked += 1;
        throw new Error('the clone is gone');
      },
    });
    assert.deepStrictEqual(await end(), {
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Mutants', mutants: [] } },
    });
    assert.ok(asked > 0, 'nothing threw');
  });

  const verdicts = async (options: Parameters<typeof setup>[0]) =>
    (await setup(options).end()).mutants?.map(({ verdict }) => verdict);
  const signaled = {
    kind: 'ran',
    reading: {
      result: 'signaled',
      durationMs: 0,
      check: 'test',
      command: 'npm test',
      signal: 'SIGSEGV',
      tail: '',
    },
    reports: [],
  } as const;

  it('reports progress while its mutants run, and none once the attempt ended (regression test)', async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let entered = () => {};
    const running = new Promise<void>((done) => {
      entered = done;
    });
    const runs = async () => {
      entered();
      await gate;
      return ran(baseline);
    };
    const { start, wrapped } = setup({ runner: brett([boundary]), runs });
    const attempt = start();
    // An attempt that ends without a run fails the assertions below, rather than waiting for one.
    await Promise.race([running, attempt.ended]);
    assert.deepStrictEqual(wrapped.progress(ref), { lastProgressAt: t0, turnsWithoutProgress: 0 });
    release();
    await attempt.ended;
    assert.equal(wrapped.progress(ref), undefined);
  });

  it('a stop while the mutants run ends the attempt cancelled (regression test)', async () => {
    let entered = () => {};
    const running = new Promise<void>((done) => {
      entered = done;
    });
    // The run ends once the stop reaches it, as the process runner kills a run's tree.
    const runs = async (): Promise<TestRunEnd> => {
      entered();
      await new Promise((done) => setTimeout(done, 0));
      return ran(baseline);
    };
    const { start } = setup({ runner: brett([boundary]), runs });
    const attempt = start();
    await Promise.race([running, attempt.ended]);
    attempt.stop();
    assert.deepStrictEqual((await attempt.ended).ending, { kind: 'cancelled' });
  });

  it('a change or a file that cannot be read, or no test map, leaves every mutant not judged (regression test)', async () => {
    const failing =
      (word: string): Git =>
      async (cwd, args, options) =>
        args.includes(word)
          ? { code: 128, stdout: '', stderr: `fatal: no ${word}\n` }
          : git(cwd, args, options);
    assert.deepStrictEqual(
      await verdicts({ runner: brett([boundary]), clonedGit: failing('diff') }),
      [{ kind: 'notJudged', why: 'the change of the batch cannot be read: fatal: no diff' }],
    );
    assert.deepStrictEqual(
      await verdicts({ runner: brett([boundary]), clonedGit: failing('cat-file') }),
      [{ kind: 'notJudged', why: 'src/add.mjs cannot be read: fatal: no cat-file' }],
    );
    assert.deepStrictEqual(await verdicts({ runner: brett([boundary]), mapAt: { kind: 'none' } }), [
      { kind: 'notJudged', why: 'acme/api has no test map' },
    ]);
  });

  it('a baseline that did not run or did not exit, and a mutant run a signal ended, are not judged (regression test)', async () => {
    const unrun = () => ({ kind: 'unrun', why: 'npm ci failed' }) as const;
    assert.deepStrictEqual(await verdicts({ runner: brett([boundary]), runs: unrun }), [
      { kind: 'notJudged', why: 'the baseline did not run: npm ci failed' },
    ]);
    assert.deepStrictEqual(await verdicts({ runner: brett([boundary]), runs: () => signaled }), [
      { kind: 'notJudged', why: "the baseline's test check ended signaled" },
    ]);
    const mutantSignaled = (edit: Edited | undefined) =>
      edit === undefined ? ran(baseline) : signaled;
    assert.deepStrictEqual(await verdicts({ runner: brett([boundary]), runs: mutantSignaled }), [
      { kind: 'notJudged', why: 'its test check ended signaled' },
    ]);
  });

  it('a mutant not judged keeps the edit it made, so the reports can show it', async () => {
    const unrun = () => ({ kind: 'unrun', why: 'npm ci failed' }) as const;
    const { end } = setup({ runner: brett([boundary]), runs: unrun });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict, original, replacement }) => [
        verdict.kind,
        original,
        replacement,
      ]),
      [['notJudged', boundary.original, boundary.replacement]],
    );
  });

  it("a Brewery order's attempt with checkouts and no worktree runs no mutant (regression test)", async () => {
    const events = eventsOf().map((event) =>
      event.type === 'step.started' && event.stepId === 'brett'
        ? eventBuilders['step.started']({ ...ref, at: event.at })
        : event,
    );
    const end: AttemptEnd = {
      ending: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Mutants', mutants: [{ ...boundary }] },
      },
    };
    const { end: ended, opened } = setup({ runner: brett([boundary], end), events });
    assert.deepStrictEqual(await ended(), end);
    assert.deepStrictEqual(opened, []);
  });

  it('a mutant of a fast suite still gets a minute to run (regression test)', async () => {
    let now = t0.getTime();
    // The baseline takes ten seconds: three of them would be thirty.
    const runs = (edit: Edited | undefined): TestRunEnd => {
      if (edit === undefined) now += 10_000;
      return ran(baseline);
    };
    const { end, runDeadlines } = setup({
      runner: brett([boundary]),
      runs,
      clock: () => new Date(now),
    });
    await end();
    assert.equal(runDeadlines[1], new Date(t0.getTime() + 10_000 + 60_000).toISOString());
  });

  it('a test map that cannot be read is named by where it was read, never by a commit hash, which reads as a secret', async () => {
    assert.deepStrictEqual(
      await verdicts({
        runner: brett([boundary]),
        mapAt: { kind: 'unreadable', reason: 'bad JSON' },
      }),
      [
        {
          kind: 'notJudged',
          why: 'the test map of acme/api where the batch started cannot be read: bad JSON',
        },
      ],
    );
  });

  it('reports live progress through a long run, so the stall watchdog does not fire', async () => {
    let now = t0.getTime();
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    let entered = () => {};
    const running = new Promise<void>((done) => {
      entered = done;
    });
    const runs = async () => {
      entered();
      await gate;
      return ran(baseline);
    };
    const { start, wrapped } = setup({
      runner: brett([boundary]),
      runs,
      clock: () => new Date(now),
    });
    const attempt = start();
    await Promise.race([running, attempt.ended]);
    // Eleven minutes into the baseline's run, past Brett's ten-minute stall.
    now += 11 * 60_000;
    assert.deepStrictEqual(wrapped.progress(ref)?.lastProgressAt, new Date(now));
    release();
    await attempt.ended;
  });
});

// The unmutated run of each set of test files is the engine's work in Brett's step too, and a
// tree's setup can be most of it (#1816): the end records how long each baseline run took, as each
// mutant's record says how long its run did.
describe('mutated, the baseline runs (#1816)', () => {
  const clamps = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
    'test/unit/clamp.test.ts',
  ]);
  const clampTests = 'test/unit/clamp.test.ts';

  /** Runs that take what `took` says of each, with the clock moving on as each one ends. */
  const timed = (
    took: (edit: Edited | undefined, files: readonly string[] | undefined) => number,
  ) => {
    let now = t0.getTime();
    return {
      clock: () => new Date(now),
      runs: (edit: Edited | undefined, _deadline: string, scope: TestScope | undefined) => {
        now += took(edit, scope?.files);
        return killing(edit);
      },
    };
  };

  it("records how long the unmutated run took on the attempt's end, beside the mutants' times", async () => {
    const { clock, runs } = timed((edit) => (edit === undefined ? 60_000 : 20_000));
    const { end } = setup({ runner: brett([subtracts]), runs, clock });
    const ended = await end();
    assert.deepStrictEqual(baselinesOf(ended), [baselineRecord(60_000)]);
    assert.deepStrictEqual(
      ended.mutants?.map(({ durationMs }) => durationMs),
      [20_000],
    );
  });

  it('records the unmutated run of each set of test files, in the order they ran', async () => {
    const { clock, runs } = timed((edit, files) => {
      if (edit !== undefined) return 20_000;
      return files?.includes(clampTests) ? 30_000 : 60_000;
    });
    const { end } = setup({ runner: brett([subtracts, clamps]), runs, clock });
    assert.deepStrictEqual(baselinesOf(await end()), [
      baselineRecord(60_000),
      baselineRecord(30_000),
    ]);
  });

  it('records the unmutated run of a set of test files once, though two mutants run it', async () => {
    const { clock, runs } = timed((edit) => (edit === undefined ? 60_000 : 20_000));
    const { end, calls } = setup({ runner: brett([subtracts, boundary]), runs, clock });
    const ended = await end();
    assert.equal(calls.filter(({ edit }) => edit === undefined).length, 1);
    assert.deepStrictEqual(baselinesOf(ended), [baselineRecord(60_000)]);
  });

  // Without `testFiles` the whole check runs for any set of files: its one run is every set's.
  it("records the one whole-check run of a repository without testFiles, whatever the mutants' files", async () => {
    const { clock, runs } = timed((edit) => (edit === undefined ? 60_000 : 20_000));
    const { end, calls } = setup({
      runner: brett([subtracts, clamps]),
      runs,
      clock,
      testFiles: false,
    });
    const ended = await end();
    assert.equal(calls.filter(({ edit }) => edit === undefined).length, 1);
    assert.deepStrictEqual(baselinesOf(ended), [baselineRecord(60_000)]);
  });

  // The tree's setup is part of the run: one that ends in failure still took the engine its time.
  it('records the time of an unmutated run that did not run, with the reason it is not judged', async () => {
    const { clock, runs } = timed(() => 40_000);
    const unrun = (edit: Edited | undefined, deadline: string, scope: TestScope | undefined) => {
      runs(edit, deadline, scope);
      return { kind: 'unrun', why: 'npm ci failed' } as const;
    };
    const { end } = setup({ runner: brett([subtracts]), runs: unrun, clock });
    const ended = await end();
    assert.deepStrictEqual(baselinesOf(ended), [baselineRecord(40_000)]);
    assert.deepStrictEqual(verdictsOf(ended), [
      { kind: 'notJudged', why: 'the baseline did not run: npm ci failed' },
    ]);
  });

  // A throw keeps what ran, as each mutant's time is kept.
  it('keeps the time of the unmutated run when judging throws', async () => {
    let now = t0.getTime();
    let runsSeen = 0;
    let readsAfter = 0;
    const runs = (edit: Edited | undefined): TestRunEnd => {
      runsSeen += 1;
      now += edit === undefined ? 60_000 : 20_000;
      return killing(edit);
    };
    // The clock fails as the second mutant is about to run, after the first one's time is read.
    const clock = (): Date => {
      if (runsSeen >= 2) readsAfter += 1;
      if (readsAfter > 1) throw new Error('the clock stopped');
      return new Date(now);
    };
    const { end } = setup({ runner: brett([subtracts, boundary]), runs, clock });
    const ended = await end();
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict, durationMs }) => [verdict.kind, durationMs]),
      [
        ['notJudged', 20_000],
        ['notJudged', 0],
      ],
    );
    assert.deepStrictEqual(baselinesOf(ended), [baselineRecord(60_000)]);
  });

  it('records no baseline for a mutant that no test file can catch, which never ran (regression test)', async () => {
    const lost = mutant(boundary.original, boundary.replacement, 2, 'clamp at ten', [
      'docs/readme.md',
    ]);
    const { end, calls } = setup({ runner: brett([lost]), runs: killing });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'notCovered' }]);
    assert.deepStrictEqual(calls, []);
    assert.equal(baselinesOf(ended), undefined);
  });

  it('records no baseline for a mutant the check refused, which never ran (regression test)', async () => {
    const { end, calls } = setup({ runner: brett([adds]), runs: killing });
    const ended = await end();
    assert.equal(ended.mutants?.[0]?.verdict.kind, 'invalid');
    assert.deepStrictEqual(calls, []);
    assert.equal(baselinesOf(ended), undefined);
  });

  it('records no baseline when the original run could not start before the step ends (regression test)', async () => {
    const runs = (): TestRunEnd => {
      throw new Error('no run may start');
    };
    // Half a minute before the step's deadline, inside the minute every run must end before it.
    const clock = () => new Date(Date.parse(deadlineAt) - 30_000);
    const { end } = setup({ runner: brett([subtracts]), runs, clock });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [
      { kind: 'notJudged', why: "the step's deadline came before the baseline could run" },
    ]);
    assert.equal(baselinesOf(ended), undefined);
  });
});

describe('mutated, round two', () => {
  it('reads the change from the base the batch merged, not its start (ADR 0164, regression test)', async () => {
    const moved = 'd'.repeat(40);
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: moved, merged: 'e'.repeat(40) },
    });
    // Only the merged base's diff is the change: one from the start would be refused. The merge is
    // on the line to the commit Brett's worktree is at, and to no other head.
    const fromMoved: Git = onTheLineTo(async (cwd, args, options) => {
      return args.includes('diff') && !args.includes(moved)
        ? { code: 128, stdout: '', stderr: 'fatal: the start\n' }
        : git(
            cwd,
            args.map((arg) => (arg === moved ? base : arg)),
            options,
          );
    }, head);
    const { end } = setup({
      runner: brett([boundary]),
      events: [...eventsOf(), merged],
      clonedGit: fromMoved,
    });
    assert.deepStrictEqual(
      (await end()).mutants?.map(({ verdict }) => verdict),
      [{ kind: 'survived' }],
    );
  });

  it('reads the change from where the batch started when the merge is not on the line to the head (ADR 0452)', async () => {
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: 'd'.repeat(40), merged: 'e'.repeat(40) },
    });
    // Only the diff from the start is the change: one from the merged base would be refused. The
    // merge is off the line to the commit Brett's worktree is at, and on the line to any other head.
    const offLine = onTheLineTo(git, head, ['e'.repeat(40)]);
    const { end } = setup({
      runner: brett([boundary]),
      events: [...eventsOf(), merged],
      clonedGit: offLine,
    });
    assert.deepStrictEqual(
      (await end()).mutants?.map(({ verdict }) => verdict),
      [{ kind: 'survived' }],
    );
  });

  it("asks git whether the merge is on the line to the commit Brett's worktree is at, not to its branch: regression test (ADR 0488)", async () => {
    const mergeCommit = 'e'.repeat(40);
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: 'd'.repeat(40), merged: mergeCommit },
    });
    const asked: string[] = [];
    const answering = onTheLineTo(git, head);
    const recording: Git = (cwd, args, options) => {
      if (args[0] === 'merge-base') asked.push(args.join(' '));
      return answering(cwd, args, options);
    };
    const { end } = setup({
      runner: brett([boundary]),
      events: [...eventsOf(), merged],
      clonedGit: recording,
    });
    await end();
    assert.deepStrictEqual(asked, [`merge-base --is-ancestor ${mergeCommit} ${head}`]);
  });

  it("cuts a mutant's description, leaves a secret out, and the event holds the record (regression test)", async () => {
    const long = { ...boundary, description: 'x'.repeat(600) };
    const secret = { ...subtracts, description: `ghp_${'A1b2'.repeat(9)}` };
    const ended = await setup({ runner: brett([long, secret]) }).end();
    const [first, second] = ended.mutants ?? [];
    assert.equal(first?.description.length, MAX_MUTANT_TEXT);
    assert.ok(first?.description.endsWith('…'));
    assert.equal(second?.description, '[left out: a name that looks like a secret]');
    const finished = Event.safeParse(
      eventBuilders['step.finished']({
        ...ref,
        at: t0.toISOString(),
        outcome: { kind: 'succeeded', output: null },
        // The end's records are read-only, the event's a plain list: the same records.
        mutants: ended.mutants as MutantRecord[],
      }),
    );
    assert.equal(finished.success, true, JSON.stringify(finished.error?.issues));
  });

  it("cuts a survivor's edit and leaves a secret in it out, as its other texts (regression test)", async () => {
    // Built at run time, so no scanner takes this file for one that holds a token.
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const keyed = `export const key = '${token}'.length > 10;`;
    const sum = `export const sum = ${Array.from({ length: 150 }, () => '1').join(' + ')};`;
    const lines = [keyed, sum];
    const source = `${lines.join('\n')}\n`;
    const added = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/add.mjs',
      '@@ -0,0 +1,2 @@',
      ...lines.map((line) => `+${line}`),
      '',
    ].join('\n');
    const keyedGit: Git = async (cwd, args) => {
      if (args.includes('diff')) return ok(added);
      if (args.includes('cat-file')) return ok(source);
      return git(cwd, args);
    };
    const mutants = [
      mutant(keyed, keyed.replace('>', '>='), 1, 'a longer key'),
      mutant(sum, sum.replace('+', '-'), 2, 'one less'),
    ];
    const ended = await setup({
      runner: brett(mutants),
      clonedGit: keyedGit,
      checkedOut: source,
    }).end();
    const [secret, long] = ended.mutants ?? [];
    assert.equal(secret?.verdict.kind, 'survived');
    assert.equal(secret?.original, '[left out: a name that looks like a secret]');
    assert.equal(secret?.replacement, '[left out: a name that looks like a secret]');
    assert.equal(long?.verdict.kind, 'survived');
    assert.equal(long?.original?.length, MAX_MUTANT_TEXT);
    assert.ok(long?.original?.endsWith('…'));
    assert.equal(long?.replacement?.length, MAX_MUTANT_TEXT);
    assert.doesNotMatch(JSON.stringify(ended.mutants), /ghp|A1b2/);
  });

  it('runs no mutant of a brewer that does not mutate, even when its output holds mutants (regression test)', async () => {
    const { end, opened } = setup({ runner: brett([boundary]), mutates: false });
    const ended = await end();
    assert.equal(ended.mutants, undefined);
    assert.deepStrictEqual(opened, []);
  });
});

// A Brett attempt after a Taster's round tests only what the round changed: the round is the change
// from the commit the Brett attempt before it tested to its own, a mutant on a line the round left
// keeps its earlier verdict, found by the line's text, and one on a line it changed or added is
// judged again.
const head2 = 'd'.repeat(40);
const head3 = 'e'.repeat(40);

const addLine = 'export const add = (a, b) => a + b;';
const clampLine = 'export const clamp = (n) => (n > 10 ? 10 : n);';
const subLine = 'export const sub = (a, b) => a - b;';
const hugeClampLine = 'export const clamp = (n) => (n > 100 ? 100 : n);';

const at = (stepId: string, attempt: number) => ({ batchId: '12-1', stepId, attempt });
const brettAt = (attempt: number): AttemptRef => ({ batchId: '12-1', stepId: 'brett', attempt });

/** The file git shows a commit that added `lines` to it. */
const newFile = (path: string, lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');

/** The change of a commit that put `lines` into `path`, before its line `from`. */
const insertion = (path: string, from: number, lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${from - 1},0 +${from},${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');

/** The change of a commit that made line `line` of `path` read `now`, where it read `was`. */
const rewrite = (path: string, line: number, was: string, now: string): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${line} +${line} @@`,
    `-${was}`,
    `+${now}`,
    '',
  ].join('\n');

/** What a round that only added a test and a line of documentation changed. */
const docsAndTests = [
  insertion('README.md', 2, ['Adds two numbers.']),
  newFile('test/add.test.mjs', ["test('adds two numbers', () => {});"]),
].join('');

/**
 * The clone's git for a later round: the round's diff from `from` to `to`, the whole change's diff
 * from the batch's start to `to`, and each file by the `commit:path` it is read at.
 */
const laterGit =
  (options: {
    from: string;
    to: string;
    round: string;
    whole: string;
    blobs: Readonly<Record<string, string>>;
  }): Git =>
  async (cwd, args) => {
    assert.equal(cwd, clone);
    if (args.includes('diff') && args.includes(options.to)) {
      if (args.includes(options.from)) return ok(options.round);
      if (args.includes(base)) return ok(options.whole);
    }
    const blob = Object.entries(options.blobs).find(([place]) => args.includes(place));
    if (args.includes('cat-file') && blob !== undefined) return ok(blob[1]);
    // The repository's test files exist at the attempt's commit, however the engine asks.
    const found = knownAt(args, options.to, existing);
    const asks = ['cat-file', 'ls-tree', 'ls-files'].some((word) => args.includes(word));
    if (asks && found !== undefined) return ok(`${found}\n`);
    return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
  };

/** What the first Brett attempt, at `head`, recorded: a mutant it killed and one that survived. */
const killedAdd: MutantRecord = {
  file: 'src/add.mjs',
  line: 1,
  description: 'add subtracts',
  verdict: { kind: 'killed', by: 'adds two numbers' },
  durationMs: 0,
};
const survivedClamp: MutantRecord = {
  file: 'src/add.mjs',
  line: 2,
  description: 'clamp at ten',
  original: clampLine,
  replacement: 'export const clamp = (n) => (n >= 10 ? 10 : n);',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

/**
 * `record` as a later round keeps it: on the line it is on now, with the round that decided its
 * verdict.
 */
const kept = (record: MutantRecord, round: number, line = record.line): MutantRecord => ({
  ...record,
  line,
  keptFrom: round,
});

const byLine = (mutants: readonly MutantRecord[] = []): MutantRecord[] =>
  [...mutants].sort((one, other) => one.line - other.line);

/** The Taster's round that asks for changes and the Cellarman's fix that follows it. */
const taster = (attempt: number): Event[] => [
  eventBuilders['step.scheduled']({ ...at('tasting', attempt), deadlineAt }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at('tasting', attempt) }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('tasting', attempt),
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the Taster asks for changes: the clamp is off by one',
    },
  }),
  eventBuilders['step.scheduled']({
    ...at('implement', attempt + 1),
    deadlineAt,
    route: { from: 'tasting', why: 'findings' },
  }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', attempt + 1),
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', attempt + 1),
    outcome: { kind: 'succeeded', output: null },
  }),
];

/** The Gauger's round a surviving mutant sends the batch to, and the Cellarman's code after it. */
const gauger = (attempt: number): Event[] => [
  eventBuilders['step.scheduled']({
    ...at('gauge', attempt),
    deadlineAt,
    route: { from: 'brett', why: 'findings' },
  }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at('gauge', attempt) }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('gauge', attempt),
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...at('implement', attempt + 1), deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', attempt + 1),
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', attempt + 1),
    outcome: { kind: 'succeeded', output: null },
  }),
];

/**
 * The batch when Brett's attempt after `earlier` starts at `running`: each earlier Brett attempt
 * finished having tested its commit and recorded its mutants, and what sent the batch back to Brett
 * after it, a Taster's round or the Gauger's.
 */
const batchAt = (
  earlier: readonly { commit: string; mutants: MutantRecord[] }[],
  running: string,
  between: 'taster' | 'gauger' = 'taster',
): Event[] => [
  ...eventsOf().slice(0, 5),
  ...earlier.flatMap(({ commit, mutants }, index): Event[] => {
    const attempt = index + 1;
    return [
      eventBuilders['step.scheduled']({ ...at('brett', attempt), deadlineAt }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...at('brett', attempt),
        worktree: worktree('brett', commit),
      }),
      eventBuilders['step.finished']({
        ...at('brett', attempt),
        at: '2026-10-15T12:00:00.000Z',
        // A survivor blocks a blocking step, which the Gauger's round then answers.
        outcome:
          between === 'taster'
            ? { kind: 'succeeded', output: null }
            : {
                kind: 'failed',
                retryable: false,
                reason: 'blocked (findings): the tests let a mutant survive',
              },
        mutants,
      }),
      ...(between === 'taster' ? taster(attempt) : gauger(attempt)),
    ];
  }),
  eventBuilders['step.scheduled']({ ...at('brett', earlier.length + 1), deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('brett', earlier.length + 1),
    worktree: worktree('brett', running),
  }),
];

/** The code at `head2` of a round that put the `sub` line above the code of round 1. */
const withSub = `${[subLine, addLine, clampLine].join('\n')}\n`;
const subRound = (): Git =>
  laterGit({
    from: head,
    to: head2,
    round: insertion('src/add.mjs', 1, [subLine]),
    whole: newFile('src/add.mjs', [subLine, addLine, clampLine]),
    blobs: { [`${head}:src/add.mjs`]: code, [`${head2}:src/add.mjs`]: withSub },
  });

const subAdds = mutant(subLine, 'export const sub = (a, b) => a + b;', 1, 'sub adds');
const subAddsKilled = byEdit(
  new Map([['sub = (a, b) => a + b', { ...baseline, 'adds negatives': 'failed' }]]),
);

describe('mutated, after a Taster round (ADR 0441)', () => {
  it('keeps the verdicts of the lines the round left, found by their text, and judges the line it added', async () => {
    // The round put a line above the two the first round judged: their numbers moved by one.
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([subAdds]),
      clonedGit: subRound(),
      checkedOut: withSub,
      runs: subAddsKilled,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(byLine(ended.mutants), [
      {
        file: 'src/add.mjs',
        line: 1,
        description: 'sub adds',
        verdict: { kind: 'killed', by: 'adds negatives' },
        durationMs: 0,
      },
      kept(killedAdd, 1, 2),
      kept(survivedClamp, 1, 3),
    ]);
    // Only the baseline and the new mutant ran: a kept verdict costs no run.
    assert.equal(opened.length, 2);
    assert.equal(
      opened[1]?.edit?.content,
      withSub.replace(subLine, 'export const sub = (a, b) => a + b;'),
    );
  });

  it('judges again a line whose text the round changed, and drops the verdict the old text had', async () => {
    const hugeClamp = mutant(
      hugeClampLine,
      'export const clamp = (n) => (n >= 100 ? 100 : n);',
      2,
      'clamp at a hundred',
    );
    const rewritten = `${[addLine, hugeClampLine].join('\n')}\n`;
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([hugeClamp]),
      clonedGit: laterGit({
        from: head,
        to: head2,
        round: rewrite('src/add.mjs', 2, clampLine, hugeClampLine),
        whole: newFile('src/add.mjs', [addLine, hugeClampLine]),
        blobs: { [`${head}:src/add.mjs`]: code, [`${head2}:src/add.mjs`]: rewritten },
      }),
      checkedOut: rewritten,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    // The survivor of the old clamp line is not kept: the line is another one now.
    assert.deepStrictEqual(byLine(ended.mutants), [
      kept(killedAdd, 1),
      {
        file: 'src/add.mjs',
        line: 2,
        description: 'clamp at a hundred',
        original: hugeClampLine,
        replacement: 'export const clamp = (n) => (n >= 100 ? 100 : n);',
        verdict: { kind: 'survived' },
        durationMs: 0,
      },
    ]);
    // The unmutated run and the new mutant.
    assert.equal(opened.length, 2);
  });

  it('does not block a blocking step for a survivor of a line the round changed, when no mutant of the new line is proposed', async () => {
    const rewritten = `${[addLine, hugeClampLine].join('\n')}\n`;
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([]),
      clonedGit: laterGit({
        from: head,
        to: head2,
        round: rewrite('src/add.mjs', 2, clampLine, hugeClampLine),
        whole: newFile('src/add.mjs', [addLine, hugeClampLine]),
        blobs: { [`${head}:src/add.mjs`]: code, [`${head2}:src/add.mjs`]: rewritten },
      }),
      checkedOut: rewritten,
      blocking: true,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(ended.mutants, [kept(killedAdd, 1)]);
    assert.deepStrictEqual(opened, []);
  });

  it('passes at once with the kept verdicts when the round changed no line of code, and runs nothing', async () => {
    const { end, opened, runDeadlines } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([]),
      clonedGit: laterGit({
        from: head,
        to: head2,
        round: docsAndTests,
        whole: `${diff}${docsAndTests}`,
        blobs: { [`${head}:src/add.mjs`]: code, [`${head2}:src/add.mjs`]: code },
      }),
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(byLine(ended.mutants), [kept(killedAdd, 1), kept(survivedClamp, 1)]);
    // Not even the baseline ran.
    assert.deepStrictEqual(opened, []);
    assert.deepStrictEqual(runDeadlines, []);
  });

  it('keeps the round that decided a verdict through the rounds that kept it', async () => {
    // Round 2 kept the first mutant from round 1 and judged the second itself; round 3 changed docs.
    const killedClamp: MutantRecord = {
      file: 'src/add.mjs',
      line: 2,
      description: 'clamp at ten',
      verdict: { kind: 'killed', by: 'clamps big numbers' },
      durationMs: 0,
    };
    const { end, opened } = setup({
      attempt: brettAt(3),
      events: batchAt(
        [
          { commit: head, mutants: [killedAdd, survivedClamp] },
          { commit: head2, mutants: [kept(killedAdd, 1), killedClamp] },
        ],
        head3,
      ),
      runner: brett([]),
      clonedGit: laterGit({
        from: head2,
        to: head3,
        round: docsAndTests,
        whole: `${diff}${docsAndTests}`,
        blobs: {
          [`${head2}:src/add.mjs`]: code,
          [`${head3}:src/add.mjs`]: code,
        },
      }),
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(byLine(ended.mutants), [kept(killedAdd, 1), kept(killedClamp, 2)]);
    assert.deepStrictEqual(opened, []);
  });

  it('refuses a mutant of a line the round left, which a kept verdict already judged', async () => {
    const again = mutant(addLine, 'export const add = (a, b) => a - b;', 2, 'add subtracts again');
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([again]),
      clonedGit: subRound(),
      checkedOut: withSub,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    const refused = ended.mutants?.find(({ description }) => description === 'add subtracts again');
    assert.equal(refused?.verdict.kind, 'invalid');
    assert.equal(refused !== undefined && 'keptFrom' in refused, false);
    // No valid mutant: not even the baseline ran.
    assert.deepStrictEqual(opened, []);
  });

  it('tests the whole change again when the Gauger, not a Taster, sent the batch back to Brett (regression test)', async () => {
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [survivedClamp] }], head2, 'gauger'),
      runner: brett([subtracts, boundary]),
      clonedGit: laterGit({
        from: head,
        to: head2,
        round: insertion('src/add.mjs', 1, [subLine]),
        whole: newFile('src/add.mjs', [addLine, clampLine]),
        blobs: { [`${head2}:src/add.mjs`]: code },
      }),
      runs: byEdit(new Map([['a - b', { ...baseline, 'adds two numbers': 'failed' }]])),
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, verdict }) => [line, verdict]),
      [
        [1, { kind: 'killed', by: 'adds two numbers' }],
        [2, { kind: 'survived' }],
      ],
    );
    assert.equal(
      ended.mutants?.some((record) => 'keptFrom' in record),
      false,
    );
    // The unmutated run and the two mutants.
    assert.equal(opened.length, 3);
  });

  it("the whole batch's test files run with a mutant of a round, not only the round's", async () => {
    // The batch added a test file before the round; the round changed one line of code only.
    const rewritten = `${[addLine, hugeClampLine].join('\n')}\n`;
    const bare = mutant(
      hugeClampLine,
      'export const clamp = (n) => (n >= 100 ? 100 : n);',
      2,
      'clamp at a hundred',
      [],
    );
    const { end, calls } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([bare]),
      clonedGit: laterGit({
        from: head,
        to: head2,
        round: rewrite('src/add.mjs', 2, clampLine, hugeClampLine),
        whole: `${newFile('src/add.mjs', [addLine, hugeClampLine])}${newFile('test/add.test.mjs', ["test('adds', () => {});"])}`,
        blobs: { [`${head}:src/add.mjs`]: code, [`${head2}:src/add.mjs`]: rewritten },
      }),
      checkedOut: rewritten,
      runs: killing,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants
        ?.filter((record) => record.keptFrom === undefined)
        .map(({ verdict }) => verdict),
      [{ kind: 'killed', by: 'adds two numbers' }],
    );
    // The round's change holds no test file: the one the batch added earlier is run, and no other.
    assert.deepStrictEqual(calls.map(filesOf), [['test/add.test.mjs'], ['test/add.test.mjs']]);
  });

  it('a mutant of a round that names no test and finds no test file in the batch is not covered', async () => {
    const rewritten = `${[addLine, hugeClampLine].join('\n')}\n`;
    const bare = mutant(
      hugeClampLine,
      'export const clamp = (n) => (n >= 100 ? 100 : n);',
      2,
      'clamp at a hundred',
      [],
    );
    const { end, calls } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [killedAdd, survivedClamp] }], head2),
      runner: brett([bare]),
      clonedGit: laterGit({
        from: head,
        to: head2,
        round: rewrite('src/add.mjs', 2, clampLine, hugeClampLine),
        whole: newFile('src/add.mjs', [addLine, hugeClampLine]),
        blobs: { [`${head}:src/add.mjs`]: code, [`${head2}:src/add.mjs`]: rewritten },
      }),
      checkedOut: rewritten,
      blocking: true,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants
        ?.filter((record) => record.keptFrom === undefined)
        .map(({ verdict }) => verdict),
      [{ kind: 'notCovered' }],
    );
    assert.deepStrictEqual(calls, []);
  });
});

describe('mutated, an attempt that resumes a lost session', () => {
  it('judges the mutants of a resumed attempt, which records no worktree of its own, in the worktree its session runs in', async () => {
    const session = 'bcb3158f-d268-4632-986f-9dde740d5261';
    const brettTree = join(root, 'brett', '1');
    const events: Event[] = [
      ...eventsOf().slice(0, -1),
      eventBuilders['step.started']({
        ...ref,
        at: t0.toISOString(),
        worktree: worktree('brett', head),
        session: { id: session, agent: 'claude_sub', worktree: brettTree },
      }),
      eventBuilders['step.finished']({
        ...ref,
        at: t0.toISOString(),
        outcome: {
          kind: 'failed',
          retryable: true,
          reason: 'the attempt was lost: the lease of cellar expired',
        },
      }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 2, deadlineAt, retry: true }),
      eventBuilders['step.started']({
        ...ref,
        attempt: 2,
        at: t0.toISOString(),
        session: { id: session, agent: 'claude_sub', resumes: session, worktree: brettTree },
      }),
    ];
    const { end } = setup({
      runner: brett([subtracts]),
      runs: subtractFails,
      events,
      attempt: { ...ref, attempt: 2 },
    });
    assert.deepStrictEqual(verdictsOf(await end()), [{ kind: 'killed', by: 'adds two numbers' }]);
  });
});

const rateAtTen = mutant(RATE, RATE.replace('n > 10', 'n >= 10'), 2, 'rate at ten');
const limitAtOne = mutant(LIMIT, LIMIT.replace('n < 0', 'n <= 0'), 3, 'limit at zero');
const freshAdds = mutant(FRESH, FRESH.replace('n * 3', 'n + 3'), 4, 'fresh adds');

describe('mutated, a line the change only moved is no mutant candidate', () => {
  const file = 'src/add.mjs';
  const coloured = colouredMoveDiff(file, movedColour);

  /** git in the clone: the file at the head moves `rate` and `limit` below `keep`, and `fresh` is new. */
  const answering = (asked: string[][]): Git => {
    return async (cwd, args, options) => {
      if (args.includes('diff') && args.includes(base) && args.includes(head)) {
        const colour = args.includes('--color-moved=blocks');
        if (colour) asked.push([...args]);
        return ok(colour ? coloured : plainMoveDiff(file));
      }
      if (args.includes('cat-file') && args.includes(`${head}:${file}`)) return ok(movedFile);
      return git(cwd, args, options);
    };
  };

  it('records a mutant on a moved line as invalid, never run, and runs the one on a written line', async () => {
    const { end, opened } = setup({
      runner: brett([rateAtTen, limitAtOne, freshAdds]),
      runs: killing,
      clonedGit: answering([]),
      checkedOut: movedFile,
    });
    assert.deepStrictEqual(verdictsOf(await end()), [
      { kind: 'invalid', reason: 'line 2 of src/add.mjs is not a line the change added' },
      { kind: 'invalid', reason: 'line 3 of src/add.mjs is not a line the change added' },
      { kind: 'killed', by: 'adds two numbers' },
    ]);
    // The baseline and the one valid mutant: a moved line opens no tree.
    assert.equal(opened.length, 2);
  });

  it("mutants and the review's ADR list read the same moved lines", async () => {
    const asked: string[][] = [];
    const { end } = setup({
      runner: brett([rateAtTen, limitAtOne, freshAdds]),
      runs: killing,
      clonedGit: answering(asked),
      checkedOut: movedFile,
    });
    const verdicts = verdictsOf(await end()) ?? [];
    // The lines the step let through are the lines the ADR list reads as written.
    const candidates = [rateAtTen, limitAtOne, freshAdds]
      .filter((_, at) => verdicts[at]?.kind !== 'invalid')
      .map(({ line }) => line);
    assert.deepStrictEqual(candidates, [4]);
    assert.deepStrictEqual(
      writtenLines(coloured).map(({ line }) => line),
      candidates,
    );
    // One coloured read of the batch's change, made with the ADR list's colours and its move rules.
    assert.equal(asked.length, 1);
    const [args = []] = asked;
    const listed = diffArgs(`${base}...${head}`);
    const colourOf = (all: readonly string[]) =>
      all.filter((arg) => arg.startsWith('color.diff.') || arg.startsWith('--color')).sort();
    assert.deepStrictEqual(colourOf(args), colourOf(listed));
    assert.ok(args.includes('--color-moved-ws=allow-indentation-change'), args.join(' '));
    assert.ok(args.indexOf(base) < args.indexOf(head), args.join(' '));
  });
});

describe('mutated, a later round that moves lines', () => {
  const file = 'src/add.mjs';

  /**
   * The clone's git for a round from `head` to `head2`. The coloured diff of the round's own range
   * is `inRange`; any other range, the batch's change from its start, gets `elsewhere`. A line is
   * old code, and no candidate, only where both show it as moved: a line the round moved that the
   * batch wrote is the batch's own.
   */
  const movingGit = (diffs: {
    round: string;
    whole: string;
    inRange: string;
    elsewhere: string;
    after: string;
    /** The file at the round before, for a round that keeps a verdict. */
    before?: string;
  }): Git => {
    const later = laterGit({
      from: head,
      to: head2,
      round: diffs.round,
      whole: diffs.whole,
      blobs: {
        [`${head2}:${file}`]: diffs.after,
        ...(diffs.before === undefined ? {} : { [`${head}:${file}`]: diffs.before }),
      },
    });
    return async (cwd, args, options) => {
      if (args.includes('diff') && args.includes('--color-moved=blocks')) {
        return ok(args.includes(head) && args.includes(head2) ? diffs.inRange : diffs.elsewhere);
      }
      return later(cwd, args, options);
    };
  };

  // The round before judged no line, so no verdict of it is kept and none is mapped to a new line.
  const events = () => batchAt([{ commit: head, mutants: [] }], head2);

  it("a line moved in the round and in the batch's change is no candidate", async () => {
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: events(),
      runner: brett([rateAtTen, limitAtOne, freshAdds]),
      runs: killing,
      clonedGit: movingGit({
        round: plainMoveDiff(file),
        whole: plainMoveDiff(file),
        inRange: colouredMoveDiff(file, movedColour),
        elsewhere: colouredMoveDiff(file, movedColour),
        after: movedFile,
      }),
      checkedOut: movedFile,
    });
    assert.deepStrictEqual(verdictsOf(await end()), [
      { kind: 'invalid', reason: 'line 2 of src/add.mjs is not a line the change added' },
      { kind: 'invalid', reason: 'line 3 of src/add.mjs is not a line the change added' },
      { kind: 'killed', by: 'adds two numbers' },
    ]);
    // The baseline and the one valid mutant.
    assert.equal(opened.length, 2);
  });

  it('a line the round moved that the batch wrote stays a candidate', async () => {
    // The batch's change is a new file: it wrote `rate` and `limit`, the round only moved them.
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: events(),
      runner: brett([rateAtTen, limitAtOne, freshAdds]),
      runs: killing,
      clonedGit: movingGit({
        round: plainMoveDiff(file),
        whole: newFile(file, [KEEP, RATE, LIMIT, FRESH]),
        inRange: colouredMoveDiff(file, movedColour),
        elsewhere: colouredMoveDiff(file, writtenColour),
        after: movedFile,
      }),
      checkedOut: movedFile,
    });
    assert.deepStrictEqual(verdictsOf(await end()), [
      { kind: 'killed', by: 'adds two numbers' },
      { kind: 'killed', by: 'adds two numbers' },
      { kind: 'killed', by: 'adds two numbers' },
    ]);
    // The baseline and the three mutants.
    assert.equal(opened.length, 4);
  });

  it("a line the batch moved that the round wrote stays a candidate, as the round's own read shows it", async () => {
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: events(),
      runner: brett([rateAtTen, limitAtOne, freshAdds]),
      runs: killing,
      clonedGit: movingGit({
        round: plainMoveDiff(file),
        whole: plainMoveDiff(file),
        inRange: colouredMoveDiff(file, writtenColour),
        elsewhere: colouredMoveDiff(file, movedColour),
        after: movedFile,
      }),
      checkedOut: movedFile,
    });
    assert.deepStrictEqual(verdictsOf(await end()), [
      { kind: 'killed', by: 'adds two numbers' },
      { kind: 'killed', by: 'adds two numbers' },
      { kind: 'killed', by: 'adds two numbers' },
    ]);
    assert.equal(opened.length, 4);
  });

  it("judges again the survivor's line a round moved that the batch wrote, and drops its old verdict", async () => {
    // The round before left `rate` alive on line 1. The round moved it to line 2, which the batch
    // wrote: the old verdict goes with the removed line, and the new line is judged.
    const survivedRate: MutantRecord = {
      file,
      line: 1,
      description: 'rate at ten',
      original: RATE,
      replacement: RATE.replace('n > 10', 'n >= 10'),
      verdict: { kind: 'survived' },
      durationMs: 0,
    };
    const { end } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [survivedRate] }], head2),
      runner: brett([rateAtTen]),
      runs: killing,
      clonedGit: movingGit({
        round: plainOnlyMoveDiff(file),
        whole: newFile(file, [KEEP, RATE, LIMIT]),
        inRange: colouredOnlyMoveDiff(file, movedColour),
        elsewhere: colouredOnlyMoveDiff(file, writtenColour),
        before: [RATE, LIMIT, KEEP, ''].join('\n'),
        after: afterOnlyMove,
      }),
      checkedOut: afterOnlyMove,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, verdict, keptFrom }) => ({ line, verdict, keptFrom })),
      [{ line: 2, verdict: { kind: 'killed', by: 'adds two numbers' }, keptFrom: undefined }],
    );
  });

  it('a round that moves a line the batch wrote has a line of code to test', async () => {
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: events(),
      runner: brett([rateAtTen]),
      runs: killing,
      clonedGit: movingGit({
        round: plainOnlyMoveDiff(file),
        whole: newFile(file, [KEEP, RATE, LIMIT]),
        inRange: colouredOnlyMoveDiff(file, movedColour),
        elsewhere: colouredOnlyMoveDiff(file, writtenColour),
        after: afterOnlyMove,
      }),
      checkedOut: afterOnlyMove,
    });
    const ended = await end();
    assert.deepStrictEqual(verdictsOf(ended), [{ kind: 'killed', by: 'adds two numbers' }]);
    // The baseline and the mutant on the moved line the batch wrote.
    assert.equal(opened.length, 2);
    const { ending } = ended;
    const output = ending.kind === 'succeeded' ? ending.output : undefined;
    const summary =
      typeof output === 'object' && output !== null && 'summary' in output
        ? String(output.summary)
        : '';
    assert.doesNotMatch(summary, /no line of code/);
    assert.equal(summary, 'Mutants');
  });

  it('runs nothing for a round that only moved lines of main, and says it tested nothing', async () => {
    const { end, opened, runDeadlines } = setup({
      attempt: brettAt(2),
      events: events(),
      runner: brett([]),
      clonedGit: movingGit({
        round: plainOnlyMoveDiff(file),
        whole: plainOnlyMoveDiff(file),
        inRange: colouredOnlyMoveDiff(file, movedColour),
        elsewhere: colouredOnlyMoveDiff(file, movedColour),
        after: afterOnlyMove,
      }),
      checkedOut: afterOnlyMove,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(ended.mutants, []);
    // Not even the baseline ran.
    assert.deepStrictEqual(opened, []);
    assert.deepStrictEqual(runDeadlines, []);
    const { ending } = ended;
    const output = ending.kind === 'succeeded' ? ending.output : undefined;
    const summary =
      typeof output === 'object' && output !== null && 'summary' in output
        ? String(output.summary)
        : '';
    // A move only relocates lines, so the round deleted none: the summary is the one of a round that
    // changed no line of code, never the one of a round that deleted code.
    assert.equal(
      summary,
      'the round changed no line of code: nothing was tested, and the kept verdicts stand',
    );
  });

  it('keeps a verdict on the line it is on after the round moved a block above it', async () => {
    // The round moved the last `shared` line above `total`, whose verdict the round before kept: the
    // moved line is no candidate, yet it is an added line of the round, so it takes no old line's place.
    const judgedTotal: MutantRecord = {
      file,
      line: 2,
      description: 'total subtracts',
      verdict: { kind: 'killed', by: 'adds two numbers' },
      durationMs: 0,
    };
    const { end, opened } = setup({
      attempt: brettAt(2),
      events: batchAt([{ commit: head, mutants: [judgedTotal] }], head2),
      runner: brett([]),
      clonedGit: movingGit({
        round: plainSharedMoveDiff(file),
        whole: plainSharedMoveDiff(file),
        inRange: colouredSharedMoveDiff(file, movedColour),
        elsewhere: colouredSharedMoveDiff(file, movedColour),
        before: beforeSharedMove,
        after: afterSharedMove,
      }),
      checkedOut: afterSharedMove,
    });
    const ended = await end();
    assert.equal(ended.ending.kind, 'succeeded');
    assert.deepStrictEqual(byLine(ended.mutants), [kept(judgedTotal, 1, 3)]);
    // Nothing the round wrote is a candidate: not even the baseline ran.
    assert.deepStrictEqual(opened, []);
  });
});
