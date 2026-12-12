// The edges of the text `foedrum concurrency` edits (#1758): a file on one line, a value that is no
// number but an array or an object with commas and brackets inside, and a file whose comments do not
// end. Plain text and plain data; no file is read or written.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readCounts, setConcurrency } from '../../src/cli/concurrency-config.ts';

const checks = '{ "build": null, "typecheck": null, "lint": null, "format": null, "test": null }';
const repositories = `"repositories": { "acme/web": { "checks": ${checks} } }`;

describe('setConcurrency: the edges of the text', () => {
  it('adds both counts to a file written on one line, and keeps the rest of it', () => {
    const one = `{ "brewery": "acme/brewery", "users": ["ann"], ${repositories} }`;
    const result = setConcurrency(one, { concurrency: 3, checkConcurrency: 2 });
    assert.equal(result.kind, 'edited', JSON.stringify(result));
    const text = result.kind === 'edited' ? result.text : '';
    assert.ok(
      text.includes(`"brewery": "acme/brewery", "users": ["ann"], ${repositories} }`),
      text,
    );
    assert.deepStrictEqual(readCounts(text), {
      kind: 'read',
      counts: { concurrency: 3, checkConcurrency: 2 },
    });
  });

  it('replaces a value that is an array or an object whole, whatever commas and brackets it holds', () => {
    const odd = [
      '{',
      '  "brewery": "acme/brewery",',
      '  "users": ["ann"],',
      '  "concurrency": [1, "2, ]", { "a": 3 }],',
      '  "checkConcurrency": { "x": [4, "}"] },',
      `  ${repositories}`,
      '}',
    ].join('\n');
    const result = setConcurrency(odd, { concurrency: 2, checkConcurrency: 5 });
    assert.deepStrictEqual(result, {
      kind: 'edited',
      text: odd.replace('[1, "2, ]", { "a": 3 }]', '2').replace('{ "x": [4, "}"] }', '5'),
    });
  });

  it('refuses a file whose block comment does not end, naming it, and gives no text', () => {
    const result = setConcurrency(`{ /* "concurrency": 2, ${repositories} }`, { concurrency: 3 });
    assert.equal(result.kind, 'refused', JSON.stringify(result));
    assert.match(result.kind === 'refused' ? result.reason : '', /Unterminated block comment/);
    assert.equal('text' in result, false);
  });
});
