// Which first-round test a removed line lies in, when a survivor round's test is reported under a
// name its source does not quote, or was renamed. Pure, and createMappedProof on fakes; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lineOutsideTests } from '../../src/checks/red-proof.ts';
import { passing, patch, proveSurvivorRound, ran, testFile } from '../helpers/later-round-proof.ts';

describe('a removed line under a test a runner reports by another name than its source holds', () => {
  const python = [
    'def test_adds(a, b):',
    '    assert add(a, b) == 3',
    'def test_adds_more(a):',
    '    assert a',
    '',
  ].join('\n');
  const grouped = [
    "describe('arithmetic', () => {",
    "  it('adds', () => {",
    '    assert.equal(add(1, 2), 3);',
    '  });',
    "  it('clamps', () => {",
    '    clamp();',
    '  });',
    '});',
    "it('keeps a > b', () => {",
    '  compare();',
    '});',
    '',
  ].join('\n');

  it('lies in a Python test reported with its parameter', () => {
    assert.equal(lineOutsideTests(python, [2, 4], ['test_adds[1-2]']), 4);
  });

  it('lies in a test reported after the groups it stands in', () => {
    assert.equal(lineOutsideTests(grouped, [3, 6], ['arithmetic > adds']), 6);
  });

  it('lies in a test whose own name holds the mark between groups', () => {
    assert.equal(lineOutsideTests(grouped, [10], ['keeps a > b']), undefined);
  });
});

describe('a survivor round that renames a first-round test as it makes it stronger', () => {
  it('is refused, since a renamed test cannot be told from one put in its place', async () => {
    const name = 'adds negative numbers';
    const end = await proveSurvivorRound({
      round: patch(
        testFile,
        `a/${testFile}`,
        '@@ -1,2 +1,2 @@',
        "-test('adds two numbers', () => {",
        '-  assert.equal(add(1, 2), 3);',
        `+test('${name}', () => {`,
        '+  assert.equal(add(-1, -2), -3);',
      ),
      onCode: [passing(name)],
      mutated: () => ran([{ ...passing(name), result: 'failed' }]),
    });
    assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
    assert.match(end.ending.reason, /removed at test\/add\.test\.mjs:1,/);
  });
});
