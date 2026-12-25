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
  testFile,
  worktreePath,
} from '../helpers/later-round-proof.ts';
import {
  fileText,
  newFile,
  provenByKill,
  proveRewritten,
  rewritten,
  tapTests,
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
