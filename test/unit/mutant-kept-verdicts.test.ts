// Which verdicts of the round before a Brett attempt after a Taster's round keeps, and what it does
// when git cannot read a file it needs to find them. A fake git, no test run: the
// attempts here propose no mutant that runs.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mutated } from '../../src/checks/mutant-run.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event, type MutantRecord } from '../../src/schemas/events.ts';
import { MutantsOutDoc } from '../../src/schemas/out-doc.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { attemptAt, DEADLINE_AT, worktreeAt } from '../helpers/brett-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type Mutant, mutantEdit } from '../helpers/mutant-edit.ts';

const deadlineAt = DEADLINE_AT;
const base = 'a'.repeat(40);
const first = 'c'.repeat(40);
const second = 'd'.repeat(40);
// A base the batch merged in after the round before: neither of its commits held it.
const merged = 'e'.repeat(40);

const at = attemptAt;
const worktree = worktreeAt;

/**
 * The batch when Brett's second attempt starts, after a Taster's round that asked for changes, and
 * the merge of the base the batch recorded when given.
 */
const eventsOf = (mutants: MutantRecord[], merge?: { base: string; merged: string }): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'taste', reason: 'l', source: 'label' }),
  eventBuilders['step.scheduled']({ ...at('implement', 1), deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', 1),
    worktree: worktree('implement', base),
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', 1),
    outcome: { kind: 'succeeded', output: null },
  }),
  eventBuilders['step.scheduled']({ ...at('brett', 1), deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('brett', 1),
    worktree: worktree('brett', first),
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('brett', 1),
    outcome: { kind: 'succeeded', output: null },
    mutants,
  }),
  eventBuilders['step.scheduled']({ ...at('tasting', 1), deadlineAt }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at('tasting', 1) }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('tasting', 1),
    outcome: {
      kind: 'failed',
      retryable: false,
      reason: 'blocked (findings): the Taster asks for changes: the clamp is off by one',
    },
  }),
  eventBuilders['step.scheduled']({
    ...at('implement', 2),
    deadlineAt,
    route: { from: 'tasting', why: 'findings' },
  }),
  eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...at('implement', 2) }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('implement', 2),
    outcome: { kind: 'succeeded', output: null },
  }),
  ...(merge === undefined
    ? []
    : [
        eventBuilders['effect.applied']({
          key: '["12-1","implement",2,"merge_base"]',
          result: merge,
        }),
      ]),
  eventBuilders['step.scheduled']({ ...at('brett', 2), deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...at('brett', 2),
    worktree: worktree('brett', second),
  }),
];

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

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

/**
 * The round's diff from `first` to `second`, and each file by the `commit:path` it is read at. The
 * batch's own change, from where it started (the base or the base it merged), is `batch`, and
 * `merge-base --is-ancestor <a> <b>` is true only when `a` comes no later than `b` on `line`, the
 * batch's line of commits, oldest first.
 */
const gitOf =
  (
    round: string,
    blobs: Readonly<Record<string, string>> = {},
    { batch = '', line = [base, first, second] }: { batch?: string; line?: readonly string[] } = {},
  ): Git =>
  async (_cwd, args) => {
    if (args.includes('merge-base')) {
      const [a = '', b = ''] = args.slice(-2);
      const onLine = line.includes(a) && line.includes(b) && line.indexOf(a) <= line.indexOf(b);
      return { code: onLine ? 0 : 1, stdout: '', stderr: '' };
    }
    if (args.includes('diff') && args.includes(first) && args.includes(second)) return ok(round);
    // The whole batch's change, from where it started, where the batch's test files are read from:
    // it holds none unless a test gives it.
    if (
      args.includes('diff') &&
      args.includes(second) &&
      [base, merged].some((c) => args.includes(c))
    ) {
      return ok(batch);
    }
    const blob = Object.entries(blobs).find(([place]) => args.includes(place));
    if (args.includes('cat-file') && blob !== undefined) return ok(blob[1]);
    return { code: 128, stdout: '', stderr: `fatal: unexpected git ${args.join(' ')}` };
  };

