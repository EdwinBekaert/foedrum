// The system map commits an attempt.read names (ADR 1797a): optional, a repository and a full commit
// each, and nothing else.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event } from '../../src/schemas/events.ts';
import { attemptReadEvent } from '../helpers/events.ts';

const maps = [{ repo: 'acme/api', commit: 'a'.repeat(40) }];

/** The paths of the issues the schema finds in `value`. */
const pathsOf = (value: unknown): PropertyKey[][] => {
  const { error } = Event.safeParse(value);
  return error === undefined ? [] : error.issues.map((issue) => [...issue.path]);
};

describe('attempt.read maps', () => {
  it('accepts an event with the maps its prompt held, and one without', () => {
    assert.deepEqual(pathsOf(attemptReadEvent({ maps })), []);
    assert.deepEqual(pathsOf(attemptReadEvent()), []);
  });

  it('refuses a commit that is no full sha, at its own path', () => {
    for (const commit of ['a'.repeat(39), 'A'.repeat(40), 'not-a-commit']) {
      assert.deepEqual(pathsOf(attemptReadEvent({ maps: [{ repo: 'acme/api', commit }] })), [
        ['maps', 0, 'commit'],
      ]);
    }
  });

  it('refuses an entry with no repository, and one with another field', () => {
    assert.deepEqual(pathsOf(attemptReadEvent({ maps: [{ repo: '', commit: 'a'.repeat(40) }] })), [
      ['maps', 0, 'repo'],
    ]);
    assert.equal(pathsOf(attemptReadEvent({ maps: [{ ...maps[0], entry: 'text' }] })).length, 1);
  });
});
