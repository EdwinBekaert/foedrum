// The Lab tech's proof, the pure part (ADR 1879): where a batch's files are on the proof branch, the
// address of each, and the merge brief's section for a report. Plain data: no git, no files.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type ProofWhere,
  proofFolder,
  proofLines,
  proofLink,
  proofPath,
} from '../../src/engine/proof.ts';
import type { LabTechReport } from '../../src/schemas/out-doc.ts';

const proofUrl = 'https://github.com/acme/brewery/blob/foedrum/proof';
const where: ProofWhere = { proofUrl, batchId: 'web-7', stepId: 'verify' };

/** Throws, and says something other than a stub's line, naming `named`. */
const refusing = (named: string) => (error: unknown) =>
  error instanceof Error && !/not implemented/.test(error.message) && error.message.includes(named);

const report: LabTechReport = {
  mode: 'browser',
  claims: [
    {
      claim: 'Saving shows a spinner',
      verdict: 'seen',
      before: 'shots/1-before.png',
      after: 'shots/1-after.png',
    },
    {
      claim: 'The error text is red',
      verdict: 'not-seen',
      before: 'shots/2-before.png',
      note: 'It is grey',
    },
    { claim: 'The page needs no reload', verdict: 'seen', after: 'shots/3-after.png' },
  ],
  video: { file: 'walkthrough.webm', seconds: 42 },
};
/** Marks each text, so a text that did not go through `told` shows. */
const told = (text: string): string => `«${text}»`;
const linkTo = (file: string): string => `<${proofUrl}/web-7/verify/${file}>`;

describe('where the proof of a batch is on the proof branch (ADR 1879)', () => {
  it('keeps one folder per batch, named by the batch', () => {
    assert.equal(proofFolder('web-7'), 'web-7');
    assert.equal(proofFolder('12-1'), '12-1');
  });

  it('puts a step’s file in the batch’s folder, in a folder of the step', () => {
    assert.equal(
      proofPath('web-7', 'verify', 'shots/1-after.png'),
      'web-7/verify/shots/1-after.png',
    );
    assert.equal(proofPath('web-7', 'verify', 'walkthrough.webm'), 'web-7/verify/walkthrough.webm');
  });

  it('refuses a batch that is no folder name, and a file outside the step’s folder, naming it', () => {
    assert.throws(() => proofFolder('web/7'), refusing('web/7'));
    assert.throws(() => proofFolder('..'), refusing('..'));
    for (const file of [
      '../x.png',
      'shots/../../x.png',
      '/etc/passwd',
      'C:\\x.png',
      'a\\b.png',
      '',
    ]) {
      assert.throws(() => proofPath('web-7', 'verify', file), refusing(file));
    }
    assert.throws(() => proofPath('web-7', '../verify', 'a.png'), refusing('../verify'));
  });

  it('links a file by its place under the proof branch’s address', () => {
    assert.equal(
      proofLink(where, 'shots/1-after.png'),
      `${proofUrl}/web-7/verify/shots/1-after.png`,
    );
  });

  it('encodes each part of a file’s name, so no name changes the address', () => {
    assert.equal(
      proofLink(where, 'shots/a b#c?d%e.png'),
      `${proofUrl}/web-7/verify/shots/a%20b%23c%3Fd%25e.png`,
    );
  });

  it('refuses to link a file outside the step’s folder', () => {
    assert.throws(() => proofLink(where, '../x.png'), refusing('../x.png'));
  });
});

