// The checkout's session rule check (#1530, ADR 1380), in place of the removed
// test/integration/check-house-yeast-rules.test.ts: the rules folder is the one beside the scripts
// folder it is given, whatever the working folder, and the committed session files of this
// repository are current. The compare is tested in house-yeast-session-rules-check.test.ts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { checkCheckoutSessionRules, processDeps } from '../../scripts/house-yeast.ts';

describe('checkCheckoutSessionRules', () => {
  it('reads the rules of .foedrum/house-yeast beside the scripts folder, then the committed session files', () => {
    const read: string[] = [];
    const out: string[] = [];
    const code = checkCheckoutSessionRules(join('base', 'scripts'), {
      readFile: () => assert.fail('no rule file was listed'),
      readDir: (dir) => {
        read.push(dir);
        return [];
      },
      out: (text) => out.push(text),
    });
    assert.deepEqual(
      { code, read, out },
      {
        code: 0,
        read: ['base/.foedrum/house-yeast', 'base/.claude/rules/house-yeast'],
        out: [],
      },
    );
  });

  it('exits 0 and prints nothing while this checkout holds the files the generator writes', () => {
    const out: string[] = [];
    const code = checkCheckoutSessionRules(join(import.meta.dirname, '..', '..', 'scripts'), {
      readFile: processDeps.readFile,
      readDir: processDeps.readDir,
      out: (text) => out.push(text),
    });
    assert.deepEqual({ code, out }, { code: 0, out: [] });
  });
});
