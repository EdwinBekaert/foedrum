// The records in docs/adr/ as they are in the repository (#2082): the ADR index reads every one, and
// the status lines of 1981a, 0840 and 2214 name what they amend. The index refuses the whole folder
// for one record it cannot read, which would only show when a milestone closes.
// Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { run } from '../../scripts/adr-index.ts';

const folder = join(import.meta.dirname, '..', '..', 'docs', 'adr');
const read = (name: string) => readFileSync(join(folder, name), 'utf8');

/** The third line of the record numbered `id`. */
const statusLineOf = (id: string): string => {
  const name =
    readdirSync(folder).find((file) => file.startsWith(`${id}-`)) ??
    assert.fail(`no docs/adr/${id}-*.md`);
  return read(name).split('\n')[2] ?? '';
};

/** The part of a status line that says what the record amends. */
const amendsOf = (statusLine: string): string =>
  statusLine.split(' · ').find((segment) => segment.startsWith('Amends ')) ?? '';

/** The files the links in `text` go to. */
const linkedFiles = (text: string): string[] =>
  [...text.matchAll(/\[\d{4,}[a-z]?\]\(([^)\s]+)\)/g)].map((link) => String(link[1]));

describe('the records in docs/adr/', () => {
  it('are all read by the ADR index, which names no problem', () => {
    const problems: string[] = [];
    run(['--check'], {
      list: () => readdirSync(folder),
      readFile: read,
      writeFile: () => assert.fail('--check writes nothing'),
      // The table and the back links lag until a milestone closes, so a difference is no problem.
      out: () => {},
      err: (text) => problems.push(text),
    });
    assert.deepEqual(problems, []);
  });

  it('date 1981a on its status line, which says that it amends 0281', () => {
    const line = statusLineOf('1981a');
    assert.match(line, /^Date: \d{4}-\d{2}-\d{2} · Status: Accepted\b/i);
    assert.deepEqual(linkedFiles(amendsOf(line)), [
      '0281-foedrum-approve-signs-off-a-plan-by-its-hash-and-puts-the-batch-on-tap.md',
    ]);
  });

  it('name 1434 and 1757 among what 0840 amends, beside 0340 and 0356', () => {
    assert.deepEqual(linkedFiles(amendsOf(statusLineOf('0840'))).sort(), [
      '0340-a-brewer-s-handover-is-kept-as-a-proposal-and-reaches-no-later-prompt.md',
      '0356-a-pre-existing-finding-becomes-a-brewery-issue-once-the-pull-request-merges.md',
      '1434-a-taster-s-approval-with-a-finding-from-before-the-change-sends-no-round-and-its-mark-opens-the-brewery-issue.md',
      '1757-an-approving-round-s-mark-files-its-finding-a-cancel-asks-to-unassign-and-a-claim-holds-back-only-an-issue-it-can-have-made.md',
    ]);
  });

  it('name 0356, 0840 and 2132 among what 2214 amends', () => {
    const amended = linkedFiles(amendsOf(statusLineOf('2214'))).map((file) => file.split('-')[0]);
    for (const id of ['0356', '0840', '2132']) {
      assert.ok(amended.includes(id), `2214 amends ${id}: ${amended.join(', ')}`);
    }
  });

  for (const id of ['1434', '1757']) {
    it(`say on 0840's status line how it amends ${id}`, () => {
      // The reason in parentheses follows the link, or the list of links that share it.
      const reason = new RegExp(
        String.raw`\[${id}\]\([^)]+\)(?:(?:,| and|, and) \[\d{4,}[a-z]?\]\([^)]+\))* \([^)]+\)`,
      );
      assert.match(amendsOf(statusLineOf('0840')), reason);
    });
  }
});
