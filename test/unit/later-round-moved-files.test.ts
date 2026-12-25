// Which of the run's tests a survivor round's removed lines are judged by: after a delete, with a
// namesake in another file or one removed whole, and where the round shifts the killing test's line.
// Through createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { mayStandIn } from '../../src/checks/red-proof.ts';
import { readFileIfHeld } from '../../src/checks/step-commits.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import {
  passing,
  patch,
  proveSurvivorRound,
  ran,
  strengthened,
  testFile,
  worktreePath,
} from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitMap,
  junitTests,
  newFile,
  noKill,
  provenByKill,
  proveRewritten,
  rewritten,
  tapTests,
  testcase,
  testsuite,
  weakenedAt,
} from '../helpers/later-round-reports.ts';

const lines = ["it('works', () => {", '  assert.equal(add(1, 2), 3);', '});'];
const stronger = '  assert.equal(add(-1, -2), -3);';
const otherFile = 'test/clamp.test.mjs';

/** node's TAP of one `works`, which the survivor fails in `file`. */
const worksIn =
  (file: string) =>
  ({ path }: { path: string }) =>
    ran(tapTests({ name: 'works', failsAt: { file: join(path, file), line: 1 } }));

describe('a survivor round that deletes a test file of the first round', () => {
  it('refuses the lines of a deleted file whose namesake in another file kills', async () => {
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines) + newFile(otherFile, lines),
      round:
        patch(testFile, `a/${testFile}`, '@@ -2 +2 @@', `-${lines[1]}`, `+${stronger}`) +
        [
          `diff --git a/${otherFile} b/${otherFile}`,
          'deleted file mode 100644',
          `--- a/${otherFile}`,
          '+++ /dev/null',
          '@@ -1,3 +0,0 @@',
          ...lines.map((line) => `-${line}`),
          '',
        ].join('\n'),
      files: {
        [testFile]: {
          before: fileText(lines),
          after: fileText([String(lines[0]), stronger, String(lines[2])]),
        },
        [otherFile]: { before: fileText(lines), after: '' },
      },
      listed: ['src/add.mjs', testFile],
      onCode: tapTests({ name: 'works' }),
      mutated: worksIn(testFile),
    });
    assert.deepEqual(end.ending, weakenedAt(otherFile, 1));
  });
});

/** The change of line 2 of each file `to` names, in a first round of two files of `lines`. */
const twoFiles = (to: Readonly<Record<string, string>>) => {
  const changed = [testFile, otherFile].map((path) => {
    const line = to[path];
    const change =
      line === undefined
        ? { round: '', after: fileText(lines) }
        : rewritten(path, lines, { 2: line });
    return { path, ...change };
  });
  return {
    first: newFile(testFile, lines) + newFile(otherFile, lines),
    round: changed.map(({ round }) => round).join(''),
    files: Object.fromEntries(
      changed.map(({ path, after }) => [path, { before: fileText(lines), after }]),
    ),
    listed: ['src/add.mjs', testFile, otherFile],
  };
};

/** A `works` of node's TAP, failing in `file` under `root`. */
const failingIn = (root: string, file: string) => ({
  name: 'works',
  failsAt: { file: join(root, file), line: 1 },
});

