// The language git answers in: a failure to reach GitHub is told apart by git's English words, and
// git writes them in the machine's language otherwise. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gitEnv } from '../../src/workspace/git.ts';

describe('the language git answers in (#2131)', () => {
  it('is English whatever language the machine asks for, with its locale left as it is', () => {
    const env = gitEnv({ LANG: 'de_DE.UTF-8', LANGUAGE: 'de' });

    assert.equal(env.LANGUAGE, 'en');
    assert.equal(env.LANG, 'de_DE.UTF-8');
    assert.equal(env.LC_ALL, undefined);
  });
});
