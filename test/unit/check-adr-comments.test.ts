// scripts/check-adr-comments.ts without a process: the files' paths and texts are injected. A
// comment that names an ADR is refused, in each kind of file the guard reads (adrCommentLines reads
// comments only). run refuses more: a string, a template or a regular expression of src/ that names
// one, and any line of a defaults/ file, Markdown included. A string of scripts/ or test/ and a
// Markdown file elsewhere pass.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adrCommentLines, run } from '../../scripts/check-adr-comments.ts';

const lines = (...parts: string[]): string => `${parts.join('\n')}\n`;

describe('adrCommentLines in a .ts file', () => {
  it('names the line of a line comment that names an ADR', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('const a = 1;', '// Opens an issue when due (ADR 1893).')),
      [2],
    );
  });

  it('names the line of a comment after code on the same line', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('const a = 1; // see ADR 1193')), [1]);
  });

  it('names the line inside a block comment that holds the ADR, not the first line of the block', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('/**', ' * Does one thing.', ' * It follows ADR 1856.', ' */', 'export const a = 1;'),
      ),
      [3],
    );
  });

  it('names a block comment of one line', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('/* ADR 0299 */ const a = 1;')), [1]);
  });

  it('names a number with a letter after it, and a number that starts with a zero', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('// the fold (ADR 1308a)', '// the rest (ADR 0299)')),
      [1, 2],
    );
  });

  it('names a line once when it names several ADRs', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('// ADR 0097, ADR 0139, ADR 1192g')), [1]);
  });

  it('names each line of a run of comment lines that names one', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('// First (ADR 0299).', '// Nothing here.', '// Third (ADR 0300).'),
      ),
      [1, 3],
    );
  });

  it('names the line of "ADR" when a line comment wraps between "ADR" and its number', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines(
          'const a = 1;',
          '  // Plans again in the same step (ADR',
          '  // 0286).',
          'const b = 2;',
        ),
      ),
      [2],
    );
  });

  it('names the line of "ADR" when a block comment wraps between "ADR" and its number', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('/**', ' * It follows ADR', ' * 1856.', ' */', 'export const a = 1;'),
      ),
      [2],
    );
  });

  it('names a wrapped ADR beside a one-line ADR in the same run of comment lines', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('// First (ADR', '// 0299) and more.', '// Third (ADR 0300).'),
      ),
      [1, 3],
    );
  });

  it('names a wrapped ADR whose number is followed by a letter or starts with a zero', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('// the fold (ADR', '// 1308a) and', '// the rest (ADR', '// 0299)'),
      ),
      [1, 3],
    );
  });

  it('names a wrapped ADR in a test file by the same rule', () => {
    assert.deepEqual(
      adrCommentLines(
        'test/unit/a.test.ts',
        lines('// npm run demo (ADR', '// 0097)', 'const a = 1;'),
      ),
      [1],
    );
  });

  it('passes a comment that ends a line with ADR and goes on with a word, not a number', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('// The design page owns the rule, not an ADR', '// that a reader must open.'),
      ),
      [],
    );
  });

  it('passes a comment that ends with ADR when the next line is code that holds a number', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('// not an ADR', 'const a = 1893;')), []);
  });

  it('passes a comment that ends with ADR when a blank line parts it from a comment that starts with a number', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('// not an ADR', '', '// 1893 is just a year.')),
      [],
    );
  });

  it('passes a comment that ends with ADR when code parts it from a comment that starts with a number', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('// not an ADR', 'const a = 1;', '// 1893 is just a year.'),
      ),
      [],
    );
  });

  it('passes a wrapped comment whose number after ADR has fewer than three digits', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('// ADR', '// 12 of the batch')), []);
  });

  it('finds the comment after a string that holds two slashes', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines("const u = 'https://example.test'; // ADR 1893")),
      [1],
    );
  });

  it('names nothing in a test file with no ADR in a comment', () => {
    assert.deepEqual(
      adrCommentLines(
        'test/unit/a.test.ts',
        lines('// What this test pins.', "it('works', () => {});"),
      ),
      [],
    );
  });

  it('names a comment in a test file by the same rule', () => {
    assert.deepEqual(
      adrCommentLines('test/unit/a.test.ts', lines('// npm run demo (ADR 0097)', 'const a = 1;')),
      [1],
    );
  });

  it('passes a comment that says ADR with no number', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('// The design page owns the rule, not an ADR.')),
      [],
    );
  });

  it('passes a string literal that names an ADR', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines(
          "const a = 'two records, see ADR 1893';",
          'const b = "the rule of ADR 1893";',
          'const c = `ADR ${1893}`;',
        ),
      ),
      [],
    );
  });

  it('passes a string that holds two slashes before an ADR', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('const a = "// ADR 1893";', "const b = '/* ADR 1893 */';")),
      [],
    );
  });

  it('passes a template literal that spans lines and writes a comment naming an ADR', () => {
    assert.deepEqual(
      adrCommentLines(
        'src/a.ts',
        lines('const a = `', '// the setup of the script (ADR 0224).', '`;'),
      ),
      [],
    );
  });

  it('passes a test title that names an ADR', () => {
    assert.deepEqual(
      adrCommentLines('test/unit/a.test.ts', lines("describe('a record (ADR 1455)', () => {});")),
      [],
    );
  });

  it('passes a regular expression that matches an ADR', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('const a = /ADR 1893/.test(text);')), []);
  });

  it('passes a string after an escaped quote that holds a comment sign and an ADR', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('const a = "say \\"hi\\" // ADR 1893";')),
      [],
    );
  });
});

