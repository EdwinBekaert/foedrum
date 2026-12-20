// The docs of a pilot scope's review (#2044): the events page says what its approval does and what
// its stop offers, and a new ADR amends 0286, whose `plan_review` always offered `lauter`.
// Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

/** The row of the events page's table for the event `type`. */
const rowOf = (type: string): string =>
  read('docs', 'design', 'engine', 'events.md')
    .split('\n')
    .find((line) => line.startsWith(`| \`${type}\` |`)) ?? assert.fail(`no row for ${type}`);

describe("the events page on a pilot scope's review", () => {
  it("says in the batch.approved row that a scope's approval runs the recipe's next step", () => {
    const clauses = rowOf('batch.approved')
      .split(';')
      .filter((clause) => clause.includes('next step'));
    assert.match(clauses.join(';'), /pilot.*scope/i);
  });

  it("says in the batch.stuck row that a scope's plan_review waits and offers no lauter", () => {
    const row = rowOf('batch.stuck');
    const from = row.indexOf('`plan_review` with');
    const to = row.indexOf('`order_changed` with');
    assert.ok(from >= 0 && to > from, row);
    const review = row.slice(from, to);
    assert.match(review, /pilot.*scope/i);
    assert.match(review, /\b(no|not|without)\b[^;]*`lauter`|`lauter`[^;]*\b(not|never)\b/);
  });
});

describe("the decision record of a pilot scope's lauter", () => {
  const record = () => {
    const name =
      readdirSync(join(root, 'docs', 'adr')).find((file) => file.startsWith('2044-')) ??
      assert.fail('no docs/adr/2044-*.md');
    return read('docs', 'adr', name);
  };

  it('is a new ADR, numbered by the issue, whose status line amends ADR 0286', () => {
    const text = record();
    assert.match(text, /^# 2044\. /m);
    assert.match(
      text,
      /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted · .*Amends[^·]*\[0286\]\(0286-foedrum-lauter-corrects-a-plan-at-gate-1-in-an-interactive-session\.md\)/m,
    );
  });

  it("says a scope's plan_review offers no lauter and a lauter of it is refused", () => {
    const text = record();
    assert.match(text, /plan_review/);
    assert.match(text, /pilot.*scope/i);
    assert.match(text, /\b(no|not|without)\b.*`lauter`|`lauter`.*\b(not|never)\b/);
    assert.match(text, /refus/i);
  });
});
