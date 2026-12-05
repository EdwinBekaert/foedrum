// The line serve says for the issues the intake holds, one for each reason (ADR 1210, ADR 0068).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heldIssues } from '../../src/cli/serve-lines.ts';

const OPEN = "1 order is open, the Brewery's openOrders";
const FULL = 'recipe pint is full';

const held = (issue: number, reason: string, repo = 'acme/brewery') =>
  ({ kind: 'held', repo, issue, reason }) as const;

describe('heldIssues', () => {
  it('says one line for a reason, naming its issues in the order they were held', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(13, OPEN, 'acme/web'));
    assert.deepEqual(waits.lines(), [`2 issues wait: ${OPEN} (acme/brewery#14, acme/web#13)`]);
  });

  it('says one issue as `1 issue waits`', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/brewery#14)`]);
  });

  it('says a line for each reason, and each only when its own set changes', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(15, FULL));
    assert.deepEqual(waits.lines(), [
      `1 issue waits: ${OPEN} (acme/brewery#14)`,
      `1 issue waits: ${FULL} (acme/brewery#15)`,
    ]);
    assert.deepEqual(waits.lines(), []);
    waits.hold(held(16, FULL));
    assert.deepEqual(waits.lines(), [`2 issues wait: ${FULL} (acme/brewery#15, acme/brewery#16)`]);
  });

  it('says the line again, with the issues that are left, when one is ordered', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(15, OPEN));
    waits.lines();
    waits.release({ repo: 'acme/brewery', issue: 14 });
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/brewery#15)`]);
  });

  it('keeps an issue another repository holds under the same number', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(14, OPEN, 'acme/web'));
    waits.lines();
    waits.release({ repo: 'acme/web', issue: 14 });
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/brewery#14)`]);
  });

  it('says nothing once the last issue of a reason is ordered, and says it again if one is held again', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.lines();
    waits.release({ repo: 'acme/brewery', issue: 14 });
    assert.deepEqual(waits.lines(), []);
    waits.hold(held(14, OPEN));
    assert.deepEqual(waits.lines(), [`1 issue waits: ${OPEN} (acme/brewery#14)`]);
  });

  it('moves an issue to its new reason, and leaves the old one with the others', () => {
    const waits = heldIssues();
    waits.hold(held(14, OPEN));
    waits.hold(held(15, OPEN));
    waits.lines();
    waits.hold(held(14, FULL));
    assert.deepEqual(waits.lines(), [
      `1 issue waits: ${OPEN} (acme/brewery#15)`,
      `1 issue waits: ${FULL} (acme/brewery#14)`,
    ]);
  });
});