/** The diff of a round that added `lines` to `path`, after its line `after`. */
const appended = (path: string, after: number, lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${after},0 +${after + 1},${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');

/** The diff of a round that deleted `path`, which held `lines`. */
const deleted = (path: string, lines: readonly string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    'deleted file mode 100644',
    `--- a/${path}`,
    '+++ /dev/null',
    `@@ -1,${lines.length} +0,0 @@`,
    ...lines.map((line) => `-${line}`),
    '',
  ].join('\n');

const mutantIn = (file: string): Mutant =>
  mutantEdit({
    file,
    original: 'export const other = 1;',
    replacement: 'export const other = 2;',
    description: 'other is two',
    tests: ['test/unit/other.test.ts'],
  });

/** A Brett that proposes `mutants`, or ends with an `output` that is no out doc. */
const brett = (mutants: readonly Mutant[], output?: null | never[]): BrewerRunner => ({
  start: () => ({
    ended: Promise.resolve<AttemptEnd>({
      ending: {
        kind: 'succeeded',
        output:
          output === undefined
            ? { status: 'done', summary: 'Mutants', mutants: mutants.map((each) => ({ ...each })) }
            : output,
      },
    }),
    stop: () => {},
  }),
  progress: () => undefined,
});

const run = (options: {
  earlier: MutantRecord[];
  /** The merge of the base the batch recorded, when it did. */
  merge?: { base: string; merged: string };
  git: Git;
  mutants?: readonly Mutant[];
  output?: null | never[];
  blocking?: boolean;
  testMap?: (commit: string) => MapRead;
}): Promise<AttemptEnd> => {
  const state = fold(eventsOf(options.earlier, options.merge));
  const wrapped = mutated({
    runner: brett(options.mutants ?? [], options.output),
    state: () => state,
    mutates: () => true,
    git: options.git,
    clone: () => '/clone',
    testMap: async (_repo, commit) => (options.testMap ?? (() => map))(commit),
    tree: () => async () => {
      throw new Error('no mutant runs here');
    },
    testRun: async () => {
      throw new Error('no test runs here');
    },
    platform: 'linux',
    clock: () => new Date('2026-11-03T12:00:00.000Z'),
  });
  const limits = {
    outDoc: { file: 'mutants.md', schema: MutantsOutDoc },
    blocking: options.blocking ?? false,
  };
  return wrapped.start({ ref: at('brett', 2), limits }).ended;
};

const record = (
  line: number,
  verdict: MutantRecord['verdict'],
  file = 'src/add.mjs',
): MutantRecord => ({
  file,
  line,
  description: `mutant on line ${line}`,
  verdict,
  durationMs: 0,
});

const docs = appended('README.md', 1, ['Adds two numbers.']);

describe('mutated, the verdicts a later round keeps (ADR 0441)', () => {
  it('keeps a verdict that judged its mutant, and none that did not', async () => {
    const earlier = [
      record(1, { kind: 'timedOut' }),
      record(2, { kind: 'notJudged', why: 'the baseline did not run' }),
      record(3, { kind: 'invalid', reason: 'line 3 is not a line the change added' }),
    ];
    const ended = await run({ earlier, git: gitOf(docs) });
    assert.deepStrictEqual(ended.mutants, [{ ...earlier[0], keptFrom: 1 }]);
  });

  // A kept verdict ran in the round before, whose receipt has its time; this attempt never ran it.
  it('records no time for a kept verdict, whatever its run took in the round before', async () => {
    const earlier = [{ ...record(1, { kind: 'timedOut' }), durationMs: 30_000 }];
    const ended = await run({ earlier, git: gitOf(docs) });
    assert.deepStrictEqual(
      ended.mutants?.map(({ line, keptFrom, durationMs }) => [line, keptFrom, durationMs]),
      [[1, 1, 0]],
    );
  });

  // A line may have moved out of a file the batch deleted, so that file is one of them.
  it("limits the moved-line read since the round before to the batch's files", async () => {
    const old = 'export const old = 1;';
    // A file the batch added has no old path, and is one of them by its new one.
    const created = [
      'diff --git a/src/new.mjs b/src/new.mjs',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.mjs',
      '@@ -0,0 +1 @@',
      '+export const fresh = 1;',
      '',
    ].join('\n');
    const fake = gitOf(
      `${appended('src/add.mjs', 1, [old])}${deleted('src/old.mjs', [old])}`,
      {},
      {
        batch: `${appended('src/add.mjs', 0, ['export const add = 1;', old])}${created}${deleted('src/old.mjs', [old])}`,
      },
    );
    const asked: string[][] = [];
    const git: Git = async (cwd, args, options) => {
      asked.push([...args]);
      return fake(cwd, args, options);
    };
    await run({ earlier: [record(1, { kind: 'timedOut' }, 'src/other.mjs')], git });
    const since = asked.filter(
      (args) => args.includes('--color=always') && args.includes(first) && args.includes(second),
    );
    assert.equal(since.length, 1);
    const [args = []] = since;
    const at = args.indexOf('--');
    assert.deepStrictEqual(at === -1 ? [] : args.slice(at + 1).sort(), [
      ':(literal)src/add.mjs',
      ':(literal)src/new.mjs',
      ':(literal)src/old.mjs',
    ]);
  });

  it('drops the verdicts of a file the round deleted, and keeps those of a file it left', async () => {
    const earlier = [
      record(1, { kind: 'timedOut' }),
      record(1, { kind: 'timedOut' }, 'src/other.mjs'),
    ];
    const git = gitOf(deleted('src/add.mjs', ['export const add = 1;']));
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(ended.mutants, [{ ...earlier[1], keptFrom: 1 }]);
  });

  // The event's schema takes a dropped mutant's place and edit alone, so the round that decided
  // its verdict stays behind.
  it('records the place and edit of a dropped verdict an earlier round had already kept, without the round that decided it', async () => {
    const edit = { original: 'export const add = 1;', replacement: 'export const add = 2;' };
    const earlier = [{ ...record(1, { kind: 'survived' }), ...edit, keptFrom: 1 }];
    const git = gitOf(deleted('src/add.mjs', [edit.original]));
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(ended.droppedMutants, [{ file: 'src/add.mjs', line: 1, ...edit }]);
  });

  it('puts a verdict on the line of its text nearest to where it was, never on a line the round added', async () => {
    const dup = 'export const dup = 1;';
    const before = [dup, 'export const p = 1;', 'export const q = 1;', dup, 'export const r = 1;'];
    // The round added a line of that text at the end, and another line.
    const after = [...before, dup, 'export const s = 1;'];
    const earlier = [record(1, { kind: 'timedOut' }), record(4, { kind: 'timedOut' })];
    const git = gitOf(appended('src/add.mjs', 5, [dup, 'export const s = 1;']), {
      [`${first}:src/add.mjs`]: `${before.join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${after.join('\n')}\n`,
    });
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(
      ended.mutants?.map(({ line }) => line),
      [1, 4],
    );
  });

  it('drops the verdict of a line the round deleted, though a line of its text is left elsewhere', async () => {
    const dup = 'export const dup = 1;';
    const before = [dup, 'export const p = 1;', 'export const q = 1;', dup];
    const removal = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      '--- a/src/add.mjs',
      '+++ b/src/add.mjs',
      '@@ -4 +3,0 @@',
      `-${dup}`,
      '',
    ].join('\n');
    const git = gitOf(removal, {
      [`${first}:src/add.mjs`]: `${before.join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${before.slice(0, 3).join('\n')}\n`,
    });
    const earlier = [record(1, { kind: 'timedOut' }), record(4, { kind: 'timedOut' })];
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(ended.mutants, [{ ...earlier[0], keptFrom: 1 }]);
  });

  it('keeps a verdict past a line the diff did not add that the old text lacks', async () => {
    const dup = 'export const dup = 1;';
    const p = 'export const p = 1;';
    const odd = 'export const odd = 1;';
    const s = 'export const s = 1;';
    const git = gitOf(appended('src/add.mjs', 4, [s]), {
      [`${first}:src/add.mjs`]: `${[dup, p, dup].join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${[dup, p, odd, dup, s].join('\n')}\n`,
    });
    const earlier = [record(3, { kind: 'timedOut' })];
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(ended.mutants, [{ ...earlier[0], line: 4, keptFrom: 1 }]);
  });

  it('says in the summary of the attempt that a round with no line of code tested nothing, and not for a round with one', async () => {
    const earlier = [record(1, { kind: 'timedOut' })];
    const outputOf = (summary: string) => ({
      kind: 'succeeded',
      output: { status: 'done', summary, mutants: [] },
    });
    const docsOnly = await run({ earlier, git: gitOf(docs) });
    assert.deepStrictEqual(
      docsOnly.ending,
      outputOf(
        'the round changed no line of code: nothing was tested, and the kept verdicts stand',
      ),
    );
    // An output that is no out doc has no summary to say it in.
    for (const output of [null, []]) {
      const ended = await run({ earlier, git: gitOf(docs), output });
      assert.deepStrictEqual(ended.ending, { kind: 'succeeded', output });
    }
    const code = appended('src/add.mjs', 1, ['export const s = 1;']);
    const withCode = await run({
      earlier,
      git: gitOf(code, {
        [`${first}:src/add.mjs`]: 'export const add = 1;\n',
        [`${second}:src/add.mjs`]: 'export const add = 1;\nexport const s = 1;\n',
      }),
    });
    assert.deepStrictEqual(withCode.ending, outputOf('Mutants'));
  });

  // A verdict is mapped to the new text by the round's hunks, so the line the round
  // deleted is the one that goes, whichever identical line is left.
  it('drops the verdict of the first of two identical lines when the round deleted it, and keeps the verdict of the second', async () => {
    const dup = 'export const dup = 1;';
    const [a, b] = ['export const a = 1;', 'export const b = 1;'];
    const removal = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      '--- a/src/add.mjs',
      '+++ b/src/add.mjs',
      '@@ -2 +1,0 @@',
      `-${dup}`,
      '',
    ].join('\n');
    const git = gitOf(removal, {
      [`${first}:src/add.mjs`]: `${[a, dup, dup, b].join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${[a, dup, b].join('\n')}\n`,
    });
    const survivor: MutantRecord = {
      ...record(2, { kind: 'survived' }),
      original: dup,
      replacement: 'export const dup = 2;',
    };
    const killed = record(3, { kind: 'killed', by: 'the second dup is read' });
    const ended = await run({ earlier: [survivor, killed], git });
    assert.deepStrictEqual(ended.mutants, [{ ...killed, line: 2, keptFrom: 1 }]);
  });

  // A round that only deletes code is not one that changed no line.
  it('says in the summary of the attempt that a round that only deleted code deleted lines, and which kept verdicts it dropped', async () => {
    const dup = 'export const dup = 1;';
    const before = [dup, 'export const p = 1;', 'export const q = 1;', 'export const r = 1;'];
    const removal = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      '--- a/src/add.mjs',
      '+++ b/src/add.mjs',
      '@@ -4 +3,0 @@',
      `-${before[3]}`,
      '',
    ].join('\n');
    const git = gitOf(removal, {
      [`${first}:src/add.mjs`]: `${before.join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${before.slice(0, 3).join('\n')}\n`,
    });
    const earlier = [record(1, { kind: 'timedOut' }), record(4, { kind: 'timedOut' })];
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(
      ended.mutants?.map(({ line }) => line),
      [1],
    );
    const { ending } = ended;
    assert.ok(ending.kind === 'succeeded');
    const output = ending.output as { summary: string };
    assert.match(output.summary, /deleted/);
    assert.match(output.summary, /src\/add\.mjs:4/);
    assert.doesNotMatch(output.summary, /changed no line of code/);
  });

  it('names each dropped verdict after the last in the summary of a round that only deleted code', async () => {
    const before = [
      'export const p = 1;',
      'export const q = 1;',
      'export const r = 1;',
      'export const s = 1;',
    ];
    const removal = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      '--- a/src/add.mjs',
      '+++ b/src/add.mjs',
      '@@ -3,2 +2,0 @@',
      `-${before[2]}`,
      `-${before[3]}`,
      '',
    ].join('\n');
    const git = gitOf(removal, {
      [`${first}:src/add.mjs`]: `${before.join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${before.slice(0, 2).join('\n')}\n`,
    });
    const earlier = [record(3, { kind: 'timedOut' }), record(4, { kind: 'timedOut' })];
    const ended = await run({ earlier, git });
    const { ending } = ended;
    assert.ok(ending.kind === 'succeeded');
    assert.equal(
      (ending.output as { summary: string }).summary,
      'the round deleted lines of code and added none: nothing was tested, and the kept verdicts stand, but the verdict of src/add.mjs:3 is dropped, but the verdict of src/add.mjs:4 is dropped',
    );
  });

  it('records a rewritten survivor line as gone though the round moved another line of its file', async () => {
    const edit = { original: 'export const two = 2;', replacement: 'export const two = 3;' };
    const moved = 'export const m = 1;';
    const change = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      '--- a/src/add.mjs',
      '+++ b/src/add.mjs',
      '@@ -2 +1,0 @@',
      `-${moved}`,
      '@@ -3 +2 @@',
      `-${edit.original}`,
      '+export const two = 1 + 1;',
      '@@ -4,0 +4 @@',
      `+${moved}`,
      '',
    ].join('\n');
    const [a, r] = ['export const a = 1;', 'export const r = 1;'];
    const git = gitOf(change, {
      [`${first}:src/add.mjs`]: `${[a, moved, edit.original, r].join('\n')}\n`,
      [`${second}:src/add.mjs`]: `${[a, 'export const two = 1 + 1;', r, moved].join('\n')}\n`,
    });
    const earlier = [{ ...record(3, { kind: 'survived' }), ...edit }];
    const ended = await run({ earlier, git });
    assert.deepStrictEqual(ended.droppedMutants, [{ file: 'src/add.mjs', line: 3, ...edit }]);
  });

  // The lines the base brought in are main's, not the batch's.
  it('keeps no verdict of the round before, and treats the attempt as a first one, when the base was merged since the round', async () => {
    const earlier = [record(1, { kind: 'timedOut' })];
    const git = gitOf(docs, {}, { line: [base, first, merged, second] });
    const ended = await run({ earlier, git, merge: { base: merged, merged: second } });
    assert.deepStrictEqual(ended.mutants ?? [], []);
    assert.deepStrictEqual(ended.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Mutants', mutants: [] },
    });
  });

  it('judges a mutant of a line the base brought in invalid, after a merge of the base since the round', async () => {
    const own = 'export const own = 1;';
    const theirs = 'export const theirs = 1;';
    // The round's range holds the line the base brought in (line 2) beside the batch's own (line 1);
    // the batch's change from the base it merged holds line 1 alone.
    const git = gitOf(
      appended('src/add.mjs', 0, [own, theirs]),
      {
        [`${first}:src/add.mjs`]: 'export const before = 1;\n',
        [`${second}:src/add.mjs`]: `${own}\n${theirs}\n`,
      },
      { batch: appended('src/add.mjs', 0, [own]), line: [base, first, merged, second] },
    );
    const mutant = mutantEdit({
      line: 2,
      original: theirs,
      replacement: 'export const theirs = 2;',
      description: 'theirs is two',
    });
    const ended = await run({
      earlier: [record(1, { kind: 'timedOut' })],
      git,
      merge: { base: merged, merged: second },
      mutants: [mutant],
    });
    assert.deepStrictEqual(
      ended.mutants?.map(({ file, line, verdict }) => [file, line, verdict]),
      [
        [
          'src/add.mjs',
          2,
          { kind: 'invalid', reason: 'line 2 of src/add.mjs is not a line the change added' },
        ],
      ],
    );
  });

  it('keeps the verdicts of the round before when the base was merged before the round (regression test)', async () => {
    const earlier = [record(1, { kind: 'timedOut' })];
    const git = gitOf(docs, {}, { line: [base, merged, first, second] });
    const ended = await run({ earlier, git, merge: { base: merged, merged: first } });
    assert.deepStrictEqual(ended.mutants, [{ ...earlier[0], keptFrom: 1 }]);
  });

  it('keeps a survivor, and so a blocking step stays blocked by it', async () => {
    const survivor: MutantRecord = {
      ...record(1, { kind: 'survived' }),
      original: 'export const add = (a, b) => a + b;',
      replacement: 'export const add = (a, b) => a - b;',
    };
    const ended = await run({ earlier: [survivor], git: gitOf(docs), blocking: true });
    assert.deepStrictEqual(ended.mutants, [{ ...survivor, keptFrom: 1 }]);
    const { ending } = ended;
    assert.ok(ending.kind === 'blocked');
    assert.match(
      ending.summary,
      /the tests let a mutant survive: src\/add\.mjs:1: .*\(kept from round 1\)/,
    );
  });

  it('drops a verdict whose line the round moved: its text is on a line the round added', async () => {
    const dup = 'export const dup = 1;';
    const moved = [
      'diff --git a/src/add.mjs b/src/add.mjs',
      '--- a/src/add.mjs',
      '+++ b/src/add.mjs',
      '@@ -1,1 +0,0 @@',
      `-${dup}`,
      '@@ -2,0 +2,1 @@',
      `+${dup}`,
      '',
    ].join('\n');
    const git = gitOf(moved, {
      [`${first}:src/add.mjs`]: `${dup}\nexport const r = 1;\n`,
      [`${second}:src/add.mjs`]: `export const r = 1;\n${dup}\n`,
    });
    const ended = await run({ earlier: [record(1, { kind: 'timedOut' })], git });
    assert.deepStrictEqual(ended.mutants, []);
  });

  it('records a proposed mutant not judged, and keeps nothing, when the file the round changed cannot be read at the commit before', async () => {
    const earlier = [record(1, { kind: 'timedOut' })];
    const git = gitOf(appended('src/add.mjs', 1, ['export const s = 1;']), {
      [`${second}:src/add.mjs`]: 'export const add = 1;\nexport const s = 1;\n',
    });
    const ended = await run({ earlier, git, mutants: [mutantIn('src/other.mjs')] });
    assert.equal(ended.mutants?.length, 1);
    const [only] = ended.mutants ?? [];
    assert.equal(only?.verdict.kind, 'notJudged');
    assert.match(
      only?.verdict.kind === 'notJudged' ? only.verdict.why : '',
      /src\/add\.mjs cannot be read where the round before tested/,
    );
  });

  it("names the round, not the batch, when the round's change cannot be read", async () => {
    const git: Git = async () => ({ code: 128, stdout: '', stderr: 'fatal: bad object\n' });
    const ended = await run({
      earlier: [record(1, { kind: 'timedOut' })],
      git,
      mutants: [mutantIn('src/other.mjs')],
    });
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [{ kind: 'notJudged', why: 'the change of the round cannot be read: fatal: bad object' }],
    );
  });

  it('names where the round before tested, not where the batch started, when its test map cannot be read', async () => {
    const unreadable: MapRead = { kind: 'unreadable', reason: 'bad JSON' };
    const ended = await run({
      earlier: [record(1, { kind: 'timedOut' })],
      git: gitOf(docs),
      mutants: [mutantIn('src/other.mjs')],
      testMap: (commit) => (commit === first ? unreadable : map),
    });
    assert.deepStrictEqual(
      ended.mutants?.map(({ verdict }) => verdict),
      [
        {
          kind: 'notJudged',
          why: 'the test map of acme/api where the round before tested cannot be read: bad JSON',
        },
      ],
    );
  });

  it('records a proposed mutant not judged, and keeps nothing, when the file the round changed cannot be read at its commit', async () => {
    const earlier = [record(1, { kind: 'timedOut' })];
    const git = gitOf(appended('src/add.mjs', 1, ['export const s = 1;']), {
      [`${first}:src/add.mjs`]: 'export const add = 1;\n',
    });
    const ended = await run({ earlier, git, mutants: [mutantIn('src/other.mjs')] });
    assert.equal(ended.mutants?.length, 1);
    const [only] = ended.mutants ?? [];
    assert.equal(only?.verdict.kind, 'notJudged');
    assert.match(
      only?.verdict.kind === 'notJudged' ? only.verdict.why : '',
      /src\/add\.mjs cannot be read at the attempt's commit/,
    );
  });
});

