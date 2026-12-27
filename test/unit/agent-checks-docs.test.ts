// What the design pages and the decision record say of the agent's checks.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const docs = join(import.meta.dirname, '..', '..', 'docs');
const page = (...path: string[]): string => readFileSync(join(docs, ...path), 'utf8');

describe("the docs of the agent's checks", () => {
  it('says in usage-window.md that doctor says the 5-hour limit is not seen', () => {
    const lines = page('design', 'engine', 'usage-window.md').split('\n');
    assert.ok(lines.some((line) => /\bdoctor\b/.test(line) && /5-hour/.test(line)));
  });

  it('describes the login check in configuration.md and isolation.md', () => {
    assert.match(page('design', 'recipes', 'configuration.md'), /claude auth status/);
    assert.match(page('design', 'platform', 'isolation.md'), /claude auth status/);
  });

  it('records the checks in a decision record of its own', () => {
    const records = readdirSync(join(docs, 'adr')).filter((file) => file.startsWith('1600g-'));
    assert.equal(records.length, 1);
    assert.match(page('adr', records[0] ?? ''), /^# 1600g\. \S/);
  });
});
