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
    assert.ok(
      lines.some((line) =>
        /5-hour window is not read\b.*\bdoctor says so under what claude cannot do\b/.test(line),
      ),
    );
  });

  it("records in a decision record that claude's login settings stay in src/schemas", () => {
    const records = readdirSync(join(docs, 'adr'))
      .filter((file) => /^\d.*\.md$/.test(file))
      .map((file) => page('adr', file))
      .filter(
        (text) =>
          /^Date: .*\bAmends\b.*\[1600g\]/m.test(text) &&
          /\bAgentSettings\b/.test(text) &&
          /\bagentEnv\b/.test(text) &&
          /src\/schemas\/attempt-settings\.ts/.test(text) &&
          /\bstays?\b/.test(text),
      );
    assert.equal(records.length, 1);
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
