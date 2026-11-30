// The Cellarman's and the Gauger's key-literal rule names the scan's credential-assignment hit and its
// remedy: a variable or key called password, passwd, token or secret gets another name (#1265,
// ADR 0482). The Gauger's tests pin the rule's other phrases.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

const ruleOf = (brewer: string): string => {
  const text = readFileSync(join(FOEDRUM_DEFAULTS, 'brewers', `${brewer}.md`), 'utf8');
  const [rule = ''] = text.split('\n').filter((line) => /looks like a key or token/.test(line));
  return rule;
};

describe('the key-literal rule names the credential-assignment hit and its remedy (#1265)', () => {
  for (const brewer of ['cellarman', 'gauger']) {
    it(`the ${brewer}'s rule names password, passwd, token and secret, = and :, and says to give them another name`, () => {
      const rule = ruleOf(brewer);
      assert.match(rule, /`password`, `passwd`, `token` or `secret`/);
      assert.match(rule, /followed by `=` or `:`/);
      assert.match(rule, /a run-time one too/);
      assert.match(rule, /give such a variable or key another name/);
    });
  }
});
