// What is under `.claude/` (ADR 1266): the folder of the people's own agent setup, whose files no
// brewer may change. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { forAPerson, inClaudeFolder } from '../../src/schemas/claude-folder.ts';

describe('inClaudeFolder (ADR 1266)', () => {
  it('takes a file, a folder and the folder itself under the top-level .claude', () => {
    for (const path of ['.claude/rules/demo.md', '.claude/agents', '.claude']) {
      assert.equal(inClaudeFolder(path), true, path);
    }
  });

  it('reads a path as the checkout does: a leading ./, backslashes and any case', () => {
    for (const path of ['./.claude/a.md', '.\\.claude\\a.md', '.CLAUDE/a.md', '././.Claude/a.md']) {
      assert.equal(inClaudeFolder(path), true, path);
    }
  });

  it('leaves a sibling that starts with the name, a nested .claude and a lookalike folder out', () => {
    for (const path of [
      '.claude-plugin/plugin.json',
      '.claudex/a.md',
      'docs/.claude/a.md',
      'docs/claude/a.md',
      'claude/a.md',
      '',
    ]) {
      assert.equal(inClaudeFolder(path), false, path);
    }
  });
});

describe('forAPerson (ADR 1266)', () => {
  it('is true when every path is under .claude/', () => {
    assert.equal(forAPerson(['.claude/a.md', '.claude/agents/b.md']), true);
  });

  it('is false when one path is elsewhere, and for no touches at all', () => {
    assert.equal(forAPerson(['.claude/a.md', 'src/b.ts']), false);
    assert.equal(forAPerson([]), false);
    assert.equal(forAPerson(undefined), false);
  });
});