describe('adrCommentLines in a .jsonc file', () => {
  it('names the line of a line comment that names ADRs', () => {
    assert.deepEqual(
      adrCommentLines(
        'defaults/models.jsonc',
        lines('// What the levels are for (ADR 0153, ADR 0397).', '{}'),
      ),
      [1],
    );
  });

  it('names a comment after a value on the same line', () => {
    assert.deepEqual(
      adrCommentLines(
        'defaults/recipes/a.jsonc',
        lines(
          '{',
          '  "schedules": [{ "recipe": "repitch", "every": "28d" }], // opened when due (ADR 1893)',
          '}',
        ),
      ),
      [2],
    );
  });

  it('names a block comment line', () => {
    assert.deepEqual(
      adrCommentLines('foedrum.jsonc', lines('{', '  /* the cap', '     (ADR 0023) */', '}')),
      [3],
    );
  });

  it('names the line of "ADR" when a line comment wraps between "ADR" and its number', () => {
    assert.deepEqual(
      adrCommentLines(
        'defaults/models.jsonc',
        lines('{', '  // What the levels are for (ADR', '  // 0153).', '}'),
      ),
      [2],
    );
  });

  it('names the line of "ADR" when a block comment wraps between "ADR" and its number', () => {
    assert.deepEqual(
      adrCommentLines('foedrum.jsonc', lines('{', '  /* the cap (ADR', '     0023) */', '}')),
      [2],
    );
  });

  it('passes a string value that names an ADR', () => {
    assert.deepEqual(
      adrCommentLines(
        'foedrum.jsonc',
        lines('{ "note": "see ADR 1893", "url": "https://x.test" }'),
      ),
      [],
    );
  });

  it('passes a string value that holds a comment sign and an ADR', () => {
    assert.deepEqual(
      adrCommentLines(
        'foedrum.jsonc',
        lines('{ "note": "// ADR 1893", "other": "a \\" // ADR 1893" }'),
      ),
      [],
    );
  });
});

describe('adrCommentLines in a .grit file', () => {
  it('names the line of a comment that names an ADR', () => {
    assert.deepEqual(
      adrCommentLines(
        'biome-plugins/errno-cast.grit',
        lines(
          '// A cast to NodeJS.ErrnoException assumes a code it may lack (ADR 0299).',
          'language js',
        ),
      ),
      [1],
    );
  });

  it('names the line of "ADR" when a comment wraps between "ADR" and its number', () => {
    assert.deepEqual(
      adrCommentLines(
        'biome-plugins/errno-cast.grit',
        lines('// A cast assumes a code it may lack (ADR', '// 0299).', 'language js'),
      ),
      [1],
    );
  });

  it('passes a file whose comments name no ADR', () => {
    assert.deepEqual(
      adrCommentLines(
        'biome-plugins/errno-cast.grit',
        lines('// A cast to NodeJS.ErrnoException assumes a code it may lack.', 'language js'),
      ),
      [],
    );
  });
});

