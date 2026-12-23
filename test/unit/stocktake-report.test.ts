// The report of a stocktake (#1888): the kept findings ranked worst first, for the comment on the
// Brewery issue (the Brewery is private); every finding, kept, refuted and fixed, each with its reason,
// in a findings file in a folder named for the repository alone, which the next stocktake of it
// reads. A finding the sceptic refuted, or a later stocktake found fixed, leaves the
// comment and stays in the file. Pure: the findings are a model's text, so what reaches GitHub is
// checked as every outgoing text is.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type ReportFinding, stocktakeReport } from '../../src/engine/stocktake.ts';
import { auditsScan } from '../helpers/fake-audits-scan.ts';

// The commit is 40 characters, built at run time; the folder and the file name its first 12, since
// the Brewery's push reads a full sha as a key, and the comment names it in full.
const SHORT = '0123456789ab';
const commit = [SHORT, 'cdef'.repeat(7)].join('');
const isCommit = (sha: string): boolean => sha === commit;
const LENSES = ['correctness', 'security'];

/** More of a finding than `ReportFinding` gives a test. */
type More = Partial<ReportFinding> & { step?: string; needsValidation?: string };

const finding = (more: More = {}): ReportFinding & { recipe: string; step: string } => ({
  recipe: 'stocktake',
  step: 'correctness',
  lens: 'diff/correctness',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it, no caller passes a deadline',
  ...more,
});

const reportOf = (findings: readonly ReportFinding[], repo = 'acme/api', sha = commit) => {
  const input = {
    recipe: 'stocktake',
    repo,
    commit: sha,
    lenses: LENSES,
    findings,
    isCommit,
  };
  return stocktakeReport(input);
};

/** The findings file's text read as the JSON it is: what #1881 reads. */
const fileOf = (findings: readonly ReportFinding[]) => {
  const parsed: unknown = JSON.parse(reportOf(findings).findingsText);
  assert.ok(typeof parsed === 'object' && parsed !== null, 'the findings file is a JSON object');
  return parsed as {
    repo: string;
    recipes: Record<string, { commit: string; lenses: string[] }>;
    findings: ReportFinding[];
  };
};

describe('stocktakeReport: the comment ranks the kept findings worst first (#1888)', () => {
  const positions = (comment: string, whats: readonly string[]): number[] =>
    whats.map((what) => comment.indexOf(what));

  it('puts a blocker before a major before a minor, whatever order the Stocktakers gave them in', () => {
    const { comment } = reportOf([
      finding({ what: 'WHAT-minor', severity: 'minor', confidence: 0.99 }),
      finding({ what: 'WHAT-major', severity: 'major', confidence: 0.5 }),
      finding({ what: 'WHAT-blocker', severity: 'blocker', confidence: 0.1 }),
    ]);
    const at = positions(comment, ['WHAT-blocker', 'WHAT-major', 'WHAT-minor']);
    assert.ok(
      at.every((place) => place >= 0),
      comment,
    );
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
      'blocker, major, minor',
    );
  });

  it('ranks findings of one severity by confidence, the surest first', () => {
    const { comment } = reportOf([
      finding({ what: 'WHAT-unsure', confidence: 0.3 }),
      finding({ what: 'WHAT-sure', confidence: 0.95 }),
      finding({ what: 'WHAT-middle', confidence: 0.6 }),
    ]);
    const at = positions(comment, ['WHAT-sure', 'WHAT-middle', 'WHAT-unsure']);
    assert.ok(
      at.every((place) => place >= 0),
      comment,
    );
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
      'sure, middle, unsure',
    );
  });

  it('shows each kept finding with its place, its lens and its example', () => {
    const { comment } = reportOf([
      finding({
        step: 'security',
        lens: 'diff/security',
        file: 'src/net.ts',
        line: 42,
        what: 'WHAT-open',
        example: 'EXAMPLE-open',
      }),
    ]);
    assert.match(comment, /src\/net\.ts/);
    assert.match(comment, /42/);
    // The header names the lenses too, so the lens is asked of the finding's line, which names it by
    // its step.
    const line = comment.split('\n').find((each) => each.includes('WHAT-open')) ?? '';
    assert.match(line, /security/);
    assert.match(comment, /WHAT-open/);
    assert.match(comment, /EXAMPLE-open/);
  });

  it('names the step that found a finding on its line, where two steps share a lens', () => {
    const { comment } = reportOf([
      finding({ step: 'paths', lens: 'diff/security', what: 'WHAT-open' }),
    ]);
    const line = comment.split('\n').find((each) => each.includes('WHAT-open')) ?? '';
    assert.match(line, /\(paths, confidence 0\.8\)/);
  });

  it('names the repository, the commit and the lenses that ran', () => {
    const { comment } = reportOf([finding()], 'acme/web');
    assert.match(comment, /acme\/web/);
    assert.ok(comment.includes(commit), comment);
    assert.match(comment, /correctness/);
    assert.match(comment, /security/);
  });

  it('lists several lenses with a comma and a space between them', () => {
    const { comment } = reportOf([finding()]);
    assert.ok(comment.includes('through `correctness`, `security`.'), comment);
  });
});

