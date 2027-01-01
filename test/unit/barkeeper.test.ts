// The table that classes each command for the Barkeeper, read against the whole registry.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commands } from '../../src/cli/commands.ts';
import { type BarkeeperClass, barkeeperClass } from '../../src/engine/barkeeper.ts';

/** `foedrum serve` is a command the table names, though the registry does not hold it. */
const names = (): string[] => [...commands.map(({ name }) => name), 'serve'];

const classedAs = (expected: BarkeeperClass): string[] =>
  names()
    .filter((name) => barkeeperClass(name) === expected)
    .sort();

describe('the Barkeeper’s table of commands', () => {
  it('every command that changes something has a kind', () => {
    for (const { name, changesState } of commands) {
      const classed = barkeeperClass(name);
      assert.notEqual(classed, undefined, `the table does not name ${name}`);
      if (changesState) assert.notEqual(classed, 'reading', `${name} changes something`);
    }
  });

  it('classes only doctor, status, show, stuck, brewers, lenses, handover, replay, decisions, picks and barkeeper as reading, none of which changes state', () => {
    const reading = [
      'barkeeper',
      'brewers',
      'checkout',
      'decisions',
      'doctor',
      'handover',
      'lenses',
      'picks',
      'replay',
      'show',
      'status',
      'stuck',
    ];
    assert.deepEqual(classedAs('reading'), reading);
    const changing = commands.filter(({ changesState }) => changesState).map(({ name }) => name);
    assert.deepEqual(
      reading.filter((name) => changing.includes(name)),
      [],
    );
  });

  it('classes as of a kind the commands that answer or move one batch, and pause and continue', () => {
    assert.deepEqual(classedAs('kind'), [
      'answer',
      'approve',
      'cancel',
      'close',
      'concurrency',
      'continue',
      'file',
      'fix',
      'group',
      'label',
      'milestone',
      'pause',
      'recipe',
      'retry',
      'rewind',
      'send-back',
      'skip',
      'ticket',
    ]);
  });

  it('classes init, notify, serve and every other command that no kind names as refused', () => {
    const refused = classedAs('refused');
    for (const name of [
      'order',
      'pr',
      'brew',
      'mash',
      'lauter',
      'resume',
      'takeover',
      'stop',
      'wind-down',
      'rank',
      'merged',
      'drop',
      'init',
      'notify',
      'serve',
      'grant',
      'revoke',
    ]) {
      assert.equal(barkeeperClass(name), 'refused', name);
    }
    assert.ok(refused.includes('grant') && refused.includes('revoke'), `${refused}`);
  });

  it('gives no class to a name it does not hold, an object’s own members among them', () => {
    for (const name of ['ferment', 'constructor', 'toString', '__proto__', '']) {
      assert.equal(barkeeperClass(name), undefined, name);
    }
  });
});
