// A batch whose claimed issue holds what looks like a secret waits for the engineer through the
// surfaces a question already uses: `foedrum stuck`, `foedrum status`, the status comment and serve's
// lines. Each says who wrote it, the line and what kind, never the text; says to revoke the secret now,
// edit it out of the issue and delete the original from its edit history on GitHub; and offers continue,
// keep and stop. Pure: batches and states built by hand; no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commandLines } from '../../src/cli/serve-lines.ts';
import { describeLane, statusRow } from '../../src/cli/status.ts';
import { formatStuck } from '../../src/cli/stuck.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { fold } from '../../src/engine/fold.ts';
import { laneLabel } from '../../src/engine/lane-labels.ts';
import { ORDER_SECRET_QUESTION } from '../../src/engine/order-secrets.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  checkedAt,
  checkedEvent,
  commentPart,
  finding,
  issuePart,
  keptEvent,
  minute,
} from '../helpers/order-secrets.ts';
import { blockOf, partsOf, stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const reason: StuckReason = {
  kind: 'sanitize',
  stepId: 'plan',
  found: [
    finding(issuePart, 3, 'GitHub token', minute(1), 'alice'),
    finding(commentPart(501), 1, 'private key', minute(4), undefined),
  ],
  more: 2,
};
const held: Batch = stuckBatch(reason, ['answer', 'cancel'], {
  id: 'app-7',
  issue: 7,
  repo: 'acme/app',
});

/** What every surface says of the stop, as the one stop. */
const SAYS = [
  'plan',
  'acme/app#7',
  'alice',
  'line 3',
  'GitHub token',
  'comment 501',
  'a deleted account',
  'private key',
  '2 more',
];
const REVOKE = /revoke the secret now/i;
const EDIT = /edit it out of the issue/i;
const HISTORY = /delete the original from the issue's edit history on GitHub/i;

describe('a claimed issue that holds what looks like a secret, as people see it', () => {
  it('foedrum stuck says who wrote each hit, its line and kind, links the issue and says what to do about it', () => {
    const text = formatStuck(stateOf(held));
    for (const fact of SAYS) assert.ok(text.includes(fact), `${fact} in ${text}`);
    assert.ok(text.includes('https://github.com/acme/app/issues/7'), text);
    assert.match(text, REVOKE);
    assert.match(text, EDIT);
    assert.match(text, HISTORY);
  });

  it('foedrum stuck asks the one question with continue, keep and stop, and offers each answer and the cancel', () => {
    const text = formatStuck(stateOf(held));
    assert.ok(text.includes(`  1. ${ORDER_SECRET_QUESTION} (continue, keep, stop)`), text);
    const { options } = partsOf(blockOf(text, 'app-7'));
    assert.deepStrictEqual(
      options.map((line) => line.split(' ').slice(0, 2).join(' ')),
      ['foedrum answer', 'foedrum answer', 'foedrum answer', 'foedrum cancel'],
    );
    for (const word of ['continue', 'keep', 'stop']) {
      assert.ok(
        options.some((line) => new RegExp(`^foedrum answer \\S+ ${word}\\b`).test(line)),
        `${word} in ${options.join('\n')}`,
      );
    }
  });

  it('foedrum stuck says what each answer does: keep says nothing is edited', () => {
    const { options } = partsOf(blockOf(formatStuck(stateOf(held)), 'app-7'));
    const keep = options.find((line) => /^foedrum answer \S+ keep\b/.test(line)) ?? '';
    assert.match(keep, /no secret/i);
    const cont = options.find((line) => /^foedrum answer \S+ continue\b/.test(line)) ?? '';
    assert.match(cont, /edited/i);
  });

  it('foedrum status says it on the batch line and waits for an answer, not a look at a failure', () => {
    const { detail } = describeLane(held, 'app-7');
    for (const fact of SAYS) assert.ok(detail.includes(fact), `${fact} in ${detail}`);
    const [, , state, shown] = statusRow(stateOf(held), held);
    assert.equal(state, 'waiting for you');
    assert.ok(shown?.startsWith('answer a question: '), shown);
  });

  it('the status comment says it, links the issue and names the three answers', () => {
    const text = renderStatus(held);
    for (const fact of SAYS)
      assert.ok(text.includes(fact.replace('acme/app#7', 'acme/app\\#7')), `${fact} in ${text}`);
    assert.ok(text.includes('<https://github.com/acme/app/issues/7>'), text);
    assert.match(text, REVOKE);
    assert.match(text, EDIT);
    assert.match(text, HISTORY);
    const line = text.split('\n')[2] ?? '';
    assert.ok(line.startsWith('🔔 **Waiting for you**: answer a question: `plan`: '), line);
    for (const word of ['continue', 'keep', 'stop']) {
      assert.ok(text.includes('`foedrum answer 7 ' + word + '`'), `${word} in ${text}`);
    }
  });

  it("the status comment's Next: line names continue, keep and stop", () => {
    const next = renderStatus(held)
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.ok(next?.includes('`foedrum answer 7 continue`'), next);
    assert.ok(next?.includes('`foedrum answer 7 keep`'), next);
    assert.ok(next?.includes('`foedrum answer 7 stop`'), next);
  });

  it('carries the label of a batch that waits for an answer', () => {
    assert.equal(laneLabel(held), 'foedrum:awaiting-answer');
  });

  it('has the fingerprint of its kind and step', () => {
    assert.equal(stopFingerprint(reason), 'sanitize:plan');
  });
});

describe("serve's line for a keep", () => {
  const state = fold([
    eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: minute(0) }),
  ]);
  const parts = [checkedAt(issuePart, minute(1))];
  const kept = keptEvent('12-1', parts);
  const answered = eventBuilders['batch.resumed']({ batchId: '12-1', action: 'answer' });

  it('says who judged what the scan found no secret, and from where, once for the keep and its resume', () => {
    const lines = commandLines(state, [kept, answered]);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0] ?? '', /^#12 .*\bkept\b.* by ada via terminal$/);
  });

  it("says no line for the gate's own pass, which no person typed", () => {
    assert.deepStrictEqual(commandLines(state, [checkedEvent('12-1', parts)]), []);
  });
});
