// A person's `fix` on a finding under `.claude/` (#1756, ADR 1266): no brewer can change a file
// there, so the fix round would hand the finding to a brewer whose edit Claude Code refuses, and
// the Taster would raise it again. The answer is refused with the one thing to type instead:
// `ignore`. Played through `decide` on the findings stop of a recipe whose steps are implement,
// taste and tidy.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  accepted,
  onCode,
  refusedWith,
  scheduledBy,
  stopWithOpenFindings,
  withoutGauger,
} from '../helpers/gauger-answer-stop.ts';

const onClaude = {
  file: '.claude/rules/demo.md',
  line: 11,
  severity: 'minor',
  why: 'the page still names four Tasters',
  introduced: true,
  confidence: 0.9,
} as const;

const refusal = /no brewer can change a file under \.claude\/: ignore it/;

describe('a fix on a finding under .claude/ is refused (#1756)', () => {
  const only = stopWithOpenFindings({ open: [onClaude] });
  const mixed = stopWithOpenFindings({ open: [onClaude, onCode] });

  it('refuses fix on the one finding of a stop left for a person', () => {
    refusedWith(only, answerFindings([1], []), withoutGauger, refusal);
  });

  it('refuses fix all on such a stop', () => {
    const fixAll = { ...answerFindings([], []), findings: { fix: 'all' as const, ignore: [] } };
    refusedWith(only, fixAll, withoutGauger, refusal);
  });

  it('refuses fix on the finding under .claude/ of a stop that lists another finding too', () => {
    refusedWith(mixed, answerFindings([1], [2]), withoutGauger, refusal);
    refusedWith(mixed, answerFindings([1, 2], []), withoutGauger, refusal);
  });

  it('names ignore alone as the line to type when a number is missing at a stop left for a person', () => {
    const twoOnClaude = stopWithOpenFindings({ open: [onClaude, { ...onClaude, line: 12 }] });
    refusedWith(
      twoOnClaude,
      answerFindings([], [1]),
      withoutGauger,
      /neither list.*foedrum answer \S+ ignore <numbers>$/,
    );
  });

  it('names fix and ignore as the line to type when a number is missing at a stop with code too: regression test', () => {
    refusedWith(
      mixed,
      answerFindings([], [1]),
      withoutGauger,
      /neither list.*foedrum answer \S+ fix <numbers> ignore <numbers>$/,
    );
  });

  it('takes ignore on the finding under .claude/, and goes on after the step: regression test', () => {
    const answered = accepted(only, answerFindings([], [1]), withoutGauger);
    assert.deepStrictEqual(
      scheduledBy(answered).map(({ stepId }) => stepId),
      ['tidy'],
    );
  });

  it('takes fix on the finding about code beside an ignored one under .claude/: regression test', () => {
    const answered = accepted(mixed, answerFindings([2], [1]), withoutGauger);
    assert.deepStrictEqual(
      scheduledBy(answered).map(({ stepId }) => stepId),
      ['implement'],
    );
  });

  it('takes fix on a stop none of whose findings is under .claude/: regression test', () => {
    const answered = accepted(
      stopWithOpenFindings({ open: [onCode] }),
      answerFindings([1], []),
      withoutGauger,
    );
    assert.deepStrictEqual(
      scheduledBy(answered).map(({ stepId }) => stepId),
      ['implement'],
    );
  });
});