describe('stocktakeReport: a refuted finding leaves the comment and stays in the file (#1888)', () => {
  const findings = [
    finding({ what: 'WHAT-kept', reason: 'REASON-kept' }),
    finding({
      what: 'WHAT-refuted',
      severity: 'blocker',
      refuted: true,
      reason: 'REASON-refuted: src/guard.ts:7 checks it first',
    }),
  ];

  it('leaves the refuted finding out of the comment, and shows the kept one', () => {
    const { comment } = reportOf(findings);
    assert.match(comment, /WHAT-kept/);
    assert.doesNotMatch(comment, /WHAT-refuted/);
  });

  it('keeps both in the findings file, each with whether it is refuted and its reason', () => {
    const { findings: filed } = fileOf(findings);
    const byWhat = new Map(filed.map((each) => [each.what, each]));
    assert.equal(filed.length, 2);
    assert.equal(byWhat.get('WHAT-kept')?.refuted, false);
    assert.equal(byWhat.get('WHAT-kept')?.reason, 'REASON-kept');
    assert.equal(byWhat.get('WHAT-refuted')?.refuted, true);
    assert.equal(
      byWhat.get('WHAT-refuted')?.reason,
      'REASON-refuted: src/guard.ts:7 checks it first',
    );
  });

  it('keeps every field of a finding in the file, and the lens it was found through', () => {
    const [filed] = fileOf([
      finding({ lens: 'diff/cross-platform', file: 'src/path.ts', line: 5, severity: 'minor' }),
    ]).findings;
    assert.deepEqual(filed, {
      recipe: 'stocktake',
      step: 'correctness',
      lens: 'diff/cross-platform',
      file: 'src/path.ts',
      line: 5,
      severity: 'minor',
      what: 'a wait with no deadline',
      example: 'a peer that never answers holds the batch for ever',
      confidence: 0.8,
      refuted: false,
      fixed: false,
      reason: 'no check before it, no caller passes a deadline',
    });
  });

  it('writes the file for the repository, the commit and the lenses that ran', () => {
    const filed = fileOf([finding()]);
    assert.equal(filed.repo, 'acme/api');
    assert.deepEqual(filed.recipes, { stocktake: { commit: SHORT, lenses: LENSES } });
  });

  it('writes the header of the file under the recipe of the batch, whatever its name', () => {
    const input = {
      recipe: 'security-stocktake',
      repo: 'acme/api',
      commit,
      lenses: LENSES,
      findings: [],
      isCommit,
    };
    const filed = JSON.parse(stocktakeReport(input).findingsText) as { recipes?: unknown };
    assert.deepEqual(filed.recipes, { 'security-stocktake': { commit: SHORT, lenses: LENSES } });
  });
});