describe('the merge brief’s section for a Lab tech’s report (ADR 1879)', () => {
  it('opens with a title that says it is proof', () => {
    const [title] = proofLines(report, where, told);
    assert.match(title ?? '', /^\*\*Proof/);
  });

  it('lists each claim, in the report’s order, as seen or not seen', () => {
    const claims = proofLines(report, where, told).filter((line) =>
      /^- (?:seen|not seen): /.test(line),
    );
    assert.deepEqual(
      claims.map((line) => line.replace(/^- ((?:not )?seen): .*$/, '$1')),
      ['seen', 'not seen', 'seen'],
    );
    assert.ok(claims[0]?.includes('«Saving shows a spinner»'), claims[0]);
    assert.ok(claims[1]?.includes('«The error text is red»'), claims[1]);
    assert.ok(claims[2]?.includes('«The page needs no reload»'), claims[2]);
  });

  it('links the before screenshot and the after screenshot of a claim', () => {
    const [first] = proofLines(report, where, told).filter((line) => line.includes('Saving shows'));
    assert.ok(first?.includes(linkTo('shots/1-before.png')), first);
    assert.ok(first?.includes(linkTo('shots/1-after.png')), first);
  });

  it('links only the files a claim has', () => {
    const lines = proofLines(report, where, told);
    const notSeen = lines.find((line) => line.includes('The error text is red'));
    assert.ok(notSeen?.includes(linkTo('shots/2-before.png')), notSeen);
    assert.ok(!notSeen?.includes('after'), notSeen);
    const afterOnly = lines.find((line) => line.includes('The page needs no reload'));
    assert.ok(afterOnly?.includes(linkTo('shots/3-after.png')), afterOnly);
    assert.ok(!afterOnly?.includes('before'), afterOnly);
  });

  it('says why a claim was not seen, in the brewer’s words, told', () => {
    const notSeen = proofLines(report, where, told).find((line) => line.startsWith('- not seen: '));
    assert.ok(notSeen?.includes('«It is grey»'), notSeen);
  });

  it('links the one video of the walk-through', () => {
    const video = proofLines(report, where, told).filter((line) =>
      line.includes('walkthrough.webm'),
    );
    assert.equal(video.length, 1);
    assert.ok(video[0]?.includes(linkTo('walkthrough.webm')), video[0]);
  });

  it('has no video line for a text report, and still lists its claims', () => {
    const text: LabTechReport = {
      mode: 'text',
      claims: [{ claim: 'The flag prints json', verdict: 'seen', after: 'out/1-after.txt' }],
    };
    const lines = proofLines(text, where, told);
    assert.ok(!lines.some((line) => /video/i.test(line)), lines.join('\n'));
    assert.ok(
      lines.some((line) => line.startsWith('- seen: ') && line.includes(linkTo('out/1-after.txt'))),
    );
  });

  it('lists no claim as not seen when every one was seen', () => {
    const allSeen: LabTechReport = {
      mode: 'browser',
      claims: [{ claim: 'Saving shows a spinner', verdict: 'seen', after: 'shots/1-after.png' }],
    };
    const lines = proofLines(allSeen, where, told);
    assert.ok(lines.some((line) => line.startsWith('- seen: ')));
    assert.ok(!lines.some((line) => /not seen/.test(line)), lines.join('\n'));
  });

  it('says in one line that only people with access to the Brewery see the files', () => {
    const access = proofLines(report, where, told).filter((line) =>
      /only people with access to the Brewery/i.test(line),
    );
    assert.equal(access.length, 1);
    assert.match(access[0] ?? '', /links/i);
  });

  it('sends every text the brewer wrote through `told`, and every line is one line', () => {
    const seen: string[] = [];
    const lines = proofLines(report, where, (text) => {
      seen.push(text);
      return told(text);
    });
    for (const text of ['Saving shows a spinner', 'The error text is red', 'It is grey']) {
      assert.ok(seen.includes(text), `${text} was not told`);
    }
    for (const line of lines) assert.doesNotMatch(line, /\n/);
  });

  it('keeps a file name from closing its link: the name is encoded, and shown as plain text', () => {
    const tricky: LabTechReport = {
      mode: 'browser',
      claims: [{ claim: 'Saving', verdict: 'seen', after: 'a](javascript:evil)b.png' }],
    };
    const [line] = proofLines(tricky, where, told).filter((each) => each.startsWith('- seen: '));
    assert.ok(line?.includes('%5D'), line);
    assert.doesNotMatch(line ?? '', /\]\(javascript:/);
  });
});
