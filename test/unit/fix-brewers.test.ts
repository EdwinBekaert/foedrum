// Which brewers a fix may name, and what the brewer of a fix is told. Pure but for reading the
// shipped brewer files; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fixTask } from '../../src/brewers/fix-prompt.ts';
import { fixBrewerRefusal } from '../../src/engine/fix-brewers.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const DEFAULT = ['scrivener-docs', 'nipper', 'gauger', 'finer-fine'];
const catalog = () =>
  [...DEFAULT, 'taster', 'cellarman'].map((name) => ({ ...shippedBrewer(name), name }));

const ORDER = 'Correct the flag in the help.';
const TESTS_ONLY = /tests only|only tests/i;

describe('the brewers a fix may name', () => {
  it('are scrivener-docs, nipper, gauger and finer-fine by default', () => {
    const shelf = catalog();
    assert.deepEqual(
      DEFAULT.map((name) => fixBrewerRefusal(name, undefined, shelf)),
      [undefined, undefined, undefined, undefined],
    );
    assert.match(fixBrewerRefusal('cellarman', undefined, shelf) ?? '', /finer-fine/);
  });

  it('never include one that does not write and commit, whatever the setting lists', () => {
    assert.match(fixBrewerRefusal('taster', ['taster', 'nipper'], catalog()) ?? '', /taster/);
  });
});

describe('what the brewer of a fix is told', () => {
  it('holds the order, and asks for no more than it and a run of the changed tests', () => {
    const task = fixTask({ brewer: 'nipper', order: ORDER });
    assert.ok(task.includes(ORDER), task);
    assert.match(task, /only what|nothing else|nothing more/i);
    assert.match(task, /changed tests/i);
    assert.doesNotMatch(task, TESTS_ONLY);
  });

  it('tells the gauger that the worktree holds the code and takes tests only', () => {
    const task = fixTask({ brewer: 'gauger', order: ORDER });
    assert.match(task, /holds the code/i);
    assert.match(task, TESTS_ONLY);
    // How a real mistake of the code reaches the fix.
    assert.match(task, /blocked/);
  });

  it('holds why the first try was refused', () => {
    const task = fixTask({ brewer: 'nipper', order: ORDER, refusedWhy: 'the flag is --as-json' });
    assert.ok(task.includes('the flag is --as-json'), task);
  });
});