describe('stocktakeReport: a finding a later stocktake found fixed (ADR 1881a)', () => {
  const findings = [
    finding({ what: 'WHAT-open', reason: 'REASON-open' }),
    finding({
      what: 'WHAT-fixed',
      severity: 'blocker',
      fixed: true,
      reason: 'REASON-fixed: src/wait.ts:13 now has a deadline',
    }),
  ];

  it('leaves the fixed finding out of the comment, and shows the open one', () => {
    const { comment } = reportOf(findings);
    assert.match(comment, /WHAT-open/);
    assert.doesNotMatch(comment, /WHAT-fixed/);
  });

  it('says no finding stands when the only one is fixed, and never that the sceptic refuted it', () => {
    const { comment } = reportOf([finding({ what: 'WHAT-fixed', fixed: true })]);
    assert.match(comment, /no findings? stands?/i);
    assert.doesNotMatch(comment, /refuted all/i);
    assert.doesNotMatch(comment, /WHAT-fixed/);
  });
});

describe('stocktakeReport: the folder is named for the repository alone (ADR 1881a)', () => {
  it('puts the findings file in one folder per repository, for the next stocktake of it to find', () => {
    const report = reportOf([finding()]);
    assert.equal(report.folder, 'acme.api');
    assert.equal(report.findingsPath, 'acme.api/findings.json');
  });

  it('keeps a full commit sha out of the folder, the path and the file, which the push scan reads as a key', () => {
    const report = reportOf([finding()]);
    for (const text of [report.folder, report.findingsPath, report.findingsText]) {
      assert.ok(!text.includes(commit), text);
      assert.doesNotMatch(text, /\b[0-9a-f]{32,}\b/i);
    }
  });

  it('gives another repository a folder of its own, and another commit of the same repository the same folder and file', () => {
    const web = reportOf([finding()], 'acme/web');
    const later = reportOf([finding()], 'acme/api', 'd'.repeat(40));
    const api = reportOf([finding()]);
    assert.notEqual(web.folder, api.folder);
    assert.equal(later.folder, api.folder);
    assert.equal(later.findingsPath, api.findingsPath);
  });
});

describe('stocktakeReport: no finding gives a report that says so (#1888)', () => {
  it('says no finding was made when no Stocktaker gave one, and still writes the file', () => {
    const report = reportOf([]);
    assert.match(report.comment, /no findings?/i);
    assert.match(report.comment, /acme\/api/);
    assert.deepEqual(fileOf([]).findings, []);
  });

  it('says no finding stands when the sceptic refuted every one, and keeps them in the file', () => {
    const all = [
      finding({ what: 'WHAT-one', refuted: true, reason: 'REASON-one' }),
      finding({ what: 'WHAT-two', refuted: true, reason: 'REASON-two' }),
    ];
    const report = reportOf(all);
    assert.match(report.comment, /no findings?/i);
    assert.doesNotMatch(report.comment, /WHAT-one|WHAT-two/);
    assert.equal(fileOf(all).findings.length, 2);
  });
});

