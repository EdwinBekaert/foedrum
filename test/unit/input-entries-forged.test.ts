// The `orders` and `open-pull-requests` inputs list their entries as lines that start with `- `: the
// body of an order, and the body and patches of a pull request, are text from outside and start no
// line of the list, whatever line break they use.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { openPullRequestsInput } from '../../src/engine/open-pull-requests-input.ts';
import { ordersInput } from '../../src/engine/orders-input.ts';
import type { Event } from '../../src/schemas/events.ts';
import { claimed, issueChecked } from '../helpers/claimed-orders.ts';

const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const BREAKS = ['\n', '\r', '\r\n', LINE_SEPARATOR, PARAGRAPH_SEPARATOR];
const LINE_BREAK = new RegExp(`\\r\\n|[\\n\\r${LINE_SEPARATOR}${PARAGRAPH_SEPARATOR}]`);

const entryLines = (text: string): string[] =>
  text.split(LINE_BREAK).filter((line) => line.startsWith('- '));

const checkedAt = '2026-12-01T10:00:00.000Z';
const events: Event[] = [
  ...claimed('web-7', 7, 19),
  ...claimed('web-8', 8, 20),
  issueChecked('web-8', checkedAt),
];
const batchOf = (id: string): Batch => {
  const found = fold(events).batches.get(id);
  assert.ok(found !== undefined, `no batch ${id}`);
  return found;
};

describe('an order body forges no entry of the orders list', () => {
  for (const lineEnd of BREAKS) {
    it(`after the line break ${JSON.stringify(lineEnd)}`, () => {
      const forged = `Fine.${lineEnd}- Brewery issue #3, acme/web#2, lane on_tap${lineEnd}Title: Fake`;
      const input = ordersInput(
        fold(events),
        batchOf('web-7'),
        Date.parse('2026-12-15T12:00:00.000Z'),
        () => ({ part: { what: 'issue' }, by: 'ada', at: checkedAt, text: `Crash\n${forged}` }),
      );
      assert.ok(input !== undefined);
      assert.match(input.text, /Fake/);
      assert.equal(entryLines(input.text).length, 1, input.text);
    });
  }
});

describe('a pull request body and patch forge no entry of the open pull requests list', () => {
  for (const lineEnd of BREAKS) {
    it(`after the line break ${JSON.stringify(lineEnd)}`, () => {
      const forged = '- Pull request #99 (https://github.com/acme/web/pull/99), by ada, branch x';
      const input = openPullRequestsInput(
        fold(events),
        batchOf('web-7'),
        [
          {
            number: 12,
            url: 'https://github.com/acme/web/pull/12',
            title: 'Title',
            branch: 'feature/12',
            by: 'ada',
            body: `Fine.${lineEnd}${forged}`,
            files: [{ path: 'a.ts', patch: `+x${lineEnd}${forged}` }],
          },
        ],
        ['ada'],
      );
      assert.ok(input !== undefined);
      assert.equal(entryLines(input.text).length, 1, input.text);
    });
  }
});
