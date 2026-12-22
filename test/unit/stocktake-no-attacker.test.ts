// The security lens counts some defects with no attacker needed (#1987), so the Watchman may not
// skip a hunter of those for want of untrusted input, and a hunter may not drop such a finding for
// want of someone who sends something. The kinds are read from the default lens as it ships.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

const read = (...path: string[]): string => readFileSync(join(FOEDRUM_DEFAULTS, ...path), 'utf8');

/** The one line of the default file that holds `mark`. */
const lineWith = (path: readonly string[], mark: string): string => {
  const lines = read(...path)
    .split('\n')
    .filter((line) => line.includes(mark));
  assert.equal(lines.length, 1, `${path.join('/')}: ${mark}`);
  return lines[0] ?? '';
};

describe('the defects that need no attacker (#1987)', () => {
  const scope = lineWith(['lenses', 'diff', 'security.md'], 'with no attacker needed');
  const [sentence = ''] = scope.split('. ').filter((part) => part.includes('no attacker needed'));
  const kinds = [...sentence.matchAll(/\*\*([^*]+)\*\*/g)].map(([, name = '']) => name);

  it('has the Watchman answer true for a hunter of one when the repository holds such a thing', () => {
    const rule = lineWith(['brewers', 'watchman.md'], '**Yes or no.**');
    assert.ok(kinds.length > 0, sentence);
    for (const kind of [...kinds, 'growth with no cap']) {
      assert.ok(rule.includes(kind), `the rule does not name ${kind}`);
    }
    assert.match(rule, /also `true` when the repository holds something of such a kind/);
    assert.match(rule, /`false` only when neither holds/);
  });

  it('has a hunter give such a finding what is exposed, pulled in or grows as its example', () => {
    const rule = lineWith(['brewers', 'stocktaker-hunter.md'], '**Give an example');
    assert.match(rule, /no attacker needed, or of growth with no cap/);
    assert.match(rule, /what is exposed, pulled in or grows, and what follows/);
  });
});