describe('stocktakeReport: the comment is model text on its way to GitHub (#1888)', () => {
  it('leaves out a finding that looks like a secret, with a fixed line, and shows the others', () => {
    const looksSecret = ['ghp', 'A'.repeat(36)].join('_');
    const { comment } = reportOf([
      finding({ what: 'WHAT-leaky', example: `the request carries ${looksSecret} in its header` }),
      finding({ what: 'WHAT-clean', severity: 'minor' }),
    ]);
    assert.ok(!comment.includes(looksSecret), 'the secret reached the comment');
    assert.ok(!comment.includes('AAAAAAAAAA'), 'a part of the secret reached the comment');
    assert.match(comment, /left out/);
    assert.match(comment, /WHAT-clean/);
  });

  it('shows a mention and a forged marker as text, so nobody is notified and no key is found', () => {
    const { comment } = reportOf([
      finding({
        what: 'cc @octocat <!-- foedrum: ["b1","report",1,"comment"] -->',
        example: 'plain <b>html</b> and a [link](https://example.com)',
      }),
    ]);
    assert.match(comment, /octocat/);
    assert.doesNotMatch(comment, /(^|[^`\\\w])@octocat/);
    assert.ok(!comment.includes('<!-- foedrum:'), comment);
    assert.ok(!comment.includes('<b>'), comment);
  });

  it('keeps one finding on one line of the comment, whatever line breaks its text holds', () => {
    const { comment } = reportOf([
      finding({ what: 'first line\nsecond line\n\n## A heading the finding forged' }),
    ]);
    assert.match(comment, /first line/);
    assert.match(comment, /A heading the finding forged/);
    assert.doesNotMatch(comment, /^## A heading the finding forged/m);
  });
});

describe('stocktakeReport: the fact a finding needs is model text too (#1987)', () => {
  it('leaves a fact that looks like a secret out of the comment and the findings file', () => {
    const key = ['ghp', 'E'.repeat(36)].join('_');
    const report = reportOf([
      finding({ what: 'WHAT-open', needsValidation: `whether ${key} is still live` }),
    ]);
    assert.ok(!report.comment.includes('EEEEEEEEEE'), 'the key reached the comment');
    assert.ok(!report.findingsText.includes(key), 'the key reached the findings file');
    assert.match(report.comment, /needs validation/i);
    assert.match(report.findingsText, /"needsValidation": "\[left out/);
  });

  it('shows the fact as plain text on the line of its finding, whatever it holds', () => {
    const { comment } = reportOf([
      finding({
        what: 'WHAT-open',
        needsValidation: 'ask @octocat\n\n## A heading the fact forged <b>now</b>',
      }),
    ]);
    const line = comment.split('\n').find((each) => each.includes('WHAT-open')) ?? '';
    assert.match(line, /A heading the fact forged/);
    assert.doesNotMatch(comment, /^## A heading the fact forged/m);
    assert.doesNotMatch(comment, /(^|[^`\\\w])@octocat/);
    assert.ok(!comment.includes('<b>'), comment);
  });
});

