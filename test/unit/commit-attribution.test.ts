// Which lines of a commit message count as a tool's attribution, which near ones do not, and that
// the security page describes the scan. Pure: the log and the page are text; no git runs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { scanAttribution } from '../../src/formats/commit-scan.ts';

const SHA = 'a'.repeat(40);

/** The log of one commit, as the message scan reads it: a subject, a blank line and `last`. */
const logOf = (last: string) => `\0${SHA}\nAdd a thing\n\n${last}\n`;

const linesOf = (last: string) => scanAttribution(logOf(last)).map(({ line }) => line);

describe('scanAttribution: the lines that attribute a commit to a tool', () => {
  for (const line of [
    'Co-Authored-By: Claude Opus 4 <someone@example.com>',
    'Co-Authored-By: Claude Code <someone@example.com>',
    'Co-Authored-By: Claude Sonnet 5 <someone@example.com>',
    'Co-Authored-By: Claude Haiku 5.5 <someone@example.com>',
    'Co-Authored-By: Claude Fable 5.2 <someone@example.com>',
    'co-authored-by: A Model <noreply@anthropic.com>',
    'Assisted-by: Claude',
    'Generated with [Claude Code](https://claude.com/claude-code)',
    '🤖 Generated with Claude Code',
  ]) {
    it(`finds ${line}`, () => {
      assert.deepEqual(linesOf(line), [3]);
    });
  }

  for (const line of [
    'Co-Authored-By: Claude Debussy <claude@example.com>',
    'Co-Authored-By: Claude Codex <claude@example.com>',
    'Co-Authored-By: A Person <noreply@anthropic.community>',
    'Assisted-by: a second reader',
    'Assisted-by: Claudette Martin',
    'Generated with scripts/build.ts',
    "Generated with Claudette Martin's script",
    'The trailer Co-Authored-By: Claude Code is refused',
    'The page was generated with Claude',
    'This note was Assisted-by: Claude in another repository',
  ]) {
    it(`finds nothing in ${line}`, () => {
      assert.deepEqual(linesOf(line), []);
    });
  }

  it('names a commit once, though two of its lines attribute it', () => {
    const log = logOf('Assisted-by: Claude\nGenerated with Claude Code');
    assert.equal(scanAttribution(log).length, 1);
  });
});

describe('the docs of the attribution scan (ADR 2089, ADR 2089c)', () => {
  it('describes scanAttribution in a row of the threat table of the security page', () => {
    const page = readFileSync(
      join(import.meta.dirname, '..', '..', 'docs', 'design', 'security.md'),
      'utf8',
    );
    const row =
      page.split('\n').find((line) => line.startsWith('|') && line.includes('scanAttribution')) ??
      assert.fail('no row of the security page names scanAttribution');
    assert.match(row, /commit messages?/i);
    assert.match(row, /`done`/);
    assert.match(row, /fail/i);
    assert.match(row, /ADR 2089\b/);
    assert.match(row, /ADR 2089c\b/);
  });
});
