// Which lines end a test or declare one in a survivor round: a brace that opens a row, and a C#
// return type too long to read. Pure; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addsToTest, lineOutsideTests } from '../../src/checks/red-proof.ts';

describe('a line that opens with a brace and holds more', () => {
  const table = [
    'const cases = [',
    "  it('adds', () => {",
    '    assert.ok(add(1, 2));',
    '  }),',
    "  { name: 'b', want: 3 },",
    '];',
  ].join('\n');

  it('lies in no test that closes above it at its indent', () => {
    assert.equal(lineOutsideTests(table, [3, 5], ['adds']), 5);
  });

  it('ends the test above it, so a line added there is not added to the test', () => {
    assert.equal(addsToTest(table, 2, new Set([5])), false);
  });
});

describe('the line that declares a C# test method', () => {
  const method = (heading: string): string =>
    [`    public ${heading}`, '    {', '        a++;', '    }'].join('\n');

  it('may give it a `ValueTask` to return', () => {
    assert.equal(lineOutsideTests(method('async ValueTask Adds()'), [3], ['Adds']), undefined);
  });

  it('may give it a type parameter after its name', () => {
    assert.equal(lineOutsideTests(method('void Adds<T>(T value)'), [3], ['Adds']), undefined);
  });
});

describe('the return type of a C# test method', () => {
  const method = (type: string): string =>
    [`    public async Task<${type}> Adds()`, '    {', '        a++;', '    }'].join('\n');

  it('is read with generics nested in it, up to 200 characters', () => {
    assert.equal(lineOutsideTests(method('List<int>'), [3], ['Adds']), undefined);
    assert.equal(lineOutsideTests(method('a'.repeat(200)), [3], ['Adds']), undefined);
  });

  it('is not read past 200 characters, which bounds the search a long line costs', () => {
    assert.equal(lineOutsideTests(method('a'.repeat(201)), [3], ['Adds']), 3);
  });
});
