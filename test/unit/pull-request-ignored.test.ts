// The findings a person ignored in the pull request's description (ADR 0491):
// they are listed first in what the review left, which is cut from its end when it is long, so what
// a person decided is not what a long list cuts first. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pullRequestText } from '../../src/engine/pull-request.ts';

const closes = { repo: 'acme/brewery', issue: 12 };
const ignoredFinding = {
  severity: 'major',
  why: 'Breaks the flag',
  introduced: true,
  confidence: 0.9,
  file: 'src/flag.ts',
  line: 7,
} as const;

/** `count` findings of a Taster, each as long as the description can hold a few dozen of. */
const many = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    severity: 'minor' as const,
    why: `${`The helper ${n} could be named better. `.repeat(20)}`,
    introduced: true,
    confidence: 0.9,
    file: `src/helper${n}.ts`,
    line: n + 1,
  }));

/** Whether `body` has a line that matches `line`; a body of 25,000 characters is no failure message. */
const has = (body: string, line: RegExp): boolean => line.test(body);
const ignoredLine = /^taste: ignored by ann: major in src\/flag\.ts:7: Breaks the flag$/m;

const report = (findings: number) => ({
  stepId: 'taste',
  summary: 'Tasted',
  assumptions: [],
  tasting: { verdict: 'changes' as const, findings: many(findings) },
  // The recorded `by` is a computer user name: the description names the login instead.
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
    // The leftovers did not fit: their end is cut, which is what the test is about.
    assert.ok(has(body, /\n\(cut short\)\n/), 'the leftovers are cut');
    assert.ok(has(body, ignoredLine), 'the line of the ignored finding is cut with them');
  });

  it('are listed with their step when nothing is cut', () => {
    const { body } = pullRequestText({
      title: 'T',
      closes,
      login: 'ann',
      reports: [report(2)],
    });
    assert.ok(!has(body, /\(cut short\)/), 'the leftovers are not cut');
    assert.ok(has(body, ignoredLine), 'the line of the ignored finding is missing');
    assert.ok(has(body, /^taste: open: minor in src\/helper1\.ts:2: The helper 1 /m));
  });

  describe('a finding under .claude/ (#1266)', () => {
    const claudeFinding = {
      severity: 'minor',
      why: 'The page still names four Tasters',
      introduced: true,
      confidence: 0.9,
      file: '.claude/rules/demo.md',
      line: 11,
    } as const;
    const leftLine =
      /^taste: [^\n]*left for a person[^\n]*: minor in \.claude\/rules\/demo\.md:11: The page still names four Tasters$/m;
    const reportOf = (
      ignored: { by: string; finding: typeof ignoredFinding | typeof claudeFinding }[],
    ) => ({
      stepId: 'taste',
      summary: 'Tasted',
      assumptions: [],
      tasting: { verdict: 'changes' as const, findings: [] },
      ignored,
    });

    it('is listed at its file and line as left for a person', () => {
      const { body } = pullRequestText({
        title: 'T',
        closes,
        login: 'ann',
        reports: [reportOf([{ by: 'ann-mbp', finding: claudeFinding }])],
      });
      assert.ok(has(body, leftLine), body);
    });

    it('is listed first with the others a person ignored, before what the Taster left open', () => {
      const { body } = pullRequestText({
        title: 'T',
        closes,
        login: 'ann',
        reports: [
          {
            ...reportOf([
              { by: 'ann-mbp', finding: ignoredFinding },
              { by: 'ann-mbp', finding: claudeFinding },
            ]),
            tasting: { verdict: 'changes' as const, findings: many(1) },
          },
        ],
      });
      const lines = body.split('\n');
      const left = lines.findIndex((line) => leftLine.test(line));
      const open = lines.findIndex((line) => line.startsWith('taste: open: '));
      assert.ok(left > 0, body);
      assert.ok(open > left, body);
    });

    it('is the only finding that reads as left for a person: a finding elsewhere reads as ignored by the login: regression test', () => {
      const { body } = pullRequestText({
        title: 'T',
        closes,
        login: 'ann',
        reports: [reportOf([{ by: 'ann-mbp', finding: ignoredFinding }])],
      });
      assert.ok(has(body, ignoredLine), body);
      assert.ok(!has(body, /left for a person/), body);
    });
  });

  it('are listed before the findings the Taster left open', () => {
    const { body } = pullRequestText({
      title: 'T',
      closes,
      login: 'ann',
      reports: [report(2)],
    });
    const lines = body.split('\n');
    const ignored = lines.findIndex((line) => line.startsWith('taste: ignored by ann: '));
    const open = lines.findIndex((line) => line.startsWith('taste: open: '));
    assert.ok(ignored > 0, body);
    assert.ok(open > ignored, body);
  });
});
