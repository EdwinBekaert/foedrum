// What the sceptic answered to the Stocktakers' findings, as the report reads it (#1888): each
// finding keeps the lens of its Stocktaker and takes the sceptic's `refuted` and `reason`. The
// sceptic's out doc names no lens, and it is a model's text: a finding it left out is not lost, and
// one it made up is not the report's. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AnsweredFinding,
  answeredFindings,
  type StockFinding,
} from '../../src/engine/stocktake.ts';

const stock = (more: Partial<StockFinding> = {}): StockFinding => ({
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  ...more,
});

const answer = (
  finding: StockFinding,
  refuted: boolean,
  reason = 'checked it',
): AnsweredFinding => ({ ...finding, refuted, reason });

describe('answeredFindings (#1888)', () => {
  it('gives each finding the lens of its Stocktaker and the answer of the sceptic, in the Stocktakers order', () => {
    const a = stock({ what: 'WHAT-a' });
    const b = stock({ what: 'WHAT-b', line: 20 });
    const c = stock({ what: 'WHAT-c', file: 'src/net.ts' });
    const found = answeredFindings(
      [
        { lens: 'diff/correctness', findings: [a, b] },
        { lens: 'diff/security', findings: [c] },
      ],
      [answer(a, false, 'REASON-a'), answer(b, true, 'REASON-b'), answer(c, false, 'REASON-c')],
    );
    // A finding the Stocktakers just made is not fixed (ADR 1881a): only a recheck of an earlier one is.
    assert.deepEqual(found, [
      { ...a, lens: 'diff/correctness', refuted: false, fixed: false, reason: 'REASON-a' },
      { ...b, lens: 'diff/correctness', refuted: true, fixed: false, reason: 'REASON-b' },
      { ...c, lens: 'diff/security', refuted: false, fixed: false, reason: 'REASON-c' },
    ]);
  });

  it('matches the answers to the findings by what they repeat, whatever order the sceptic gave them in', () => {
    const a = stock({ what: 'WHAT-a' });
    const b = stock({ what: 'WHAT-b' });
    const found = answeredFindings(
      [{ lens: 'diff/necessity', findings: [a, b] }],
      [answer(b, true, 'REASON-b'), answer(a, false, 'REASON-a')],
    );
    assert.deepEqual(
      found.map(({ what, refuted, reason }) => [what, refuted, reason]),
      [
        ['WHAT-a', false, 'REASON-a'],
        ['WHAT-b', true, 'REASON-b'],
      ],
    );
  });

  it('gives two Stocktakers that found the same thing each an answer of its own, in order', () => {
    const same = stock();
    const found = answeredFindings(
      [
        { lens: 'diff/correctness', findings: [same] },
        { lens: 'diff/design-conformance', findings: [same] },
      ],
      [answer(same, true, 'REASON-first'), answer(same, false, 'REASON-second')],
    );
    assert.deepEqual(
      found.map(({ lens, refuted, reason }) => [lens, refuted, reason]),
      [
        ['diff/correctness', true, 'REASON-first'],
        ['diff/design-conformance', false, 'REASON-second'],
      ],
    );
  });

  it('keeps a finding the sceptic left out, not refuted, with a reason that says nobody answered it', () => {
    const a = stock({ what: 'WHAT-a' });
    const b = stock({ what: 'WHAT-b' });
    const found = answeredFindings(
      [{ lens: 'diff/security', findings: [a, b] }],
      [answer(a, true, 'REASON-a')],
    );
    assert.equal(found.length, 2);
    assert.equal(found[1]?.what, 'WHAT-b');
    assert.equal(found[1]?.refuted, false);
    assert.match(found[1]?.reason ?? '', /\S/);
    assert.notEqual(found[1]?.reason, 'REASON-a');
  });

  it('keeps a finding the sceptic changed as unanswered, and drops the changed copy', () => {
    const a = stock({ what: 'WHAT-a' });
    const found = answeredFindings(
      [{ lens: 'diff/security', findings: [a] }],
      [answer({ ...a, what: 'WHAT-changed' }, true, 'REASON-changed')],
    );
    assert.deepEqual(
      found.map(({ what, refuted }) => [what, refuted]),
      [['WHAT-a', false]],
    );
  });

  it('drops a finding the sceptic made up, which no Stocktaker gave', () => {
    const a = stock({ what: 'WHAT-a' });
    const found = answeredFindings(
      [{ lens: 'diff/security', findings: [a] }],
      [answer(a, false, 'REASON-a'), answer(stock({ what: 'WHAT-invented' }), false)],
    );
    assert.deepEqual(
      found.map(({ what }) => what),
      ['WHAT-a'],
    );
  });

  it('gives no finding when no Stocktaker found one, whatever the sceptic made up', () => {
    assert.deepEqual(answeredFindings([{ lens: 'diff/security', findings: [] }], []), []);
    assert.deepEqual(
      answeredFindings([{ lens: 'diff/security', findings: [] }], [answer(stock(), false)]),
      [],
    );
  });

  it('answers a long list of findings, each once', () => {
    const findings = Array.from({ length: 3000 }, (_, at) =>
      stock({ what: `WHAT-${at}`, line: at + 1 }),
    );
    const found = answeredFindings(
      [{ lens: 'diff/correctness', findings }],
      findings.map((finding) => answer(finding, false)),
    );
    assert.equal(found.length, 3000);
    assert.equal(found[2999]?.what, 'WHAT-2999');
  });
});
