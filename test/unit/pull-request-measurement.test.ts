// The measurement report of a split-batch batch in the pull request's description: the defects
// found per version, lowest and highest run, with the text a person reads before the change.
// Pure: pullRequestText over the reports.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pullRequestText } from '../../src/engine/pull-request.ts';

// Built at run time, so no scanner takes this file for one that holds a token.
const token = ['ghp', 'A1b2'.repeat(9)].join('_');

const closes = { repo: 'acme/brewery', issue: 12 };
const REPORT = [
  'old: 4 of 9 found (lowest 3, highest 5)',
  'new: 6 of 9 found (lowest 5, highest 7)',
].join('\n');
const MAX_BODY = 65_536;

const bodyOf = (measurement: string | undefined, more: { stepId?: string } = {}) =>
  pullRequestText({
    title: 'Tighten the correctness lens',
    closes,
    login: 'ann',
    reports: [
      {
        stepId: more.stepId ?? 'measure',
        summary: 'Measured',
        assumptions: [],
        ...(measurement === undefined ? {} : { measurement }),
      },
    ],
  }).body;

describe("a measuring's report in the pull request", () => {
  it('shows the report under a heading that names the measuring, before how it was brewed', () => {
    const body = bodyOf(REPORT);
    const heading = /^## [^\n]*[Mm]easur[^\n]*$/m.exec(body);
    assert.ok(heading !== null, body);
    for (const line of REPORT.split('\n')) assert.ok(body.includes(line), `no line: ${line}`);
    assert.ok(heading.index < body.indexOf('## How this was brewed'), body);
  });

  it('shows no measuring section for a batch whose steps measured nothing', () => {
    const body = bodyOf(undefined);
    assert.match(body, /^## How this was brewed$/m);
    assert.doesNotMatch(body, /^## [^\n]*[Mm]easur/m);
  });

  it('says plainly that the new text is not better, as the report words it', () => {
    const body = bodyOf(
      'old: 6 of 9 found (lowest 5, highest 7)\nnew text is not better than the old',
    );
    assert.match(body, /new text is not better than the old/);
  });

  it('leaves out a report that looks like a secret, naming the step', () => {
    const body = bodyOf(`new: 6 of 9 found, ${token}`);
    assert.doesNotMatch(body, /ghp_|A1b2/);
    assert.match(body, /\[left out: a text of step measure that looks like a secret\]/);
  });

  it('takes a mention and a closing keyword out of the report, as of any model text', () => {
    const body = bodyOf('new: 6 of 9 found. thanks @someone, fixes #99');
    assert.match(body, /new: 6 of 9 found/);
    assert.doesNotMatch(body, /(^|[^A-Za-z0-9])@someone/);
    assert.doesNotMatch(body, /fixes #99/i);
  });

  it('keeps the body within what GitHub holds when the report is far longer', () => {
    const body = bodyOf(`new: 6 of 9 found\n${'a case that is missed\n'.repeat(10_000)}`);
    assert.match(body, /new: 6 of 9 found/);
    assert.ok(body.length <= MAX_BODY, `${body.length}`);
    assert.match(body, /Closes acme\/brewery#12/);
  });
});
