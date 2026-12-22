// The lines a change only moved, read from git's coloured diff once for the mutants step and the
// ADR list: which lines are moved, that an edited line is not, and the plain diff without them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { writtenLines } from '../../src/checks/adr-list.ts';
import { movedLines, withoutMoved } from '../../src/checks/moved-lines.ts';
import { readColouredDiff } from '../../src/checks/step-commits.ts';
import { parseDiff } from '../../src/formats/unified-diff.ts';
import type { Git } from '../../src/workspace/git.ts';
import { moved, movedAlternative, recordedDiff } from '../helpers/adr-list.ts';
import {
  colouredMoveDiff,
  EDITED,
  FRESH,
  LIMIT,
  plainMoveDiff,
  RATE,
} from '../helpers/moved-diff.ts';

const path = 'src/calc.ts';

describe('movedLines: what git colours as moved', () => {
  it('gives the file, line and text of each moved line, and none for the written one', () => {
    assert.deepEqual(movedLines(colouredMoveDiff(path, moved)), [
      { file: path, line: 2, text: RATE },
      { file: path, line: 3, text: LIMIT },
    ]);
  });

  it('counts a line in the alternate moved colour as moved too', () => {
    const diff = colouredMoveDiff(path, (text) =>
      text === RATE ? moved(text) : movedAlternative(text),
    );
    assert.deepEqual(
      movedLines(diff).map(({ line }) => line),
      [2, 3],
    );
  });

  it('finds the moved line in git’s own diff, in both forms of colouring', () => {
    const expected = [
      {
        file: 'src/a.ts',
        line: 4,
        text: '// ADR 0007 decides how the records are read at the base.',
      },
    ];
    assert.deepEqual(movedLines(recordedDiff('default')), expected);
    assert.deepEqual(movedLines(recordedDiff('wsErrorHighlightNone')), expected);
  });

  it('gives no line for a moved line the change also edits: its edit is written', () => {
    assert.deepEqual(movedLines(colouredMoveDiff(path, moved, { edited: true })), [
      { file: path, line: 2, text: RATE },
    ]);
  });

  it('gives no line for a diff with no colour at all', () => {
    assert.deepEqual(movedLines(plainMoveDiff(path)), []);
  });

  it('numbers the moved lines of each file from its own hunk headers', () => {
    const both = [
      colouredMoveDiff('src/a.ts', moved, { edited: true }),
      colouredMoveDiff('src/b.ts', moved),
    ].join('');
    assert.deepEqual(
      movedLines(both).map(({ file, line }) => `${file}:${line}`),
      ['src/a.ts:2', 'src/b.ts:2', 'src/b.ts:3'],
    );
  });

  it('splits the added lines of a diff with the ADR list’s written lines, none in both', () => {
    const diff = colouredMoveDiff(path, moved);
    const movedAt = movedLines(diff).map(({ line }) => line);
    const writtenAt = writtenLines(diff).map(({ line }) => line);
    assert.deepEqual(movedAt, [2, 3]);
    assert.deepEqual(writtenAt, [4]);
  });
});

describe('readColouredDiff: the coloured read of a range, made as the plain read is', () => {
  const from = 'a'.repeat(40);
  const to = 'b'.repeat(40);
  const signal = new AbortController().signal;

  it('asks git for the range with renames off, text forced and paths unquoted, like the plain read', async () => {
    const asked: string[][] = [];
    const coloured = colouredMoveDiff(path, moved);
    const git: Git = async (_cwd, args) => {
      asked.push([...args]);
      return { code: 0, stdout: coloured, stderr: '' };
    };
    assert.deepEqual(await readColouredDiff(git, '/clone', { from, to }, signal), {
      text: coloured,
    });
    const [args = []] = asked;
    assert.equal(asked.length, 1);
    assert.ok(args.includes('--color-moved=blocks'), args.join(' '));
    // A rename is no move: the plain read has none, so its lines and the coloured read's agree.
    assert.ok(args.includes('--no-renames'), args.join(' '));
    // A committed `-diff` attribute must not turn the file into a binary one.
    assert.ok(args.includes('--text'), args.join(' '));
    assert.ok(args.includes('--src-prefix=a/'), args.join(' '));
    assert.ok(args.includes('--dst-prefix=b/'), args.join(' '));
    assert.equal(args[args.indexOf('core.quotePath=false') - 1], '-c', args.join(' '));
    // A person's diff.relative must not narrow the read to the folder git runs in.
    assert.ok(args.includes('--no-relative'), args.join(' '));
    assert.deepEqual(args.slice(-2), [from, to]);
  });

  it('puts its own options after the diff command, where git takes them', async () => {
    const asked: string[][] = [];
    const git: Git = async (_cwd, args) => {
      asked.push([...args]);
      return { code: 0, stdout: '', stderr: '' };
    };
    await readColouredDiff(git, '/clone', { from, to }, signal);
    const [args = []] = asked;
    const command = args.indexOf('diff');
    for (const option of ['--text', '--no-renames', '--unified=0']) {
      assert.ok(command !== -1 && args.indexOf(option) > command, args.join(' '));
    }
  });
});

describe('withoutMoved: the plain diff without the lines that were only moved', () => {
  it('drops the moved lines from added and addedAt and keeps the written one', () => {
    const [file, ...more] = withoutMoved(
      parseDiff(plainMoveDiff(path), true),
      colouredMoveDiff(path, moved),
    );
    assert.deepEqual(more, []);
    assert.equal(file?.newPath, path);
    assert.deepEqual(file?.added, [FRESH]);
    assert.deepEqual(file?.addedAt, [4]);
  });

  it('leaves the removed lines as they are', () => {
    const [file] = withoutMoved(
      parseDiff(plainMoveDiff(path), true),
      colouredMoveDiff(path, moved),
    );
    assert.deepEqual(file?.removed, [RATE, LIMIT]);
    assert.deepEqual(file?.removedAt, [1, 2]);
  });

  it('keeps a moved line the change also edits: the edit is new', () => {
    const [file] = withoutMoved(
      parseDiff(plainMoveDiff(path, EDITED), true),
      colouredMoveDiff(path, moved, { edited: true }),
    );
    assert.deepEqual(file?.added, [EDITED, FRESH]);
    assert.deepEqual(file?.addedAt, [3, 4]);
  });

  it('drops a line of the file it was moved in and no line of another file at the same number', () => {
    const plain = parseDiff(
      [plainMoveDiff('src/a.ts', EDITED), plainMoveDiff('src/b.ts')].join(''),
      true,
    );
    const coloured = [
      colouredMoveDiff('src/a.ts', moved, { edited: true }),
      colouredMoveDiff('src/b.ts', moved),
    ].join('');
    assert.deepEqual(
      withoutMoved(plain, coloured).map(({ newPath, addedAt }) => [newPath, addedAt]),
      [
        ['src/a.ts', [3, 4]],
        ['src/b.ts', [4]],
      ],
    );
  });

  it('changes nothing when the coloured diff shows no moved line', () => {
    const files = parseDiff(plainMoveDiff(path), true);
    assert.deepEqual(withoutMoved(files, plainMoveDiff(path)), files);
  });
});