describe("a survivor round with a test of one name in each of two files, on node's TAP", () => {
  /** Strengthens the `works` the survivor fails and weakens the one of the other file. */
  const prove = (to: Readonly<Record<string, string>>) =>
    proveSurvivorRound({
      ...twoFiles(to),
      // TAP places no passing test, so both are reported under one path with no file.
      onCode: tapTests({ name: 'works' }, { name: 'works' }),
      mutated: ({ path }) => ran(tapTests(failingIn(path, testFile), { name: 'works' })),
    });

  it('accepts a line of the killing test, whose own line quotes its name', async () => {
    const end = await prove({ [testFile]: stronger });
    provenByKill(end.ending, /works/);
  });

  it('refuses a line of the namesake in the other file', async () => {
    const end = await prove({ [testFile]: stronger, [otherFile]: '  clamp(12);' });
    assert.deepEqual(end.ending, weakenedAt(otherFile, 2));
  });

  it('accepts a line of each of the two when survivors fail both', async () => {
    const end = await proveSurvivorRound({
      ...twoFiles({ [testFile]: stronger, [otherFile]: stronger }),
      onCode: tapTests({ name: 'works' }, { name: 'works' }),
      mutated: ({ path }) => ran(tapTests(failingIn(path, testFile), failingIn(path, otherFile))),
    });
    provenByKill(end.ending, /works/);
  });

  /** `testFile`'s `works` fails on the round's code, and the other, reported after it, passes. */
  const proveRed = (to: Readonly<Record<string, string>>) =>
    proveSurvivorRound({
      ...twoFiles(to),
      onCode: tapTests(failingIn(worktreePath, testFile), { name: 'works' }),
      mutated: () => ran(tapTests({ name: 'works' }, { name: 'works' })),
    });

  it('accepts a line of the red test, whose passing namesake is reported after it', async () => {
    const end = await proveRed({ [testFile]: stronger });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('refuses a line of the passing namesake of the red test', async () => {
    const end = await proveRed({ [testFile]: stronger, [otherFile]: '  clamp(12);' });
    assert.deepEqual(end.ending, weakenedAt(otherFile, 2));
  });

  it("reads the killing test's reported line in the file as the round left it", async () => {
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines) + newFile(otherFile, lines),
      round: patch(
        testFile,
        `a/${testFile}`,
        '@@ -0,0 +1 @@',
        '+const sum = add;',
        '@@ -2 +3 @@',
        `-${lines[1]}`,
        `+${stronger}`,
      ),
      files: {
        [testFile]: {
          before: fileText(lines),
          after: fileText(['const sum = add;', String(lines[0]), stronger, String(lines[2])]),
        },
        [otherFile]: { before: fileText(lines), after: fileText(lines) },
      },
      listed: ['src/add.mjs', testFile, otherFile],
      onCode: tapTests({ name: 'works' }, { name: 'works' }),
      mutated: ({ path }) =>
        ran(
          tapTests(
            { name: 'works', failsAt: { file: join(path, testFile), line: 2 } },
            { name: 'works' },
          ),
        ),
    });
    provenByKill(end.ending, /works/);
  });
});

describe("a survivor round that adds a test of the name of an older one in another file, on node's TAP", () => {
  const older = ["it('works', () => {", '  assert.equal(clamp(12), 10);', '});'];
  const newer = ["it('works', () => {", '  assert.equal(add(-1, -2), -3);', '});'];
  const newerFile = 'test/sum.test.mjs';
  const first = { name: 'adds two numbers' };

  /** The proof of the round, where the survivor fails the `works` of `killedIn` alone. */
  const prove = (killedIn: string) =>
    proveSurvivorRound({
      round: newFile(newerFile, newer),
      files: {
        [otherFile]: { before: fileText(older), after: fileText(older) },
        [newerFile]: { after: fileText(newer) },
      },
      listed: ['src/add.mjs', testFile, otherFile, newerFile],
      onCode: tapTests(first, { name: 'works' }, { name: 'works' }),
      mutated: ({ path }) => ran(tapTests(first, failingIn(path, killedIn), { name: 'works' })),
    });

  it('counts no kill of the older one for the added one', async () => {
    const end = await prove(otherFile);
    assert.deepEqual(end.ending, noKill);
  });

  it('counts the kill of the added one, which fails in its own file', async () => {
    const end = await prove(newerFile);
    provenByKill(end.ending, /works/);
  });
});