// A step's event records at most 100 mutants, so a verdict kept round after round is cut.
describe('mutated, the kept verdicts past the limit of the step record', () => {
  const LIMIT = 100;
  /** `count` verdicts of an untouched file, judged in the round before, the oldest on line 1. */
  const keptBefore = (count: number): MutantRecord[] =>
    Array.from({ length: count }, (_, index) =>
      record(index + 1, { kind: 'timedOut' }, 'src/other.mjs'),
    );
  /** `count` proposals the round's change gives no line to: invalid, so none runs. */
  const proposals = (count: number): Mutant[] =>
    Array.from({ length: count }, (_, index) => ({
      ...mutantIn('src/new.mjs'),
      line: index + 1,
      description: `new mutant ${index + 1}`,
    }));
  // The round added a line of code, so its own summary is the brewer's.
  const codeRound = appended('src/add.mjs', 1, ['export const s = 1;']);
  const summaryOf = ({ ending }: AttemptEnd): string => {
    if (ending.kind === 'blocked') return ending.summary;
    const output = ending.kind === 'succeeded' ? ending.output : undefined;
    return String((output as { summary?: unknown } | null | undefined)?.summary);
  };

  it('keeps 100 records, cutting the oldest kept verdicts first, and says how many it left out', async () => {
    const ended = await run({
      earlier: keptBefore(LIMIT),
      git: gitOf(codeRound),
      mutants: proposals(5),
    });
    assert.equal(ended.ending.kind, 'succeeded');
    const recorded = ended.mutants ?? [];
    assert.equal(recorded.length, LIMIT);
    // The five oldest of the kept verdicts are gone, the newer ones stay in their order.
    assert.deepStrictEqual(
      recorded.filter(({ keptFrom }) => keptFrom !== undefined).map(({ line }) => line),
      Array.from({ length: LIMIT - 5 }, (_, index) => index + 6),
    );
    // The attempt's own five verdicts all stay.
    assert.deepStrictEqual(
      recorded.slice(-5).map(({ description, verdict }) => [description, verdict.kind]),
      Array.from({ length: 5 }, (_, index) => [`new mutant ${index + 1}`, 'invalid']),
    );
    assert.match(summaryOf(ended), /5 kept verdicts were left out/);
    // The step's event takes the record: appending it no longer throws.
    const finished = Event.safeParse(
      eventBuilders['step.finished']({
        ...at('brett', 2),
        at: '2026-10-15T12:00:00.000Z',
        outcome: { kind: 'succeeded', output: null },
        mutants: recorded as MutantRecord[],
      }),
    );
    assert.equal(finished.success, true, JSON.stringify(finished.error?.issues));
  });

  it('names a cut that left out one verdict in the summary too', async () => {
    const ended = await run({
      earlier: keptBefore(LIMIT),
      git: gitOf(codeRound),
      mutants: proposals(1),
    });
    assert.equal(ended.mutants?.length, LIMIT);
    assert.match(summaryOf(ended), /(?<!\d)1 kept verdict was left out/);
  });

  it('cuts no verdict and says nothing of one when the kept and the new verdicts fit (regression test)', async () => {
    const ended = await run({
      earlier: keptBefore(LIMIT - 5),
      git: gitOf(codeRound),
      mutants: proposals(5),
    });
    assert.equal(ended.mutants?.length, LIMIT);
    assert.equal(ended.mutants?.filter(({ keptFrom }) => keptFrom !== undefined).length, LIMIT - 5);
    assert.equal(summaryOf(ended), 'Mutants');
  });

  it('says how many it left out in the summary of a blocked step, which a kept survivor still blocks', async () => {
    const survivor: MutantRecord = {
      ...record(LIMIT, { kind: 'survived' }, 'src/other.mjs'),
      original: 'export const other = 1;',
      replacement: 'export const other = 2;',
    };
    const ended = await run({
      earlier: [...keptBefore(LIMIT - 1), survivor],
      git: gitOf(codeRound),
      mutants: proposals(5),
      blocking: true,
    });
    assert.equal(ended.ending.kind, 'blocked');
    assert.equal(ended.mutants?.length, LIMIT);
    assert.match(summaryOf(ended), /^the tests let a mutant survive: src\/other\.mjs:100: /);
    assert.match(summaryOf(ended), /5 kept verdicts were left out/);
  });
});
