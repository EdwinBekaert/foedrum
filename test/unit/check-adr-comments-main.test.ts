// The last lines of scripts/check-adr-comments.ts: which files it reads under a root and when it
// runs; and the repository itself, which holds no comment that names an ADR.

import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { exitCodeWhenMain } from '../../scripts/check-adr-comments.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const FOLDERS = ['src', 'scripts', 'test', 'defaults', 'biome-plugins'];

// The `path:line` of each line the guard printed, sorted.
const named = (out: string[]): string[] =>
  out
    .join('')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.slice(0, line.indexOf(': ')))
    .sort();

describe('node scripts/check-adr-comments.ts, its main', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('check-adr-comments-main');
    for (const folder of FOLDERS) mkdirSync(join(dir.path, folder), { recursive: true });
  });
  afterEach(() => dir.remove());

  const file = (path: string, text: string) => {
    mkdirSync(join(dir.path, dirname(path)), { recursive: true });
    writeFileSync(join(dir.path, path), text);
  };

  it('does nothing when the file is imported', () => {
    file('src/a.ts', '// A rule (ADR 1893).\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(false, dir.path, (text) => out.push(text)),
      undefined,
    );
    assert.deepEqual(out, []);
  });

  it('reads the .ts, .jsonc, .grit and shell files of the five code folders under the root, folders below them too, and names them by their path from the root', () => {
    file('src/engine/a.ts', 'const a = 1;\n// A rule (ADR 1893).\n');
    file('scripts/tools/b.sh', '# A step (ADR 1893).\n');
    file('test/unit/c.test.ts', '// A test (ADR 1893).\n');
    file('defaults/recipes/d.jsonc', '{}\n// A recipe (ADR 1893).\n');
    file('biome-plugins/e.grit', '// A plugin (ADR 1893).\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      1,
    );
    assert.deepEqual(named(out), [
      'biome-plugins/e.grit:1',
      'defaults/recipes/d.jsonc:2',
      'scripts/tools/b.sh:1',
      'src/engine/a.ts:2',
      'test/unit/c.test.ts:1',
    ]);
  });

  it('names a comment on the first line of a file by line 1', () => {
    file('defaults/recipes/d.jsonc', '// A recipe (ADR 1893).\n{}\n');
    file('scripts/tools/b.sh', '# A step (ADR 1893).\necho\n');
    file('src/engine/f.ts', '// A rule (ADR 1893).\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      1,
    );
    assert.deepEqual(named(out), [
      'defaults/recipes/d.jsonc:1',
      'scripts/tools/b.sh:1',
      'src/engine/f.ts:1',
    ]);
  });

  it('leaves out Markdown, a snapshot, a file outside the five folders and a file of another kind', () => {
    file('src/notes.md', '// ADR 1893\n');
    file('test/unit/cli.test.ts.snapshot', '// printed (ADR 1893)\n');
    file('docs/design/a.ts', '// A rule (ADR 1893).\n');
    file('CLAUDE.md', 'See ADR 1893.\n');
    file('a.ts', '// A rule (ADR 1893).\n');
    file('src/data.json', '{ "note": "// ADR 1893" }\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      0,
    );
    assert.deepEqual(out, []);
  });

  it('exits 1 for files whose comments name no ADR and whose strings do, in src/ and defaults/', () => {
    file('src/a.ts', "// Says why.\nexport const a = 'see ADR 1893';\n");
    file('defaults/a.jsonc', '// Says why.\n{ "note": "see ADR 1893" }\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      1,
    );
    assert.deepEqual(named(out), ['defaults/a.jsonc:2', 'src/a.ts:2']);
  });

  it('exits 0 for a string that names an ADR in scripts/ or test/', () => {
    file('scripts/a.ts', "export const a = 'see ADR 1893';\n");
    file('test/unit/a.test.ts', "it('a record (ADR 1893)', () => {});\n");
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      0,
    );
    assert.deepEqual(out, []);
  });

  it('reads a Markdown file under defaults/, folders below it too, and none under src/', () => {
    file('defaults/brewers/a.md', '# A brewer\nNever raise it again (ADR 1893).\n');
    file('src/notes.md', 'See ADR 1893.\n');
    const out: string[] = [];
    assert.equal(
      exitCodeWhenMain(true, dir.path, (text) => out.push(text)),
      1,
    );
    assert.deepEqual(named(out), ['defaults/brewers/a.md:2']);
  });
});

