// The words a person reads at a held proof (ADR 1192f), in the order every stop's text has (ADR 0467):
// what happened, what you decide, each option, and that Foedrum cannot tell. Pure: a batch built by
// hand, no store, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import { decidesWhat, stuckLines } from '../../src/engine/stuck-text.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const reason = {
  kind: 'proof_changed',
  stepId: 'prove',
  attempt: 2,
  repo: 'acme/web',
  issue: 908,
  changes: [{ what: 'body', by: 'stranger', at: '2026-11-10T11:00:00Z' }],
  more: 0,
  upTo: '2026-11-10T11:00:00Z',
} as unknown as StuckReason;
const batch = stuckBatch(reason, ['answer', 'cancel']);

describe('the text of a held proof (ADR 1192f)', () => {
  it('lists continue and skip as the answers, and cancel as the one other option', () => {
    assert.deepStrictEqual(stuckLines(reason, ['answer', 'cancel'], '41'), [
      { command: 'foedrum answer 41 continue', does: 'run the proof on the issue as it is now' },
      { command: 'foedrum answer 41 skip', does: 'leave this proof out' },
      { command: 'foedrum cancel 41', does: 'end the batch' },
    ]);
  });

  it('says what the person decides, in words of its own', () => {
    assert.equal(
      decidesWhat(reason),
      'whether the issue as it is now is still the one to prove, or the proof is left out',
    );
  });

  it('foedrum stuck says what happened, what you decide, each option, and that Foedrum cannot tell, in this order', () => {
    const lines = formatStuck(stateOf(batch)).split('\n');
    const at = (start: string) => lines.findIndex((line) => line.trim().startsWith(start));
    assert.ok(at('what happened:') > 0, lines.join('\n'));
    assert.ok(at('you decide:') > at('what happened:'));
    assert.ok(at('foedrum answer 41 continue') > at('you decide:'));
    assert.ok(at('foedrum answer 41 skip') > at('foedrum answer 41 continue'));
    assert.ok(at('foedrum cancel 41') > at('foedrum answer 41 skip'));
    assert.ok(
      at('Foedrum cannot tell which option is right: read the issue at') > at('foedrum cancel 41'),
    );
    assert.ok(lines.some((line) => line.endsWith('https://github.com/acme/web/issues/908.')));
  });

  it("the status comment's Next line names the two answers to type", () => {
    const next = renderStatus(batch)
      .split('\n')
      .find((line) => line.startsWith('Next:'));
    assert.ok(next?.includes('foedrum answer 41 continue'), next);
    assert.ok(next?.includes('foedrum answer 41 skip'), next);
  });

  it('is one stop kind at one step, whatever the issue or the attempt', () => {
    assert.equal(stopFingerprint(reason), 'proof_changed:prove');
    assert.equal(
      stopFingerprint({ ...reason, attempt: 5, issue: 12 } as unknown as StuckReason),
      'proof_changed:prove',
    );
  });
});
