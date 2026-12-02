// The findings a person ignored in the pull request's description (ADR 0469, ADR 0491): the reports
// are cut from their end when they are long, so what a person decided is not what a long report
// cuts first. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pullRequestText } from '../../src/engine/pull-request.ts';

const closes = { repo: 'acme/brewery', issue: 12 };
const ignoredFinding = {
  severity: 'major',
  why: 'Breaks the flag',
  introduced: true,
  file: 'src/flag.ts',
  line: 7,
} as const;

/** `count` findings of a Taster, each as long as the description can hold a few dozen of. */
const many = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    severity: 'minor' as const,
    why: `${`The helper ${n} could be named better. `.repeat(20)}`,
    introduced: true,
    file: `src/helper${n}.ts`,
    line: n + 1,
  }));

/** Whether `body` has a line that matches `line`; a body of 25,000 characters is no failure message. */
const has = (body: string, line: RegExp): boolean => line.test(body);
const ignoredLine = /^ {2}ignored by ann: major in src\/flag\.ts:7: Breaks the flag$/m;

const report = (findings: number) => ({
  stepId: 'taste',
  summary: 'Tasted',
  assumptions: [],
  tasting: { verdict: 'changes' as const, findings: many(findings) },
  // The recorded `by` is a computer user name: the description names the login instead (ADR 0497).
  ignored: [{ by: 'ann-mbp', finding: ignoredFinding }],
});

describe('the findings a person ignored in the description (ADR 0491)', () => {
  it('stay when the Taster’s own findings are cut for length', () => {
    const { body } = pullRequestText({
      title: 'T',
      closes,
      login: 'ann',
      reports: [report(60)],
    });
    // The reports did not fit: their end is cut, which is what the test is about.
    assert.ok(has(body, /\n\(cut short\)\n/), 'the reports are cut');
    assert.ok(has(body, ignoredLine), 'the line of the ignored finding is cut with them');
  });

  it('are listed at their step when nothing is cut, as a regression test', () => {
    const { body } = pullRequestText({
      title: 'T',
      closes,
      login: 'ann',
      reports: [report(2)],
    });
    assert.ok(!has(body, /\(cut short\)/), 'the reports are not cut');
    assert.ok(has(body, ignoredLine), 'the line of the ignored finding is missing');
  });
});