describe('adrCommentLines in a shell file', () => {
  it('names the line of a # comment that names an ADR', () => {
    assert.deepEqual(
      adrCommentLines('scripts/a.sh', lines('#!/bin/sh', '# Runs the check (ADR 1893).', 'true')),
      [2],
    );
  });

  it('names the line of "ADR" when a # comment wraps between "ADR" and its number', () => {
    assert.deepEqual(
      adrCommentLines(
        'scripts/a.sh',
        lines('#!/bin/sh', '# Runs the check (ADR', '# 1893).', 'true'),
      ),
      [2],
    );
  });

  it('passes a # comment that ends with ADR when the next comment line starts with a word', () => {
    assert.deepEqual(
      adrCommentLines('scripts/a.sh', lines('# Not an ADR', '# that anyone reads.', 'true')),
      [],
    );
  });

  it('names a # comment after a command', () => {
    assert.deepEqual(adrCommentLines('scripts/a.sh', lines('true # ADR 1893')), [1]);
  });

  it('passes a quoted string that names an ADR, with or without a # in it', () => {
    assert.deepEqual(
      adrCommentLines(
        'scripts/a.sh',
        lines('echo "ADR 1893"', 'echo "# ADR 1893"', "echo '# ADR 1893'"),
      ),
      [],
    );
  });
});

describe('adrCommentLines in a file that is not a source file of the guard', () => {
  it('passes a Markdown file that names an ADR, whatever the line starts with', () => {
    assert.deepEqual(
      adrCommentLines(
        'docs/design/a.md',
        lines('// ADR 1893 owns this.', '# ADR 1893', '* [ADR 1893](../adr/1893-a.md)'),
      ),
      [],
    );
  });

  it('passes a snapshot that holds a comment naming an ADR', () => {
    assert.deepEqual(
      adrCommentLines('test/unit/cli.test.ts.snapshot', lines('// printed output (ADR 1893)')),
      [],
    );
  });
});

