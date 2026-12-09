import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { declares } from '../../src/checks/red-proof.ts';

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
});
