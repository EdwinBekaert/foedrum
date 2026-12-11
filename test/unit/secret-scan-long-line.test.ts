// The credential rule reads brewer-written text, so a long line with no value in it must not
// make the scan quadratic (ADR 1742).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findSecrets } from '../../src/formats/secrets.ts';

// Built at run time: this file's own lines are scanned as any other's.
const tokenWord = ['to', 'ken'].join('');
const credential = ['Xk9mP2', 'qR7vLw'].join('');

const noCommits = (): boolean => false;
const SECONDS_BUDGET = 5;

describe('the credential rule on a long line', () => {
  it('scans 100,000 credential words with no digit in a few seconds of CPU time', () => {
    const line = `${tokenWord}=`.repeat(100_000);
    const before = process.cpuUsage();
    const found = findSecrets(line, noCommits);
    const { user, system } = process.cpuUsage(before);
    assert.deepEqual(found, []);
    assert.ok((user + system) / 1_000_000 < SECONDS_BUDGET, `${user + system} microseconds`);
  });

  it('still finds a value with a digit after a long run of credential words', () => {
    const line = `${`${tokenWord}=`.repeat(1_000)}${tokenWord}=${credential}`;
    const found = findSecrets(line, noCommits);
    assert.equal(found.at(-1)?.kind, 'credential assignment');
  });
});