describe('node scripts/check-adr-comments.ts', () => {
  const runWith = (files: Record<string, string>) => {
    const out: string[] = [];
    const code = run({
      list: () => Object.keys(files),
      read: (path) => files[path] ?? assert.fail(`${path} was not given`),
      out: (text) => out.push(text),
    });
    return { code, out: out.join('') };
  };

  it('exits 1 naming the file and the line of a comment that names ADR 1893', () => {
    const { code, out } = runWith({
      'src/a.ts': lines('const a = 1;', '// Opens issues (ADR 1893).'),
    });
    assert.equal(code, 1);
    assert.match(out, /^src\/a\.ts:2: [^\n]+\n$/);
  });

  it('names each comment in each file, one line of output per comment line', () => {
    const { code, out } = runWith({
      'src/b.ts': lines('// First (ADR 0299).'),
      'scripts/a.ts': lines(
        'const a = 1;',
        '// Second (ADR 0300).',
        'const b = 2;',
        '// Third (ADR 0301).',
      ),
      'src/clean.ts': lines('// Says why.'),
    });
    assert.equal(code, 1);
    const named = out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.slice(0, line.indexOf(': ')))
      .sort();
    assert.deepEqual(named, ['scripts/a.ts:2', 'scripts/a.ts:4', 'src/b.ts:1']);
    assert.ok(out.endsWith('\n'));
  });

  it('exits 1 for a .jsonc, a .grit and a shell file, each by its own kind of comment', () => {
    const { code, out } = runWith({
      'defaults/models.jsonc': lines('// Levels (ADR 0153).', '{}'),
      'biome-plugins/a.grit': lines('// A cast (ADR 0299).'),
      'scripts/a.sh': lines('# A step (ADR 1893).'),
    });
    assert.equal(code, 1);
    const named = out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.slice(0, line.indexOf(': ')))
      .sort();
    assert.deepEqual(named, [
      'biome-plugins/a.grit:1',
      'defaults/models.jsonc:1',
      'scripts/a.sh:1',
    ]);
  });

  it('exits 1 naming the line of "ADR" for a comment that wraps between "ADR" and its number', () => {
    const { code, out } = runWith({
      'src/a.ts': lines('const a = 1;', '// Plans again (ADR', '// 0286).'),
    });
    assert.equal(code, 1);
    assert.match(out, /^src\/a\.ts:2: [^\n]+\n$/);
  });

  it('exits 0 and prints nothing when no comment names an ADR', () => {
    assert.deepEqual(
      runWith({
        'src/a.ts': lines('// Says why the code does this.', 'export const a = 1;'),
        'defaults/a.jsonc': lines('// Says why.', '{}'),
      }),
      { code: 0, out: '' },
    );
  });

  it('exits 0 and prints nothing for a test title that names an ADR in test/', () => {
    assert.deepEqual(
      runWith({ 'test/unit/a.test.ts': lines("it('a record (ADR 1455)', () => {});") }),
      { code: 0, out: '' },
    );
  });

  it('exits 0 and prints nothing for a string that names an ADR in scripts/', () => {
    assert.deepEqual(runWith({ 'scripts/a.ts': lines("export const a = 'see ADR 1893';") }), {
      code: 0,
      out: '',
    });
  });

  it('exits 1 naming a string of src/ and a line of a Markdown file of defaults/ that name an ADR, and says to give the why in plain words', () => {
    const { code, out } = runWith({
      'src/a.ts': lines('const a = 1;', "export const text = 'see ADR 1893';"),
      'defaults/brewers/b.md': lines('# A brewer', 'Never raise it again (ADR 1893).'),
    });
    assert.equal(code, 1);
    const printed = out.split('\n').filter((line) => line !== '');
    assert.deepEqual(printed.map((line) => line.slice(0, line.indexOf(': '))).sort(), [
      'defaults/brewers/b.md:2',
      'src/a.ts:2',
    ]);
    for (const line of printed) assert.match(line, /plain words/, line);
  });

  it('exits 1 for a double-quoted string, a template and a regular expression of src/ that name an ADR, each on its own line', () => {
    const { code, out } = runWith({
      'src/a.ts': lines(
        'const a = 1;',
        'const b = "the rule of ADR 1893";',
        'const c = `ADR 1893 for ${a}`;',
        'const d = /ADR 1893/.test(text);',
        'const e = 2;',
      ),
    });
    assert.equal(code, 1);
    const named = out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.slice(0, line.indexOf(': ')))
      .sort();
    assert.deepEqual(named, ['src/a.ts:2', 'src/a.ts:3', 'src/a.ts:4']);
  });

  it('exits 1 for a string value of a .jsonc file of defaults/ that names an ADR', () => {
    const { code, out } = runWith({
      'defaults/a.jsonc': lines('// Says why.', '{ "note": "see ADR 1893" }'),
    });
    assert.equal(code, 1);
    assert.match(out, /^defaults\/a\.jsonc:2: [^\n]*plain words[^\n]*\n$/);
  });

  it('exits 1 for each line of a Markdown file of defaults/ that names an ADR, whatever the line starts with', () => {
    const { code, out } = runWith({
      'defaults/lenses/diff/a.md': lines(
        '// ADR 1893 owns this.',
        'Fine.',
        '# ADR 1893',
        '* ADR-1893',
      ),
    });
    assert.equal(code, 1);
    const named = out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.slice(0, line.indexOf(': ')));
    assert.deepEqual(named, [
      'defaults/lenses/diff/a.md:1',
      'defaults/lenses/diff/a.md:3',
      'defaults/lenses/diff/a.md:4',
    ]);
  });

  it('exits 0 and prints nothing for a string of src/ and a Markdown file of defaults/ that name no ADR', () => {
    assert.deepEqual(
      runWith({
        'src/a.ts': lines("export const a = 'say why in plain words';", 'const n = 12;'),
        'defaults/brewers/b.md': lines('# A brewer', 'Never raise it again, since it was said.'),
        'defaults/a.jsonc': lines('{ "note": "a number like 1893 is no record" }'),
      }),
      { code: 0, out: '' },
    );
  });

  it('exits 0 and prints nothing for a Markdown file that names an ADR', () => {
    assert.deepEqual(
      runWith({
        'docs/design/a.md': lines('// ADR 1893 owns this.', '# ADR 1893'),
        'src/notes.md': lines('// ADR 1893'),
        'CLAUDE.md': lines('See ADR 1893.'),
      }),
      { code: 0, out: '' },
    );
  });
});
