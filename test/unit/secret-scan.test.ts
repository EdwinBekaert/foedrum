// The secret scan's matching and its exit codes, with file reading and the commit lookup
// injected. The git command of the commit lookup is tested in secret-scan-commit.test.ts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { findSecrets, type IsCommit, run } from '../../scripts/secret-scan.ts';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

// Synthetic secrets, built at run time so the source never holds a token-shaped string.
const githubToken = `ghp${'_'}${'a1B2'.repeat(9)}`;
const fineGrainedToken = `github${'_pat_'}${'a1B2'.repeat(15)}`;
const npmToken = `npm${'_'}${'a1B2'.repeat(9)}`;
const apiKey = `sk${'-'}${'a1B2'.repeat(10)}`;
const awsKeyId = `AKIA${'A1B2'.repeat(4)}`;
const privateKey = `-----BEGIN ${'RSA PRIVATE'} KEY-----`;
const base64Secret = `${'Zm9vYmFy'.repeat(4)}QUJDRA12`;
const fortyHex = `${'c0ffee'.repeat(6)}beef`;

// The credential words and a value, built at run time: this file's own lines are scanned as any
// other's, and a word before a colon or an equals sign would read as an assignment.
const passwordWord = ['pass', 'word'].join('');
const tokenWord = ['to', 'ken'].join('');
const secretWord = ['sec', 'ret'].join('');
const credential = ['Xk9mP2', 'qR7vLw'].join('');
// A value without a digit: only its quotes make it read as a value.
const quotedValue = ['Xkm', 'PqRvLw'].join('');

const noCommits: IsCommit = () => false;
const allCommits: IsCommit = () => true;

describe('findSecrets', () => {
  it('reports a GitHub token with its line number', () => {
    const found = findSecrets(`## Review\n\nposted with ${githubToken} by mistake\n`, noCommits);
    assert.equal(found.length, 1);
    assert.equal(found[0]?.line, 3);
  });

  for (const [name, text] of [
    ['a fine-grained GitHub token', fineGrainedToken],
    ['an npm token', npmToken],
    ['an API key starting with sk-', apiKey],
    ['an AWS access key id', awsKeyId],
    ['a private key header', privateKey],
    ['an npm _authToken setting', '//registry.npmjs.org/:_authToken=abc123'],
    ['a password assignment', 'password=hunter2'],
    ['a token assignment', 'token=abc123'],
    ['a long base64 string', base64Secret],
    ['a 64-character hexadecimal string', 'ab12'.repeat(16)],
  ]) {
    it(`reports ${name}`, () => {
      assert.equal(findSecrets(`line one\n${text}\n`, noCommits).length, 1);
    });
  }

  it('skips a 40-character hexadecimal string that is a commit in this repository', () => {
    const asked: string[] = [];
    const isCommit: IsCommit = (sha) => {
      asked.push(sha);
      return true;
    };
    assert.deepEqual(findSecrets(`Base \`${fortyHex}\`\n`, isCommit), []);
    assert.deepEqual(asked, [fortyHex]);
  });

  it('reports a 40-character hexadecimal string that is not a commit', () => {
    assert.equal(findSecrets(`value ${fortyHex}\n`, noCommits).length, 1);
  });

  it('reports a long hexadecimal string that is not 40 characters, even if git knows it', () => {
    assert.equal(findSecrets(`value ${'ab12'.repeat(16)}\n`, allCommits).length, 1);
  });

  it('reports nothing in an ordinary summary', () => {
    const summary = [
      '## Review: `23-review-skill` @ `eba9fe7`',
      '| 1 | correctness | major | `.claude/skills/brew-review/SKILL.md:45` | Commits fall through | fixed in `e2163c4` |',
      'Run `npm run check`, then `gh pr comment 31 --body-file "<bundle>/summary.md"`.',
      'A tokenizer splits the token; a password field is masked.',
    ].join('\n');
    assert.deepEqual(findSecrets(summary, noCommits), []);
  });

  it('never repeats the whole secret in its report', () => {
    const [match] = findSecrets(githubToken, noCommits);
    assert.ok(match);
    assert.ok(!match.excerpt.includes(githubToken));
  });

  it('tolerates CRLF line endings', () => {
    assert.equal(findSecrets(`one\r\ntwo\r\n${githubToken}\r\n`, noCommits)[0]?.line, 3);
  });
});

