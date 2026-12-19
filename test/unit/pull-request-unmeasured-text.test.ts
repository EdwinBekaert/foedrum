// The limits of the pull request's section of text that was not measured: how many files it names,
// how long a path it shows, and when it says that it left names out.
// Pure: pullRequestText over the list of files.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pullRequestText } from '../../src/engine/pull-request.ts';

const bodyNaming = (unmeasuredText: readonly string[]): string =>
  pullRequestText({
    title: 'Reword the brewers',
    closes: { repo: 'acme/brewery', issue: 12 },
    login: 'ann',
    reports: [],
    unmeasuredText,
  }).body;

const brewers = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, n) => `defaults/brewers/brewer-${String(n + 1).padStart(2, '0')}.md`,
  );

describe("the pull request's section of text not measured, at its limits", () => {
  it('names twenty unmeasured files whole and says of no more', () => {
    const files = brewers(20);
    const body = bodyNaming(files);
    for (const file of files) assert.ok(body.includes(file), `no ${file} in: ${body}`);
    assert.doesNotMatch(body, /more files?\b/);
  });

  it('names twenty of twenty-one unmeasured files and counts the one left out', () => {
    const files = brewers(21);
    const body = bodyNaming(files);
    assert.deepEqual(
      files.filter((file) => !body.includes(file)),
      files.slice(20),
    );
    assert.match(body, /\b1 more\b/);
  });

  it('cuts an unmeasured path after two hundred characters', () => {
    const shown = 'defaults/brewers/'.padEnd(200, 'a');
    const body = bodyNaming([`${shown}zz.md`]);
    assert.ok(body.includes(shown), body);
    assert.ok(!body.includes(`${shown}z`), body);
  });

  it('keeps an unmeasured path with a space before its newline on one line', () => {
    const body = bodyNaming(['defaults/brewers/a b\n## Injected.md']);
    assert.ok(body.split('\n').includes('- ``` defaults/brewers/a b ## Injected.md ```'), body);
  });

  it('shows two spaces in a row in an unmeasured path as one', () => {
    const body = bodyNaming(['.claude/rules/a  b.md']);
    assert.ok(body.split('\n').includes('- ``` .claude/rules/a b.md ```'), body);
  });
});
