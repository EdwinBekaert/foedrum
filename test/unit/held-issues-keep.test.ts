// What serve's held-issues lines keep of the issues a pass found in its queue (#1753).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heldIssues } from '../../src/cli/serve-lines.ts';

const OPEN = "1 order is open, the Brewery's openOrders";
const FULL = 'recipe pint is full';

const held = (issue: number, reason: string, repo = 'acme/brewery') =>
  ({ kind: 'held', repo, issue, reason }) as const;

describe('heldIssues.keep', () => {
  it('says the line again without the issues the pass did not find, each reason on its own', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(13, OPEN));
    waits.hold(held(15, FULL));
    waits.lines();
    waits.keep([
      { repo: 'acme/brewery', issue: 15 },
      { repo: 'acme/brewery', issue: 13 },
    ]);
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/brewery#13)`]);
  });

  it('keeps an issue of another repository that holds the same number', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(14, OPEN, 'acme/web'));
    waits.lines();
    waits.keep([{ repo: 'acme/web', issue: 14 }]);
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/web#14)`]);
  });

  it('says nothing once the pass found none of a reason, and says it again if one is held again', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.lines();
    waits.keep([]);
    assert.deepEqual(waits.lines(), []);
    waits.hold(held(14, OPEN));
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/brewery#14)`]);
  });
});
