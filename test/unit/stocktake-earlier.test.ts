// What a batch records of the last stocktake of its repository (ADR 1881a), apart from the driver: the
// commit comes back from the clone in full, and only as a full sha, since the record parses it as one.
// What cannot be rechecked gives none. The report's tally counts what the sceptic refuted and what a
// recheck found fixed apart. Pure, with a fake source and a fake resolution: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  earlierStocktake,
  type ReportFinding,
  type StocktakeSource,
  stocktakeReport,
} from '../../src/engine/stocktake.ts';

const SHORT = 'abcdef012345';
const FULL = [SHORT, '6789'.repeat(7)].join('');

const finding = (more: Partial<ReportFinding> = {}): ReportFinding => ({
  lens: 'diff/security',
  file: 'src/wait.ts',
  line: 13,
  severity: 'major',
  what: 'a wait with no deadline',
  example: 'a peer that never answers holds the batch for ever',
  confidence: 0.8,
  refuted: false,
  fixed: false,
  reason: 'no check before it',
  ...more,
});

const fileText = JSON.stringify({
  repo: 'acme/web',
  commit: SHORT,
  lenses: ['diff/security'],
  findings: [finding()],
});

const sourceOf = (earlier: string | undefined): StocktakeSource => ({
  orderText: async () => 'acme/web\n',
  earlierText: async () => earlier,
});

describe('earlierStocktake: the last stocktake as a batch records it (ADR 1881a)', () => {
  it('gives the commit as the clone resolved it and the findings the file holds', async () => {
    const asked: string[] = [];
    const earlier = await earlierStocktake(sourceOf(fileText), 'acme/web', async (prefix) => {
      asked.push(prefix);
      return FULL;
    });
    assert.deepEqual(earlier, { commit: FULL, findings: [finding()] });
    assert.deepEqual(asked, [SHORT]);
  });

  it('gives none, and asks no clone, when the repository has no findings file', async () => {
    const asked: string[] = [];
    const earlier = await earlierStocktake(sourceOf(undefined), 'acme/web', async (prefix) => {
      asked.push(prefix);
      return FULL;
    });
    assert.equal(earlier, null);
    assert.deepEqual(asked, []);
  });

  it('gives none when the clone holds no commit of that name', async () => {
    assert.equal(
      await earlierStocktake(sourceOf(fileText), 'acme/web', async () => undefined),
      null,
    );
  });

  for (const answer of ['', 'HEAD', SHORT, `${FULL}\n`, FULL.toUpperCase(), 'f'.repeat(64)]) {
    it(`gives none when the clone answers ${JSON.stringify(answer)}, which is no full commit sha`, async () => {
      assert.equal(
        await earlierStocktake(sourceOf(fileText), 'acme/web', async () => answer),
        null,
      );
    });
  }
});

describe('stocktakeReport: what the comment counts of the findings that are gone (ADR 1881a)', () => {
  const tallyOf = (findings: readonly ReportFinding[]): string =>
    stocktakeReport({
      repo: 'acme/web',
      commit: FULL,
      lenses: ['diff/security'],
      findings,
      isCommit: () => false,
    }).comment;

  it('counts the findings the sceptic refuted and the findings found fixed apart, beside the ones that stand', () => {
    const comment = tallyOf([
      finding({ what: 'WHAT-stands' }),
      finding({ what: 'WHAT-refuted-1', refuted: true }),
      finding({ what: 'WHAT-refuted-2', refuted: true }),
      finding({ what: 'WHAT-fixed', fixed: true }),
    ]);
    assert.match(
      comment,
      /Findings that stand, worst first: 1, and 2 refuted by the sceptic, 1 found fixed\./,
    );
  });

  it('counts both when none stands', () => {
    const comment = tallyOf([finding({ refuted: true }), finding({ fixed: true })]);
    assert.match(comment, /No findings stand: 1 refuted by the sceptic, 1 found fixed\./);
  });
});