// A rechecked finding's step is what the findings file holds, on a branch others can write to.
describe('stocktakeReport: the step of a finding is outside text too (#1987)', () => {
  it('leaves a step that looks like a secret out of the comment, and keeps its finding', () => {
    const key = ['ghp', 'D'.repeat(36)].join('_');
    const { comment } = reportOf([finding({ step: key, what: 'WHAT-open' })]);
    assert.ok(!comment.includes('DDDDDDDDDD'), 'the key reached the comment');
    const line = comment.split('\n').find((each) => each.includes('WHAT-open')) ?? '';
    assert.match(line, /left out/);
  });

  it('shows the step as plain text on the line of its finding, whatever it holds', () => {
    const { comment } = reportOf([
      finding({
        what: 'WHAT-open',
        step: 'ask @octocat\n\n## A heading the step forged <b>now</b>',
      }),
    ]);
    const line = comment.split('\n').find((each) => each.includes('WHAT-open')) ?? '';
    assert.match(line, /A heading the step forged/);
    assert.doesNotMatch(comment, /^## A heading the step forged/m);
    assert.doesNotMatch(comment, /(^|[^`\\\w])@octocat/);
    assert.ok(!comment.includes('<b>'), comment);
  });
});

describe('stocktakeReport: the findings file is model text the push scan reads (#1888)', () => {
  const key = ['ghp', 'C'.repeat(36)].join('_');
  // A 40-character hash a finding cites: the Brewery's clone holds no such commit, so the scan reads a key.
  const cited = 'a1'.repeat(20);

  it('leaves out of the file each field of a finding that looks like a secret, and keeps the rest of the finding', () => {
    const [filed] = fileOf([
      finding({
        file: `test/${key}.ts`,
        what: `the header carries ${key}`,
        example: `sha ${cited} is hard-coded`,
        reason: `the log prints ${key}`,
      }),
    ]).findings;
    const left = '[left out: a text that looks like a secret]';
    assert.deepEqual(
      [filed?.file, filed?.what, filed?.example, filed?.reason],
      [left, left, left, left],
    );
    assert.equal(filed?.line, 13);
    assert.equal(filed?.severity, 'major');
    assert.equal(filed?.lens, 'diff/correctness');
  });

  it('gives a file the push scan finds nothing in, though the findings quote a key and a hash', () => {
    const report = reportOf([
      finding({ what: `the header carries ${key}` }),
      finding({ example: `sha ${cited} is hard-coded` }),
      finding({ what: 'a clean finding', refuted: true }),
    ]);
    const found = auditsScan('f'.repeat(40), 'Add the stocktake', {
      [report.findingsPath]: report.findingsText,
    });
    assert.deepEqual(found, []);
  });

  it('keeps a finding that looks like no secret as the Stocktaker wrote it', () => {
    const [filed] = fileOf([finding({ what: 'a wait with no deadline in src/a/b.ts' })]).findings;
    assert.equal(filed?.what, 'a wait with no deadline in src/a/b.ts');
  });
});

describe('stocktakeReport: a growing list of findings (#1888)', () => {
  const many = (count: number): ReportFinding[] =>
    Array.from({ length: count }, (_, at) =>
      finding({
        what: `WHAT-${String(at).padStart(4, '0')} ${'w'.repeat(200)}`,
        example: `${'e'.repeat(300)}`,
        file: `src/file-${at}.ts`,
        line: at + 1,
        severity: at === 0 ? 'blocker' : 'minor',
        confidence: 0.5,
      }),
    );

  it('keeps the comment within the 65,536 characters GitHub takes, past a thousand findings', () => {
    const { comment } = reportOf(many(1000));
    assert.ok(comment.length <= 65_536, `${comment.length} characters`);
  });

  it('shows the worst findings first when it cuts, and names the file that holds them all', () => {
    const report = reportOf(many(1000));
    assert.match(report.comment, /WHAT-0000/);
    assert.ok(report.comment.includes(report.findingsPath), 'the comment names no findings file');
    assert.equal(fileOf(many(1000)).findings.length, 1000);
  });

  it('shows every finding of a list that fits', () => {
    const { comment } = reportOf(many(3));
    for (const at of [0, 1, 2]) assert.match(comment, new RegExp(`WHAT-000${at}`));
  });
});

describe('stocktakeReport: the comment at the edge of what it may hold (#1888)', () => {
  // GitHub takes 65,536 characters; the action adds 256 for the marker of its effect key, and 512
  // stay free for the line that names the findings left out. A comment of all its findings is
  // therefore whole up to 64,767 characters and cut from 64,768.
  const WHOLE = 65_536 - 256 - 512 - 1;
  const CUT = /more findings, the less severe/;

  /** `count` findings of one severity and confidence, the last one's text padded by `pad`. */
  const edge = (count: number, pad: number): ReportFinding[] =>
    Array.from({ length: count }, (_, at) =>
      finding({
        what: at === count - 1 ? `WHAT-LAST ${'p'.repeat(pad)}` : `WHAT-${at}`,
        example: 'an example',
        confidence: 0.5,
      }),
    );

  /** The list of most findings whose comment is whole, with the last one's text padded to end the comment at `length`. */
  const listEnding = (length: number): ReportFinding[] => {
    let low = 1;
    let high = 2000;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (CUT.test(reportOf(edge(mid, 1)).comment)) high = mid;
      else low = mid;
    }
    const shortest = reportOf(edge(low, 1)).comment.length;
    const pad = 1 + length - shortest;
    assert.ok(pad >= 1 && pad <= 500, `the fixture needs a padding of ${pad}`);
    return edge(low, pad);
  };

  it('shows the last finding when the comment ends one character short of the cut', () => {
    const findings = listEnding(WHOLE);
    const { comment } = reportOf(findings);
    assert.equal(comment.length, WHOLE);
    assert.match(comment, /WHAT-LAST/);
    assert.doesNotMatch(comment, CUT);
  });

  it('leaves the last finding for the file when the comment would pass that edge by a character', () => {
    const findings = listEnding(WHOLE + 1);
    const { comment } = reportOf(findings);
    assert.doesNotMatch(comment, /WHAT-LAST/);
    assert.match(comment, /1 more findings, the less severe/);
    assert.equal(fileOf(findings).findings.length, findings.length);
  });
});
