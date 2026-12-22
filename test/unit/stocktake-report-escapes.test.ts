// The findings file of a stocktake is scanned as JSON writes it (#1888): a line break of a finding's
// text becomes a backslash and a letter in the file, which can join with the run after it into what
// the push's scan reads as a key, though the text as written holds none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ReportFinding, stocktakeReport } from '../../src/engine/stocktake.ts';
import { findSecrets } from '../../src/formats/secrets.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';

const commit = '0123456789ab'.padEnd(40, 'c');
// 39 characters of both cases and digits, not all hexadecimal: below the scan's 40, until `\n` adds its letter.
const run = 'xY7'.repeat(13);

const finding = (what: string): ReportFinding & { recipe: string; step: string } => ({
  recipe: 'stocktake',
  step: 'correctness',
  lens: 'diff/correctness',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what,
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it',
});

const reportOf = (what: string) => {
  const input = {
    recipe: 'stocktake',
    repo: 'acme/api',
    commit,
    lenses: ['correctness'],
    findings: [finding(what)],
    isCommit: () => false,
  };
  return stocktakeReport(input);
};

describe('stocktakeReport: the findings file as JSON writes it (#1888)', () => {
  it('gives a file the push scan finds nothing in, though an escaped line break joins a run into a key', () => {
    const what = `the config reads\n${run}`;
    assert.deepEqual(
      findSecrets(what, () => false),
      [],
      'the text as written holds no key',
    );
    const report = reportOf(what);
    assert.deepEqual(
      auditsScan(commit, 'Add the stocktake', { [report.findingsPath]: report.findingsText }),
      [],
    );
    assert.doesNotMatch(report.findingsText, new RegExp(run));
  });

  it('keeps a text with a line break that joins into no key as the Stocktaker wrote it', () => {
    const what = `the config reads\n${run.slice(0, 20)}`;
    const parsed: { findings: ReportFinding[] } = JSON.parse(reportOf(what).findingsText);
    assert.equal(parsed.findings[0]?.what, what);
  });
});