describe('a survivor round that renames a test file', () => {
  const floors = ["it('floors', () => {", '  assert.equal(floor(1.5), 1);', '});'];
  const floorFile = 'test/floor.test.mjs';
  const start = "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n";
  const deleted = [
    `diff --git a/${otherFile} b/${otherFile}`,
    'deleted file mode 100644',
    `--- a/${otherFile}`,
    '+++ /dev/null',
    '@@ -1,3 +0,0 @@',
    ...floors.map((line) => `-${line}`),
    '',
  ].join('\n');

  it('judges the round when its change is read in stretches and a later one edits the renamed file', async () => {
    // As git gives it once a merge splits the round: the rename in one diff, the edit in the next.
    const edited = rewritten(floorFile, floors, { 2: '  assert.equal(floor(2.5), 2);' });
    const end = await proveSurvivorRound({
      round: strengthened + deleted + newFile(floorFile, floors) + edited.round,
      files: {
        [testFile]: { before: start, after: start.replace('add(1, 2), 3', 'add(-1, -2), -3') },
        [otherFile]: { before: fileText(floors), after: '' },
        [floorFile]: { after: edited.after },
      },
      listed: ['src/add.mjs', testFile, floorFile],
      onCode: tapTests({ name: 'adds two numbers' }, { name: 'floors' }),
      mutated: ({ path }) =>
        ran(
          tapTests(
            { name: 'adds two numbers', failsAt: { file: join(path, testFile), line: 1 } },
            { name: 'floors' },
          ),
        ),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });
});

describe('a survivor round of two modules whose test files end in one path', () => {
  const zero = ['def test_zero():', '    assert add(0, 0) == 0'];
  const ours = 'api/tests/test_add.py';
  const theirs = 'web/tests/test_add.py';
  const stronger = '    assert add(0, 5) == 5';
  /** `api`'s pytest JUnit, which names its file from the module's own folder. */
  const report = (failing: boolean) =>
    junitTests(
      testsuite(
        'pytest',
        testcase({
          classname: 'tests.test_add',
          name: 'test_zero',
          file: 'tests/test_add.py',
          ...(failing ? { failure: { message: 'assert 0 == 5' } } : {}),
        }),
      ),
    );

  /** The proof of the round that wrote line 2 of each file `to` names, as `api`'s test kills. */
  const prove = (to: Readonly<Record<string, string>>) => {
    const changed = [ours, theirs].map((path) => {
      const line = to[path];
      const change =
        line === undefined
          ? { round: '', after: fileText(zero) }
          : rewritten(path, zero, { 2: line });
      return { path, ...change };
    });
    return proveSurvivorRound({
      first: newFile(ours, zero) + newFile(theirs, zero),
      round: changed.map(({ round }) => round).join(''),
      files: Object.fromEntries(
        changed.map(({ path, after }) => [path, { before: fileText(zero), after }]),
      ),
      listed: ['src/add.mjs', ours, theirs],
      map: junitMap(
        { name: 'api', tests: ['api/tests/**'] },
        { name: 'web', tests: ['web/tests/**'] },
      ),
      module: 'api',
      onCode: report(false),
      mutated: () => ran(report(true), 'api'),
    });
  };

  it("accepts a line of the killing test, which its module's report places by a relative path", async () => {
    const end = await prove({ [ours]: stronger });
    provenByKill(end.ending, /test_zero/);
  });

  it("refuses a line of the other module's namesake, whose file ends with that path", async () => {
    const end = await prove({ [ours]: stronger, [theirs]: '    add(0, 0)' });
    assert.deepEqual(end.ending, weakenedAt(theirs, 2));
  });
});

describe('a survivor round with a killing test a loop declares, beside a quoted namesake', () => {
  it('refuses the lines of a namesake the round removed whole', async () => {
    const before = [
      "describe('addition', () => {",
      "  for (const name of ['works']) {",
      '    it(name, () => {',
      '      assert.equal(add(1, 2), 3);',
      '    });',
      '  }',
      '});',
      "describe('clamping', () => {",
      "  it('works', () => {",
      '    assert.equal(clamp(12), 10);',
      '  });',
      "  it('floors', () => {});",
      '});',
    ];
    const added = '      assert.equal(add(-1, -2), -3);';
    const report = (root?: string) =>
      tapTests(
        {
          name: 'addition',
          of: [
            {
              name: 'works',
              ...(root === undefined ? {} : { failsAt: { file: join(root, testFile), line: 3 } }),
            },
          ],
        },
        { name: 'clamping', of: [{ name: 'floors' }] },
      );
    const end = await proveSurvivorRound({
      first: newFile(testFile, before),
      round: patch(
        testFile,
        `a/${testFile}`,
        '@@ -4,0 +5 @@',
        `+${added}`,
        '@@ -9,3 +9,0 @@',
        ...before.slice(8, 11).map((line) => `-${line}`),
      ),
      files: {
        [testFile]: {
          before: fileText(before),
          after: fileText([
            ...before.slice(0, 4),
            added,
            ...before.slice(4, 8),
            ...before.slice(11),
          ]),
        },
      },
      onCode: report(),
      mutated: ({ path }) => ran(report(path)),
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 9));
  });

  it('refuses a line of the quoted one while the run reports both', async () => {
    const end = await proveRewritten({
      lines: [
        "describe('clamping', () => {",
        "  for (const name of ['works']) {",
        '    it(name, () => assert.equal(clamp(12), 10));',
        '  }',
        '});',
        "describe('addition', () => {",
        "  it('works', () => {",
        '    assert.equal(add(1, 2), 3);',
        '  });',
        '});',
      ],
      to: { 8: '    add(1, 2);' },
      report: (root, survivorRun) =>
        tapTests(
          {
            name: 'clamping',
            of: [
              {
                name: 'works',
                ...(survivorRun ? { failsAt: { file: join(root, testFile), line: 3 } } : {}),
              },
            ],
          },
          { name: 'addition', of: [{ name: 'works' }] },
        ),
    });
    assert.deepEqual(end.ending, weakenedAt(testFile, 8));
  });
});

describe('a survivor round that deletes a test and writes a red one of its name elsewhere', () => {
  const sum = '    assert.equal(add(-1, -2), -3);';
  const clamping = [
    "  it('works', () => {",
    '    assert.equal(clamp(12), 10);',
    '  });',
    "  it('floors', () => {});",
    '});',
  ];
  const red = ["  it('works', () => {", sum, '  });'];

  /**
   * The round that leaves `after` of `before`, by `hunks`: the `works` of `group`, which opens on
   * line `line` of it, fails on the code.
   */
  const prove = (
    before: readonly string[],
    after: readonly string[],
    hunks: readonly string[],
    group: string,
    line: number,
  ) => {
    const report = (root?: string) =>
      tapTests(
        {
          name: group,
          of: [
            {
              name: 'works',
              ...(root === undefined ? {} : { failsAt: { file: join(root, testFile), line } }),
            },
          ],
        },
        { name: 'clamping', of: [{ name: 'floors' }] },
      );
    return proveSurvivorRound({
      first: newFile(testFile, before),
      round: patch(testFile, `a/${testFile}`, ...hunks),
      files: { [testFile]: { before: fileText(before), after: fileText(after) } },
      onCode: report(worktreePath),
      mutated: () => ran(report()),
    });
  };
  const removed = (lines: readonly string[]) => lines.map((line) => `-${line}`);
  const added = (lines: readonly string[]) => lines.map((line) => `+${line}`);

  it('refuses the lines when the red one stands in a group that was there', async () => {
    const addition = ["describe('addition', () => {", "  it('adds', () => {});"];
    const before = [...addition, '});', "describe('clamping', () => {", ...clamping];
    const end = await prove(
      before,
      [...addition, ...red, '});', "describe('clamping', () => {", ...clamping.slice(3)],
      ['@@ -2,0 +3,3 @@', ...added(red), '@@ -5,3 +7,0 @@', ...removed(clamping.slice(0, 3))],
      'addition',
      3,
    );
    assert.deepEqual(end.ending, weakenedAt(testFile, 5));
  });

  it('refuses the lines when the red one stands in a group the round adds', async () => {
    const before = ["describe('clamping', () => {", ...clamping];
    const group = ["describe('addition', () => {", ...red, '});'];
    const end = await prove(
      before,
      ["describe('clamping', () => {", ...clamping.slice(3), ...group],
      ['@@ -2,3 +1,0 @@', ...removed(clamping.slice(0, 3)), '@@ -6,0 +4,5 @@', ...added(group)],
      'addition',
      5,
    );
    assert.deepEqual(end.ending, weakenedAt(testFile, 2));
  });

  it('refuses them when only the line after `describe(` tells the two groups apart', async () => {
    const opening = (name: string) => ['describe(', `  '${name}',`, '  () => {'];
    const closing = ['  },', ');'];
    const before = [...opening('clamping'), ...clamping.slice(0, 4), ...closing];
    const group = [...opening('addition'), ...red, ...closing];
    const end = await prove(
      before,
      [...opening('clamping'), ...clamping.slice(3, 4), ...closing, ...group],
      ['@@ -4,3 +3,0 @@', ...removed(clamping.slice(0, 3)), '@@ -9,0 +7,8 @@', ...added(group)],
      'addition',
      10,
    );
    assert.deepEqual(end.ending, weakenedAt(testFile, 4));
  });
});

describe('a survivor round whose test file is not there, or not readable, as it left it', () => {
  it('judges the lines of a file a later part of the round took away', async () => {
    const two = twoFiles({ [testFile]: stronger, [otherFile]: '  clamp(12);' });
    const end = await proveSurvivorRound({
      ...two,
      files: {
        ...two.files,
        // The fake refuses to read a file it holds no text of.
        [otherFile]: { before: fileText(lines), after: undefined as unknown as string },
      },
      listed: ['src/add.mjs', testFile],
      onCode: tapTests({ name: 'works' }),
      mutated: worksIn(testFile),
    });
    assert.deepEqual(end.ending, weakenedAt(otherFile, 2));
  });

  it('ends blocked, naming a file git holds and cannot read, rather than judging it', async () => {
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines),
      round: patch(testFile, `a/${testFile}`, '@@ -2 +2 @@', `-${lines[1]}`, `+${stronger}`),
      files: { [testFile]: { before: fileText(lines), after: undefined as unknown as string } },
      onCode: tapTests({ name: 'works' }),
      mutated: worksIn(testFile),
    });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /^test\/add\.test\.mjs at b{40} cannot be read: fatal/);
  });

  it('takes no file for absent when git cannot list the commit', async () => {
    const { git } = fakeGit((_cwd, args) =>
      args[0] === 'ls-tree' ? failed('fatal: no list') : failed('fatal: bad object'),
    );
    const read = await readFileIfHeld(git, '/clone', 'a'.repeat(40), testFile);
    assert.deepEqual(read, { error: 'fatal: bad object' });
  });

  it('reads a file the commit does not hold as empty', async () => {
    const { git } = fakeGit((_cwd, args) =>
      args[0] === 'ls-tree' ? ok(`${otherFile}\0`) : failed('fatal: path does not exist'),
    );
    assert.deepEqual(await readFileIfHeld(git, '/clone', 'a'.repeat(40), testFile), { text: '' });
  });
});

describe('a test placed in a file whose name holds a capital', () => {
  const test = passing('works', join(worktreePath, 'test/Add.test.mjs'));
  const may = (path: string, foldCase: boolean): boolean =>
    mayStandIn(test, path, [worktreePath], foldCase);

  it('may stand in it, in either case, where the file system folds case', () => {
    assert.deepEqual(
      [may('test/Add.test.mjs', true), may('test/add.test.mjs', true)],
      [true, true],
    );
  });

  it('may stand only in the file of its own spelling where it does not', () => {
    assert.deepEqual(
      [may('test/Add.test.mjs', false), may('test/add.test.mjs', false)],
      [true, false],
    );
  });
});
