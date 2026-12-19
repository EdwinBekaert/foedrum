// The docs of serve's own order of a Dependabot bump: the intake page says what serve
// orders and when, the configuration page names `orderDependabot`, the Guest tasting row of the
// recipe defaults says serve orders a proven bump by itself, and an accepted decision record links
// the record whose rule it changes. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

describe('the docs of the order serve makes of a Dependabot bump (ADR 1880)', () => {
  it('says on the intake pages what serve orders by itself and when: a proven bump, once per head', () => {
    const pages = [
      read('docs', 'design', 'intake', 'open-pull-requests.md'),
      read('docs', 'design', 'intake', 'target-issues.md'),
    ];
    const page = pages.find((text) => /serve orders/i.test(text) && /orderDependabot/.test(text));
    assert.ok(page !== undefined, 'a page that says what serve orders and names orderDependabot');
    assert.match(page, /skipsTasters/);
    assert.match(page, /head_moved/);
  });

  it('names orderDependabot on the configuration page, in its example and in its own paragraph', () => {
    const text = read('docs', 'design', 'recipes', 'configuration.md');
    assert.ok(text.split('orderDependabot').length > 2, 'named at least twice');
    assert.match(text, /`orderDependabot`[^\n]*true/);
  });

  it('says in the Guest tasting row of the defaults that serve orders a proven bump by itself', () => {
    const row =
      read('docs', 'design', 'recipes', 'defaults.md')
        .split('\n')
        .find((line) => line.startsWith('| Guest tasting')) ?? assert.fail('no row');
    assert.match(row, /serve orders/i);
    assert.match(row, /1880/);
  });

  it('records it in a new ADR 1880 that is accepted and amends 1208a', () => {
    const dir = join(root, 'docs', 'adr');
    const found = readdirSync(dir).filter(
      (name) => name.startsWith('1880-') && name.endsWith('.md'),
    );
    assert.equal(found.length, 1, found.join(', '));
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text, /^# 1880\. /);
    const status =
      text.split('\n').find((line) => line.startsWith('Date: ')) ?? assert.fail('no status line');
    assert.match(status, /Status: Accepted/);
    assert.match(status, /Amends \[1208a\]\(1208a-[^)]*\.md\)/);
  });
});
