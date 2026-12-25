// Which of the run's tests may stand in the file a survivor round's removed lines were in: after a
// rename or a delete, and with a namesake in another file that the report places nowhere. Through
// createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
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
  rewritten,
  tapTests,
  weakenedAt,
} from '../helpers/later-round-reports.ts';

const lines = ["it('works', () => {", '  assert.equal(add(1, 2), 3);', '});'];
const stronger = '  assert.equal(add(-1, -2), -3);';
const newPath = 'test/sum.test.mjs';
const otherFile = 'test/clamp.test.mjs';

/** node's TAP of one `works`, which the survivor fails in `file`. */
const worksIn =
  (file: string) =>
  ({ path }: { path: string }) =>
    ran(tapTests({ name: 'works', failsAt: { file: join(path, file), line: 1 } }));

describe('a survivor round that moves a test file of the first round', () => {
  it('accepts a line of the killing test in a file the round renamed', async () => {
    const after = fileText([String(lines[0]), stronger, String(lines[2])]);
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines),
      round: [
        `diff --git a/${testFile} b/${newPath}`,
        `rename from ${testFile}`,
        `rename to ${newPath}`,
        `--- a/${testFile}`,
        `+++ b/${newPath}`,
        '@@ -2 +2 @@',
        `-${lines[1]}`,
        `+${stronger}`,
        '',
      ].join('\n'),
      files: { [testFile]: { before: fileText(lines), after }, [newPath]: { after } },
      listed: ['src/add.mjs', newPath],
      onCode: [passing('works', join(worktreePath, newPath))],
      mutated: worksIn(newPath),
    });
    provenByKill(end.ending, /works/);
  });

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

describe("a survivor round with a test of one name in each of two files, on node's TAP", () => {
  /** Strengthens the `works` the survivor fails and weakens the one of the other file. */
  const prove = (to: Readonly<Record<string, string>>) => {
    const changed = [testFile, otherFile].map((path) => {
      const line = to[path];
      const change =
        line === undefined
          ? { round: '', after: fileText(lines) }
          : rewritten(path, lines, { 2: line });
      return { path, ...change };
    });
    return proveSurvivorRound({
      first: newFile(testFile, lines) + newFile(otherFile, lines),
      round: changed.map(({ round }) => round).join(''),
      files: Object.fromEntries(
        changed.map(({ path, after }) => [path, { before: fileText(lines), after }]),
      ),
      listed: ['src/add.mjs', testFile, otherFile],
      // TAP places no passing test, so both are reported under one path with no file.
      onCode: tapTests({ name: 'works' }, { name: 'works' }),
      mutated: ({ path }) =>
        ran(
          tapTests(
            { name: 'works', failsAt: { file: join(path, testFile), line: 1 } },
            { name: 'works' },
          ),
        ),
    });
  };

  it('accepts a line of the killing test, whose own line quotes its name', async () => {
    const end = await prove({ [testFile]: stronger });
    provenByKill(end.ending, /works/);
  });

  it('refuses a line of the namesake in the other file', async () => {
    const end = await prove({ [testFile]: stronger, [otherFile]: '  clamp(12);' });
    assert.deepEqual(end.ending, weakenedAt(otherFile, 2));
  });
});

describe('a survivor round whose test file git cannot read as the round left it', () => {
  it('ends blocked, naming the file, rather than judging its lines', async () => {
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines),
      round: patch(testFile, `a/${testFile}`, '@@ -2 +2 @@', `-${lines[1]}`, `+${stronger}`),
      // The fake refuses to read a file it holds no text of.
      files: { [testFile]: { before: fileText(lines), after: undefined as unknown as string } },
      onCode: tapTests({ name: 'works' }),
      mutated: worksIn(testFile),
    });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /^test\/add\.test\.mjs at b{40} cannot be read: fatal/);
  });
});
