// The system run of a proven Dependabot bump in the docs and the decision record: the new ADR that
// amends 1208b and 1880, the check-steps page (the run and the start rule), the Guest tasting row of
// the default recipes page and the configuration page's `systemRun`. Pure: the docs as files.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS } from '../../src/engine/brewery-files.ts';

const root = join(FOEDRUM_DEFAULTS, '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('the system run of a proven Dependabot bump in the docs', () => {
  const adrs = readdirSync(join(root, 'docs', 'adr'));
  const name = adrs.find((file) => file.startsWith('2008-'));

  it('has a new ADR 2008 that names the system run and amends 1208b and 1880', () => {
    assert.ok(name !== undefined, 'no docs/adr/2008-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /^# 2008\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    assert.match(status, /Amends[^·]*\[1208b\]\(1208b-[^)]+\.md\)/);
    assert.match(status, /\[1880\]\(1880-[^)]+\.md\)/);
    const linked = [...status.matchAll(/\]\((\d{4}[a-z]?-[^)]+\.md)\)/g)].map(
      (match) => match[1] ?? '',
    );
    for (const file of linked) assert.ok(adrs.includes(file), file);
    assert.match(text, /systemRun/);
    assert.match(text, /npm start/);
  });

  it('says in that ADR what a Brewery must do by hand: foedrum.jsonc entries', () => {
    assert.ok(name !== undefined, 'no docs/adr/2008-*.md');
    const text = read('docs', 'adr', name);
    assert.match(text, /npm run demo/);
    assert.match(text, /foedrum\.jsonc/);
  });

  it('is in the check steps page: the run after the checks and the start rule', () => {
    const text = read('docs', 'design', 'checks', 'check-steps.md');
    assert.match(text, /systemRun/);
    assert.match(text, /settle/);
    assert.match(text, /npm ERR!/);
  });

  it('is in the Guest tasting row of the default recipes page', () => {
    const text = read('docs', 'design', 'recipes', 'defaults.md');
    const row = text.split('\n').find((line) => line.startsWith('| Guest tasting |')) ?? '';
    assert.match(row, /system run|systemRun/i);
  });

  it('is in the configuration page with its defaults', () => {
    const text = read('docs', 'design', 'recipes', 'configuration.md');
    assert.match(text, /systemRun/);
    assert.match(text, /briefLines/);
    assert.match(text, /npm start/);
    assert.match(text, /"10s"/);
  });
});
