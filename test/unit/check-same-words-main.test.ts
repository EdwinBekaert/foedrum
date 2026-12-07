// The last lines of scripts/check-same-words.ts: the pages git lists, the text git shows at the base
// commit and the text in the working folder, with git answered by a fake.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { exitCodeWhenMain } from '../../scripts/check-same-words.ts';
import type { Git } from '../../src/workspace/git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const base = 'c'.repeat(40);

describe('node scripts/check-same-words.ts, its main', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('check-same-words-main');
    mkdirSync(join(dir.path, 'docs', 'design'), { recursive: true });
  });
  afterEach(() => dir.remove());

  const page = (name: string, text: string) =>
    writeFileSync(join(dir.path, 'docs', 'design', name), text);

  // Answers `git ls-files` with the listed paths and `git show <base>:<path>` with `shown`.
  const fakeGit =
    (listed: string[], shown: Record<string, string>, calls: string[][] = []): Git =>
    async (_cwd, args) => {
      calls.push([...args]);
      if (args[0] === 'ls-files') {
        return { code: 0, stdout: listed.map((path) => `${path}\0`).join(''), stderr: '' };
      }
      const text = shown[args[1] ?? ''];
      return text === undefined
        ? { code: 128, stdout: '', stderr: 'fatal: path does not exist\n' }
        : { code: 0, stdout: text, stderr: '' };
    };

  it('does nothing when the file is imported', async () => {
    const calls: string[][] = [];
    const out: string[] = [];
    const code = await exitCodeWhenMain(false, [base], {
      git: fakeGit([], {}, calls),
      root: dir.path,
      out: (text) => out.push(text),
    });
    assert.equal(code, undefined);
    assert.deepEqual({ calls, out }, { calls: [], out: [] });
  });

  it('exits 0 when every Markdown page keeps its words, asking git for those at the base', async () => {
    page('a.md', 'One.\nTwo.\n');
    page('b.md', 'Three.\n');
    const calls: string[][] = [];
    const out: string[] = [];
    const code = await exitCodeWhenMain(true, [base], {
      git: fakeGit(
        ['docs/design/a.md', 'docs/design/b.md', 'docs/design/notes.txt'],
        { [`${base}:docs/design/a.md`]: 'One. Two.\n', [`${base}:docs/design/b.md`]: 'Three.\n' },
        calls,
      ),
      root: dir.path,
      out: (text) => out.push(text),
    });
    assert.equal(code, 0);
    assert.deepEqual(out, []);
    assert.deepEqual(calls, [
      ['ls-files', '-z', '--', 'docs/design'],
      ['show', `${base}:docs/design/a.md`],
      ['show', `${base}:docs/design/b.md`],
    ]);
  });

  it('exits 1 naming the page whose words changed, and no other', async () => {
    page('a.md', 'One.\nTwo.\n');
    page('b.md', 'Four.\n');
    const out: string[] = [];
    const code = await exitCodeWhenMain(true, [base], {
      git: fakeGit(['docs/design/a.md', 'docs/design/b.md'], {
        [`${base}:docs/design/a.md`]: 'One. Two.\n',
        [`${base}:docs/design/b.md`]: 'Three.\n',
      }),
      root: dir.path,
      out: (text) => out.push(text),
    });
    assert.equal(code, 1);
    assert.match(out.join(''), /^docs\/design\/b\.md: /);
    assert.doesNotMatch(out.join(''), /a\.md/);
  });

  it('keeps exit 1 for a page whose words changed before a page that kept them', async () => {
    page('a.md', 'Four.\n');
    page('b.md', 'Three.\n');
    const code = await exitCodeWhenMain(true, [base], {
      git: fakeGit(['docs/design/a.md', 'docs/design/b.md'], {
        [`${base}:docs/design/a.md`]: 'One.\n',
        [`${base}:docs/design/b.md`]: 'Three.\n',
      }),
      root: dir.path,
      out: () => undefined,
    });
    assert.equal(code, 1);
  });

  it('throws with what git said when it cannot show a page at the base', async () => {
    page('a.md', 'One.\n');
    await assert.rejects(
      exitCodeWhenMain(true, [base], {
        git: fakeGit(['docs/design/a.md'], {}),
        root: dir.path,
        out: () => undefined,
      }),
      /git show failed: fatal: path does not exist/,
    );
  });

  it('throws the usage line before it asks git anything, for no base', async () => {
    const calls: string[][] = [];
    await assert.rejects(
      exitCodeWhenMain(true, [], {
        git: fakeGit([], {}, calls),
        root: dir.path,
        out: () => undefined,
      }),
      /usage/,
    );
    assert.deepEqual(calls, []);
  });
});