describe('this repository', () => {
  const root = join(import.meta.dirname, '..', '..');

  it('holds no comment that names an ADR in src/, scripts/, test/, defaults/ or biome-plugins/', () => {
    const out: string[] = [];
    const code = exitCodeWhenMain(true, root, (text) => out.push(text));
    // The first ten, so a failure shows where to start, not 1,100 lines.
    assert.deepEqual(named(out).slice(0, 10), []);
    assert.equal(code, 0);
  });
});

describe('the two comments of main that wrapped between "ADR" and its number', () => {
  const root = join(import.meta.dirname, '..', '..');

  // The guard under test cannot vouch for these two files until it joins wrapped lines, so the
  // test reads their text itself: "ADR" at the end of a line, the number first on the next one.
  it('leave no "ADR" at a line end with a number starting the next comment line in src/engine/decide.ts and src/engine/fold.ts', () => {
    for (const path of ['src/engine/decide.ts', 'src/engine/fold.ts']) {
      const wrapped = readFileSync(join(root, path), 'utf8').match(
        /\bADRs?[ \t]*\r?\n[ \t]*(?:\/\/|\*)?[ \t]*(?:\d{3,4}|\$\{)/g,
      );
      assert.equal(wrapped, null, path);
    }
  });
});

describe('the house rule on a code comment', () => {
  const root = join(import.meta.dirname, '..', '..');
  const read = (path: string): string => readFileSync(join(root, path), 'utf8');
  const bodyOf = (text: string): string => text.slice(text.indexOf('\n---\n', 4) + 5).trim();

  it('says a comment names no ADR, and no longer allows one record', () => {
    const body = bodyOf(read('.foedrum/house-yeast/comment-says-why-once.md'));
    assert.match(body, /\bno ADR\b|never names? an ADR/i);
    assert.doesNotMatch(body, /at most one record/);
    assert.match(body, /design page/);
  });

  it('is regenerated into the session rule file .claude/rules/house-yeast/jsonc-ts.md, which no longer allows one record', () => {
    const body = bodyOf(read('.foedrum/house-yeast/comment-says-why-once.md'));
    const session = read('.claude/rules/house-yeast/jsonc-ts.md');
    assert.doesNotMatch(session, /at most one record/);
    assert.ok(session.includes(body));
  });
});

describe('the default Cellarman, on a comment in code', () => {
  const root = join(import.meta.dirname, '..', '..');

  it('asks for no pointer to the record that decides a comment, as the house rule says', () => {
    const prompt = readFileSync(join(root, 'defaults/brewers/cellarman.md'), 'utf8');
    const line = prompt.split('\n').find((part) => part.startsWith('- **A comment says why'));
    assert.ok(line !== undefined, 'the prompt has no line on what a comment says');
    assert.doesNotMatch(line, /pointer to the record/);
    assert.match(line, /\bADR\b/);
    assert.match(line, /design page/);
  });

  it('is at a version past 39, the one before its prompt stopped asking for a record in a comment', () => {
    const prompt = readFileSync(join(root, 'defaults/brewers/cellarman.md'), 'utf8');
    const version = /"version":\s*(\d+)/.exec(prompt)?.[1];
    assert.ok(Number(version) > 39, String(version));
  });
});

describe('every default brewer prompt, on a comment in code', () => {
  const root = join(import.meta.dirname, '..', '..');
  const commentLine = (name: string): string | undefined =>
    readFileSync(join(root, 'defaults/brewers', name), 'utf8')
      .split('\n')
      .find((part) => part.startsWith('- **A comment says why'));

  it('asks for no pointer to the record that decides a comment, in the Cellarman and the Nipper alike', () => {
    for (const name of ['cellarman.md', 'nipper.md']) {
      const line = commentLine(name);
      assert.ok(line !== undefined, `${name} has no line on what a comment says`);
      assert.doesNotMatch(line, /pointer to the record/, name);
      assert.match(line, /\bADR\b/, name);
      assert.match(line, /design page/, name);
    }
  });

  it('has no brewer prompt that still asks for one pointer to the record in a comment', () => {
    const stale = readdirSync(join(root, 'defaults/brewers'))
      .filter((name) => name.endsWith('.md'))
      .filter((name) => /at most one pointer to the record/.test(commentLine(name) ?? ''));
    assert.deepEqual(stale, []);
  });

  it('has the Nipper at a version past 1, the one before its prompt stopped asking for a record in a comment', () => {
    const prompt = readFileSync(join(root, 'defaults/brewers/nipper.md'), 'utf8');
    const version = /"version":\s*(\d+)/.exec(prompt)?.[1];
    assert.ok(Number(version) > 1, String(version));
  });
});