describe('findSecrets: the credential-assignment rule reads values, not prose (issue #1742)', () => {
  const kindsOf = (text: string): string[] =>
    findSecrets(`${text}\n`, noCommits).map(({ kind }) => kind);

  // A prose line first, then a real assignment: only the assignment may be reported.
  const linesAfter = (prose: string): number[] =>
    findSecrets(`${prose}\n${passwordWord}=${credential}\n`, noCommits).map(({ line }) => line);

  it('reports a password after an equals sign', () => {
    assert.deepEqual(kindsOf(`${passwordWord}=${credential}`), ['credential assignment']);
  });

  it('reports a bare value to the next space, past its last digit', () => {
    const assignment = `${passwordWord}=${credential}`;
    const [match] = findSecrets(`${assignment} and more\n`, noCommits);
    assert.equal(match?.excerpt, `${assignment.slice(0, 4)}… (${assignment.length} characters)`);
  });

  it('reports a token in a YAML line with a quoted value', () => {
    assert.deepEqual(kindsOf(`${tokenWord}: "${credential}"`), ['credential assignment']);
  });

  it('reports a token in a JSON line with a quoted value', () => {
    assert.deepEqual(kindsOf(`{"${tokenWord}": "${credential}"}`), ['credential assignment']);
  });

  it('reports a double-quoted value that holds no digit', () => {
    assert.deepEqual(kindsOf(`${tokenWord}: "${quotedValue}"`), ['credential assignment']);
  });

  it('reports a single-quoted value that holds no digit', () => {
    assert.deepEqual(kindsOf(`${tokenWord}: '${quotedValue}'`), ['credential assignment']);
  });

  it('reports a secret in an env-file line', () => {
    assert.deepEqual(kindsOf(`${secretWord.toUpperCase()}=${credential}`), [
      'credential assignment',
    ]);
  });

  it('reports a connection string with a password', () => {
    const connection = `host=db.example.com;user=app;${passwordWord}=${credential};`;
    assert.deepEqual(kindsOf(connection), ['credential assignment']);
  });

  it('reports nothing for a code comment that says an issue holds a secret, then lists the answers', () => {
    const comment = `// The issue holds what looks like a ${secretWord}: the list of answers follows.`;
    assert.deepEqual(linesAfter(comment), [2]);
  });

  it('reports nothing for a design page heading that asks whether a hit is a secret', () => {
    const heading = `### Is this hit a ${secretWord}: a real key or a false alarm?`;
    assert.deepEqual(linesAfter(heading), [2]);
  });

  it('reports nothing for the Secret leakage row of the security page', () => {
    const page = readFileSync(
      join(FOEDRUM_DEFAULTS, '..', 'docs', 'design', 'security.md'),
      'utf8',
    );
    const row = page.split(/\r?\n/).find((line) => line.startsWith('| Secret leakage |'));
    assert.ok(row !== undefined, 'the security page has no Secret leakage row');
    assert.deepEqual(findSecrets(row, noCommits), []);
  });

  it('reports nothing for the Secret leakage row as it stood before the change', () => {
    const row =
      `| Secret leakage | Minimal environment per brewer; Foedrum holds no GitHub ${tokenWord}: ` +
      `\`gh\` and git run without the ${tokenWord} variables and answer from \`gh\`'s login in the OS keyring |`;
    assert.deepEqual(linesAfter(row), [2]);
  });

  for (const [name, quote] of [
    ['double', '"'],
    ['single', "'"],
  ] as const) {
    it(`reports nothing for a ${name}-quoted phrase with spaces after a credential word`, () => {
      const phrase = `${quote}change it every ninety days${quote}`;
      assert.deepEqual(linesAfter(`${secretWord}: ${phrase}`), [2]);
    });
  }

  for (const word of ['`gh`', '`environment`']) {
    it(`reports nothing for the word ${word} in backticks after the colon`, () => {
      assert.deepEqual(linesAfter(`Foedrum holds no GitHub ${tokenWord}: ${word} answers.`), [2]);
    });
  }

  for (const sentence of [
    'change it every ninety days, and never share it.',
    'everything below is explained in the design page.',
  ]) {
    it(`reports nothing for an English sentence after the colon: ${sentence}`, () => {
      assert.deepEqual(linesAfter(`A ${passwordWord}: ${sentence}`), [2]);
    });
  }
});

describe('run', () => {
  const runWith = async (args: string[], files: Record<string, string>, isCommit = noCommits) => {
    const out: string[] = [];
    const err: string[] = [];
    const read: string[] = [];
    const readFile = (file: string): string => {
      read.push(file);
      const text = files[file];
      if (text === undefined) throw new Error(`ENOENT: no such file, open '${file}'`);
      return text;
    };
    const status = await run(args, {
      readFile,
      commits: async (shas) => new Set(shas.filter(isCommit)),
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    });
    return { status, out: out.join(''), err: err.join(''), read };
  };

  it('exits 0 silently for a summary without secrets, reading the named file', async () => {
    const result = await runWith(['summary.md'], { 'summary.md': '## Review\n\nAll good.\n' });
    assert.deepEqual(result, { status: 0, out: '', err: '', read: ['summary.md'] });
  });

  it('exits 0 when the only long hex string is a commit of this repository', async () => {
    const result = await runWith(
      ['summary.md'],
      { 'summary.md': `Base \`${fortyHex}\`\n` },
      allCommits,
    );
    assert.equal(result.status, 0);
    assert.equal(result.out, '');
  });

  it('exits 1 for a long hex string that is not a commit of this repository', async () => {
    const result = await runWith(
      ['summary.md'],
      { 'summary.md': `Base \`${fortyHex}\`\n` },
      noCommits,
    );
    assert.equal(result.status, 1);
    assert.match(result.out, /^line 1: long hexadecimal string/);
  });

  it('exits 1 and prints one line per secret, naming its line without the secret', async () => {
    const result = await runWith(['summary.md'], {
      'summary.md': `fine\n${githubToken}\n${apiKey}\n`,
    });
    assert.equal(result.status, 1);
    assert.deepEqual(result.out.split('\n'), [
      'line 2: GitHub token ghp_… (40 characters)',
      'line 3: API key sk-a… (43 characters)',
      '',
    ]);
    assert.ok(!result.out.includes(githubToken));
    assert.equal(result.err, '');
  });

  it('exits 2 with usage on stderr when no file is given', async () => {
    const result = await runWith([], {});
    assert.equal(result.status, 2);
    assert.match(result.err, /^usage: node scripts\/secret-scan\.ts <file>/);
    assert.deepEqual(result.read, []);
  });

  it('exits 2 naming the file when it cannot be read', async () => {
    const result = await runWith(['missing.md'], {});
    assert.equal(result.status, 2);
    assert.match(result.err, /cannot read missing\.md: ENOENT/);
    assert.equal(result.out, '');
  });
});
