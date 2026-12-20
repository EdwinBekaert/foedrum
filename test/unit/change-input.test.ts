// The change input's file list and its whole-file cut, on git's answers given directly.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createHouseYeastReads } from '../../src/brewers/attempt-house-yeast.ts';
import { changeInput, MAX_CHANGE_INPUT_BYTES } from '../../src/brewers/attempt-rounds.ts';
import { createCloneReads } from '../../src/brewers/clone-reads.ts';

const since = 'a'.repeat(40);

const patch = (path: string, line: string) => `diff --git a/${path} b/${path}\n+${line}\n`;

/** The change input of the diff's `parts` and the name status `fields`, both answered whole. */
const textOf = (parts: readonly string[], fields: readonly string[]): string =>
  changeInput(
    since,
    'f00dfee A commit\n',
    { stdout: parts.join(''), cut: false },
    { stdout: fields.map((field) => `${field}\0`).join(''), cut: false },
    [],
  ).text;

describe('the house-yeast read of the files a change touches', () => {
  it('fails, rather than pick rules from part of them, when git is stopped listing them', async () => {
    const reads = createCloneReads({
      git: async () => ({
        code: null,
        stdout: 'M\0src/a.ts\0',
        stderr: 'git output passed its limit',
        killed: 'too-much-output',
      }),
      clone: () => '/clones/acme/api',
    });
    const { houseYeastFor } = createHouseYeastReads(reads);
    await assert.rejects(
      houseYeastFor('acme/api', since, 'b'.repeat(40), [], { files: [], keptIn: () => 'repo' }),
      /the house-yeast rules of acme\/api were not read: git was stopped listing the files/,
    );
  });
});

describe('the change input', () => {
  it("counts both parts of a file whose type changed as that file's", () => {
    const gone = patch('link', 'the old file');
    const made = patch('link', 'the new symlink');
    const next = patch('next.ts', 'x');
    const text = textOf([gone, made, next], ['T', 'link', 'M', 'next.ts']);
    assert.ok(text.includes(`- link: ${gone.length + made.length} bytes\n`), text);
    assert.ok(text.includes(`- next.ts: ${next.length} bytes\n`), text);
  });

  it('shows neither part of a file whose type changed when both do not fit', () => {
    const gone = patch('link', 'the old file');
    const made = patch('link', 'x'.repeat(MAX_CHANGE_INPUT_BYTES));
    const text = textOf([gone, made], ['T', 'link']);
    assert.ok(!text.includes('the old file'), 'the first part is shown alone');
  });

  it('starts a part only after a line feed, not after another line separator', () => {
    const only = patch('a.ts', 'const s = "\u2028diff --git a/b b/b";');
    const text = textOf([only], ['M', 'a.ts']);
    assert.ok(text.includes(`- a.ts: ${Buffer.byteLength(only, 'utf8')} bytes\n`), text);
  });

  it('keeps a name with any line break on one line of the list', () => {
    const text = textOf([patch('a.ts', 'x')], ['M', 'a\r\u2028\u2029b.ts']);
    assert.match(text, /\n- a {3}b\.ts: \d+ bytes\n/);
  });

  it('shows a change that fills the limit whole, and leaves out one a byte longer', () => {
    const given = (length: number) => textOf([patch('a.ts', 'x'.repeat(length))], ['M', 'a.ts']);
    const around = 200_000;
    const fill = MAX_CHANGE_INPUT_BYTES - given(around).length + around;
    const full = given(fill);
    assert.equal(full.length, MAX_CHANGE_INPUT_BYTES);
    assert.ok(full.includes('x'.repeat(fill)), 'the diff that fits is not shown');
    assert.doesNotMatch(full, /not shown/);
    const over = given(fill + 1);
    assert.match(over, /not shown/);
    assert.ok(!over.includes('xx'), 'the diff that does not fit is shown');
  });

  it('lists no file and no file as left out for a range that changes none', () => {
    assert.equal(
      textOf([], []),
      `The commits after ${since}, up to HEAD:\nf00dfee A commit\n\nTheir diff:\n`,
    );
  });
});
