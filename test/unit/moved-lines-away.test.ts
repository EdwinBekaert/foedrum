// The lines a round moved away: a line git shows as moved is no line the round deleted, so a round
// that only moves code deleted none. Also the size of the coloured read that finds them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutMovedAway } from '../../src/checks/moved-lines.ts';
import { readColouredDiff } from '../../src/checks/step-commits.ts';
import { parseDiff } from '../../src/formats/unified-diff.ts';
import type { Git } from '../../src/workspace/git.ts';
import { moved, removed, written } from '../helpers/adr-list.ts';
import { colouredMoveDiff, EDITED, LIMIT, plainMoveDiff, RATE } from '../helpers/moved-diff.ts';

const path = 'src/calc.ts';
const ESC = '\u001b';

describe('withoutMovedAway: the plain diff without the removed lines that moved', () => {
  it('drops the removed side of each moved line, and keeps what the change added', () => {
    const files = parseDiff(plainMoveDiff(path), true);
    const [file] = withoutMovedAway(files, colouredMoveDiff(path, moved));
    assert.deepEqual(file?.removed, []);
    assert.deepEqual(file?.removedAt, []);
    assert.deepEqual(file?.added, files[0]?.added);
    assert.deepEqual(file?.addedAt, files[0]?.addedAt);
  });

  it('keeps the removed line of a moved line the change also edits: that line was deleted', () => {
    const [file] = withoutMovedAway(
      parseDiff(plainMoveDiff(path, EDITED), true),
      colouredMoveDiff(path, moved, { edited: true }),
    );
    assert.deepEqual(file?.removed, [LIMIT]);
    assert.deepEqual(file?.removedAt, [2]);
  });

  it('drops one removed line for each moved line of its text, and keeps the others', () => {
    // `RATE` is removed twice and moved once, so one of the two was deleted.
    const plain = [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@ -1,2 +0,0 @@',
      `-${RATE}`,
      `-${RATE}`,
      '@@ -3,0 +2 @@',
      `+${RATE}`,
      '',
    ].join('\n');
    const coloured = [
      `${ESC}[1m--- a/${path}${ESC}[m`,
      `${ESC}[1m+++ b/${path}${ESC}[m`,
      `${ESC}[36m@@ -3,0 +2 @@${ESC}[m`,
      moved(RATE),
      '',
    ].join('\n');
    const [file] = withoutMovedAway(parseDiff(plain, true), coloured);
    assert.deepEqual(file?.removed, [RATE]);
    assert.deepEqual(file?.removedAt, [2]);
  });

  it('matches a moved line by its text without its indentation', () => {
    const plain = [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@ -1 +0,0 @@',
      `-    ${RATE}`,
      '@@ -3,0 +2 @@',
      `+${RATE}`,
      '',
    ].join('\n');
    const coloured = [
      `${ESC}[1m--- a/${path}${ESC}[m`,
      `${ESC}[1m+++ b/${path}${ESC}[m`,
      `${ESC}[36m@@ -3,0 +2 @@${ESC}[m`,
      moved(RATE),
      '',
    ].join('\n');
    const [file] = withoutMovedAway(parseDiff(plain, true), coloured);
    assert.deepEqual(file?.removed, []);
  });

  it('a moved line in one file does not cancel a deletion of the same text in another file', () => {
    // `}` is deleted from the first file, and moved within the second, along with `RATE`.
    const [first, second] = ['src/a.ts', 'src/b.ts'];
    const header = (file: string): string[] => [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
    ];
    const plain = [
      ...header(first),
      '@@ -9 +8,0 @@',
      '-}',
      ...header(second),
      '@@ -1,2 +0,0 @@',
      `-${RATE}`,
      '-}',
      '@@ -5,0 +4,2 @@',
      `+${RATE}`,
      '+}',
      '',
    ].join('\n');
    const bold = (file: string): string[] => header(file).map((each) => `${ESC}[1m${each}${ESC}[m`);
    const hunk = (at: string): string => `${ESC}[36m@@ ${at} @@${ESC}[m`;
    const gone = (text: string): string => `${ESC}[1;35m-${ESC}[m${ESC}[1;35m${text}${ESC}[m`;
    const coloured = [
      ...bold(first),
      hunk('-9 +8,0'),
      removed('}'),
      ...bold(second),
      hunk('-1,2 +0,0'),
      gone(RATE),
      gone('}'),
      hunk('-5,0 +4,2'),
      moved(RATE),
      moved('}'),
      '',
    ].join('\n');
    const found = withoutMovedAway(parseDiff(plain, true), coloured);
    assert.deepEqual(
      found.map((file) => [file.newPath, file.removed]),
      [
        [first, ['}']],
        [second, []],
      ],
    );
  });

  it('leaves the files as they are when no line is moved or no removed line is numbered', () => {
    const numbered = parseDiff(plainMoveDiff(path), true);
    assert.deepEqual(withoutMovedAway(numbered, plainMoveDiff(path)), numbered);
    const unnumbered = parseDiff(plainMoveDiff(path));
    assert.deepEqual(withoutMovedAway(unnumbered, colouredMoveDiff(path, moved)), unnumbered);
  });

  it('keeps the removed line of a line written new in its place', () => {
    const coloured = [
      `${ESC}[1m--- a/${path}${ESC}[m`,
      `${ESC}[1m+++ b/${path}${ESC}[m`,
      `${ESC}[36m@@ -3,0 +2 @@${ESC}[m`,
      written(RATE),
      '',
    ].join('\n');
    const files = parseDiff(plainMoveDiff(path), true);
    assert.deepEqual(withoutMovedAway(files, coloured), files);
  });
});

describe('readColouredDiff: the size of the coloured read', () => {
  it('asks for no context lines, as the plain read does, so only the colour adds to its size', async () => {
    const asked: string[][] = [];
    const git: Git = async (_cwd, args) => {
      asked.push([...args]);
      return { code: 0, stdout: '', stderr: '' };
    };
    const from = 'a'.repeat(40);
    const to = 'b'.repeat(40);
    await readColouredDiff(git, '/clone', { from, to }, new AbortController().signal);
    const [args = []] = asked;
    assert.ok(args.includes('--unified=0'), args.join(' '));
    // An option after the range would be read as a path.
    assert.ok(args.indexOf('--unified=0') < args.indexOf(from), args.join(' '));
  });
});
