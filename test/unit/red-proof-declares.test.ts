import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { declarations, declares } from '../../src/checks/red-proof.ts';

describe('declares: a test file declares a test name by a quote or a template literal (ADR 1702)', () => {
  const hole = `\${x}`;

  it('declares a name a template literal without a hole spells whole', () => {
    assert.equal(declares('test(`adds two numbers`, f);', 'adds two numbers'), true);
  });

  it('declares no name a template literal without a hole spells only in part: regression test', () => {
    assert.equal(declares('test(`adds two numbers`, f);', 'adds'), false);
  });

  it('declares a name that fits the parts around the holes of a later literal', () => {
    const text = `const a = \`one\`; test(\`adds ${hole} numbers\`, f);`;
    assert.equal(declares(text, 'adds two numbers'), true);
  });

  it('declares no name by a template literal that no test call opens, such as a message of only a hole: regression test', () => {
    const text = `assert.equal(a, b, \`${hole}\`); test('adds', f);`;
    assert.equal(declares(text, 'sums two numbers'), false);
  });

  it('declares a name that fits a literal an `it` call opens after a line break', () => {
    const text = `it(\n  \`adds ${hole} numbers\`, f);`;
    assert.equal(declares(text, 'adds two numbers'), true);
  });

  it('declares no name by a template literal a call named like a test but longer opens: regression test', () => {
    assert.equal(declares(`exit(\`adds ${hole} numbers\`);`, 'adds two numbers'), false);
    assert.equal(declares(`re.test(\`adds ${hole} numbers\`);`, 'adds two numbers'), false);
  });

  it('declares no name by a template literal a test call opens and never closes: regression test', () => {
    assert.equal(declares(`test(\`adds ${hole} numbers`, 'adds two numbers'), false);
  });

  it('declares a name that fits a literal after a backtick inside a quoted string', () => {
    const text = `const tick = '\`'; test(\`adds ${hole} numbers\`, f);`;
    assert.equal(declares(text, 'adds two numbers'), true);
  });

  it('declares no name by a template literal of one hole alone', () => {
    assert.equal(declares(`test(\`${hole}\`, f);`, 'adds two numbers'), false);
  });

  it('declares no name by a template literal of holes and marks alone', () => {
    assert.equal(declares(`test(\`${hole}: ${hole}\`, f);`, 'adds: two numbers'), false);
  });

  it('declares a name by a template literal whose only letter or digit outside its holes is a digit: regression test', () => {
    assert.equal(declares(`test(\`${hole}2\`, f);`, 'adds 2'), true);
  });

  it('declares a name by a template literal whose only text outside its holes is a letter: regression test', () => {
    assert.equal(declares(`test(\`${hole}s\`, f);`, 'adds'), true);
  });
});

describe('declarations: how many times a test file declares a test name (ADR 1702)', () => {
  const hole = `\${x}`;

  it('counts none for a name no quote and no literal spells', () => {
    assert.equal(declarations("test('merges', f);", 'adds two numbers'), 0);
  });

  it('counts one for a name quoted once', () => {
    assert.equal(declarations("test('adds two numbers', f);", 'adds two numbers'), 1);
  });

  it('counts two for a name quoted by two test calls', () => {
    const text = "test('adds two numbers', f);\ntest('adds two numbers', g);";
    assert.equal(declarations(text, 'adds two numbers'), 2);
  });

  it('counts a name quoted in two kinds of quote once for each', () => {
    const text = `test('adds two numbers', f);\ntest("adds two numbers", g);`;
    assert.equal(declarations(text, 'adds two numbers'), 2);
  });

  it('counts a quoting and a fitting template literal of a test call once for each', () => {
    const text = `test('adds two numbers', f);\ntest(\`adds ${hole} numbers\`, g);`;
    assert.equal(declarations(text, 'adds two numbers'), 2);
  });

  it('counts no template literal a test call does not open', () => {
    const text = `assert.equal(a, b, \`adds ${hole} numbers\`);\ntest('adds two numbers', f);`;
    assert.equal(declarations(text, 'adds two numbers'), 1);
  });
});
