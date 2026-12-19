// The error line of the start rule: which line of a started app's output fails the run, and how the
// reading keeps it. Pure: strings in, strings out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { errorLineOf, passed } from '../../src/checks/gravity.ts';
import { readingText } from '../../src/engine/status-comment.ts';
import type { GravityReading } from '../../src/schemas/events.ts';

// Built at run time, so no scanner takes this file for one that holds a key.
const leak = ['ghp', 'A1b2'.repeat(9)].join('_');

describe('errorLineOf: the lines that fail a started app', () => {
  const failing = [
    'npm ERR! code ELIFECYCLE',
    'npm error code ELIFECYCLE',
    'Uncaught ReferenceError: app is not defined',
    'Error: listen EADDRINUSE',
    'TypeError: x is not a function',
    '  RangeError: out of range',
  ];
  for (const line of failing) {
    it(`reads "${line}" as an error line`, () => {
      assert.equal(errorLineOf(`starting\n${line}\nlistening`), line.trim());
    });
  }

  // Each near miss reaches the pattern and is not one of its alternatives.
  const fine = [
    ' npm ERR! indented',
    'npm warn deprecated left-pad@1.0.0',
    'npm notice a new version',
    'uncaught in lower case',
    'logged: no Error: here',
    'Error without a colon',
    'my-Error: a hyphen is no word character',
    'Warning: an error is only mentioned',
    'retry on error, 0 errors',
  ];
  for (const line of fine) {
    it(`reads "${line}" as no error line`, () => {
      assert.equal(errorLineOf(`${line}\nlistening on 3000`), undefined);
    });
  }

  it('takes the first of the outputs that holds one, stdout before stderr', () => {
    assert.equal(errorLineOf('Error: out', 'Error: err'), 'Error: out');
    assert.equal(errorLineOf('listening', 'Error: err'), 'Error: err');
  });

  it('cuts a long line to 200 characters', () => {
    const line = errorLineOf(`Error: ${'x'.repeat(500)}`) ?? '';
    assert.equal(line.length, 200);
    assert.ok(line.startsWith('Error: xxx') && line.endsWith('…'), line);
  });

  it('leaves out a line that looks like a secret, and keeps that it was an error line', () => {
    const line = errorLineOf(`Error: bad token ${leak}`) ?? '';
    assert.match(line, /left out/);
    assert.doesNotMatch(line, /A1b2/);
  });
});

describe('a reading with an error line', () => {
  const exited = (
    more: Partial<Extract<GravityReading, { result: 'exited' }>>,
  ): GravityReading => ({
    result: 'exited',
    command: 'npm start',
    durationMs: 3,
    exitCode: 0,
    tail: 'Error: the port is taken',
    ...more,
  });

  it('does not pass, though it exited 0, and says which line it printed', () => {
    const reading = exited({ errorLine: 'Error: the port is taken' });
    assert.ok(!passed(reading));
    assert.equal(
      readingText(reading),
      'the check "npm start" printed the error line: Error: the port is taken',
    );
  });

  it('passes when it exited 0 and printed none', () => {
    assert.ok(passed(exited({})));
  });
});
