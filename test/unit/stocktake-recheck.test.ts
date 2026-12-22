// A stocktake rechecks the last stocktake of its repository. Pure: the findings file the
// last one left is read back for its commit and the findings still open, and what the Stocktakers
// and the sceptic say of each of them settles whether it is fixed, has moved or stays open. A model
// wrote each claim and each answer, and so did the file's text: a finding is fixed only when a
// Stocktaker claims it and the sceptic confirms it, and no claim or answer that names no earlier
// finding adds one.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type EarlierAnswer,
  type EarlierClaim,
  type ReportFinding,
  readEarlierFindings,
  recheckedFindings,
  stocktakeReport,
} from '../../src/engine/stocktake.ts';

const SHORT = '0123456789ab';
const commit = [SHORT, 'cdef'.repeat(7)].join('');

const finding = (
  more: Partial<ReportFinding> & { needsValidation?: string } = {},
): ReportFinding & { recipe: string; step: string } => ({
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

/** A findings file as the last stocktake wrote it. */
const fileOf = (findings: readonly ReportFinding[], repo = 'acme/api'): string => {
  const input = {
    recipe: 'stocktake',
    repo,
    commit,
    lenses: ['correctness'],
    findings,
    isCommit: () => false,
  };
  return stocktakeReport(input).findingsText;
};

/** `readEarlierFindings` as a batch of `recipe` asks it. */
const readFor: (
  text: string,
  repo: string,
  recipe: string,
) => ReturnType<typeof readEarlierFindings> = readEarlierFindings;
const readOwn = (text: string, repo: string) => readFor(text, repo, 'stocktake');

describe('readEarlierFindings: the last stocktake as its findings file left it (ADR 1881a)', () => {
  it('gives the commit the file names and the findings still open, as the file holds them', () => {
    const open = finding({ what: 'WHAT-open' });
    const read = readOwn(
      fileOf([
        open,
        finding({ what: 'WHAT-refuted', refuted: true }),
        finding({ what: 'WHAT-fixed', fixed: true }),
      ]),
      'acme/api',
    );
    assert.deepEqual(read, { commit: SHORT, findings: [open] });
  });

  it('keeps the open findings in the order of the file, whatever their lens or severity', () => {
    const read = readOwn(
      fileOf([
        finding({ what: 'WHAT-a', severity: 'minor', lens: 'diff/security' }),
        finding({ what: 'WHAT-b', severity: 'blocker' }),
        finding({ what: 'WHAT-c', severity: 'major', lens: 'diff/necessity' }),
      ]),
      'acme/api',
    );
    assert.deepEqual(
      read?.findings.map(({ what }) => what),
      ['WHAT-a', 'WHAT-b', 'WHAT-c'],
    );
  });

  it('gives no finding for a file whose findings are all refuted or fixed, and still the commit', () => {
    const read = readOwn(
      fileOf([finding({ refuted: true }), finding({ what: 'WHAT-fixed', fixed: true })]),
      'acme/api',
    );
    assert.deepEqual(read, { commit: SHORT, findings: [] });
  });

  it('gives the findings of a long file, each once', () => {
    const many = Array.from({ length: 3000 }, (_, at) =>
      finding({ what: `WHAT-${at}`, line: at + 1, refuted: at % 2 === 1 }),
    );
    const read = readOwn(fileOf(many), 'acme/api');
    assert.equal(read?.findings.length, 1500);
    assert.equal(read?.findings[0]?.what, 'WHAT-0');
    assert.equal(read?.findings.at(-1)?.what, 'WHAT-2998');
  });

  it('gives none for the file of another repository, since its findings are about other code', () => {
    assert.equal(readOwn(fileOf([finding()], 'acme/web'), 'acme/api'), undefined);
  });

  const header = (commit: string | undefined) => ({ commit, lenses: [] });
  const body = (more: Record<string, unknown>): string =>
    JSON.stringify({
      repo: 'acme/api',
      recipes: { stocktake: header(SHORT) },
      findings: [finding()],
      ...more,
    });
  /** `body` with `name` as the commit of the stocktake recipe's header. */
  const naming = (name: string | undefined): string =>
    body({ recipes: { stocktake: header(name) } });

  it('reads a well-formed file made by hand as the file of the stocktake', () => {
    assert.equal(readOwn(body({}), 'acme/api')?.commit, SHORT);
  });

  const OTHER = 'ba9876543210';
  const shared = body({
    recipes: { 'security-stocktake': header(OTHER), stocktake: header(SHORT) },
    findings: [
      { ...finding({ what: 'WHAT-security' }), recipe: 'security-stocktake' },
      finding({ what: 'WHAT-general' }),
    ],
  });

  for (const [recipe, at, what] of [
    ['stocktake', SHORT, 'WHAT-general'],
    ['security-stocktake', OTHER, 'WHAT-security'],
  ] as const) {
    it(`gives the commit and the findings of ${recipe} alone from a file two recipes share`, () => {
      const found = readFor(shared, 'acme/api', recipe);
      assert.deepEqual([found?.commit, found?.findings.map((each) => each.what)], [at, [what]]);
    });
  }

  it('reads a recipe whose header the file holds, and none for a recipe without one', () => {
    assert.equal(readOwn(body({}), 'acme/api')?.commit, SHORT);
    assert.equal(readFor(body({}), 'acme/api', 'security-stocktake'), undefined);
  });

  it('gives none for a file written before the findings named their recipe', () => {
    const { recipe: _recipe, ...unnamed } = finding();
    assert.equal(readOwn(body({ findings: [unnamed] }), 'acme/api'), undefined);
    const old = { repo: 'acme/api', commit: SHORT, lenses: [], findings: [unnamed] };
    assert.equal(readOwn(JSON.stringify(old), 'acme/api'), undefined);
  });

  it('gives none for a file whose finding names no step, as one written before findings were by step', () => {
    const { step: _step, ...unstepped } = finding();
    assert.equal(readOwn(body({ findings: [unstepped] }), 'acme/api'), undefined);
  });

  it('gives none for a file whose finding names an empty step, which no step would recheck', () => {
    const stepped = (step: string) => body({ findings: [{ ...finding(), step }] });
    assert.equal(readOwn(stepped('paths'), 'acme/api')?.commit, SHORT);
    assert.equal(readOwn(stepped(''), 'acme/api'), undefined);
  });

  it('keeps the fact a finding that needs validation needs, for the next report of it', () => {
    const open = finding({ needsValidation: 'whether the proxy strips the header' });
    assert.deepEqual(readOwn(fileOf([open]), 'acme/api')?.findings, [open]);
  });

  it('gives none for a file whose finding needs validation and names an empty fact', () => {
    const needing = (needsValidation: string) =>
      body({ findings: [{ ...finding(), needsValidation }] });
    assert.equal(readOwn(needing('FACT'), 'acme/api')?.commit, SHORT);
    assert.equal(readOwn(needing(''), 'acme/api'), undefined);
  });

  for (const name of [
    '--upload-pack=x',
    '',
    'abcdef01234',
    'abcdef0123456',
    'abcdef01234g',
    'ABCDEF012345',
    '../../etc/passwd',
    'HEAD',
    'abcdef012345\n',
    commit,
  ]) {
    it(`gives none for a file that names the commit ${JSON.stringify(name)}, which is not 12 lower-case hexadecimal characters`, () => {
      assert.equal(readOwn(naming(name), 'acme/api'), undefined);
    });
  }

  for (const [why, text] of [
    ['is no JSON', 'not json {'],
    ['is an empty text', ''],
    ['is JSON of another kind', '["findings"]'],
    ['has no findings list', body({ findings: undefined })],
    ['has a finding whose line is no number', body({ findings: [{ ...finding(), line: 'x' }] })],
    ['has a finding with no file', body({ findings: [{ ...finding(), file: undefined }] })],
    [
      'has a finding of an unknown severity',
      body({ findings: [{ ...finding(), severity: 'huge' }] }),
    ],
    ['names no commit', naming(undefined)],
  ] as const) {
    it(`gives none for a file that ${why}`, () => {
      assert.equal(readOwn(text, 'acme/api'), undefined);
    });
  }
});

describe('recheckedFindings: what a recheck makes of each earlier finding (ADR 1881a)', () => {
  const earlier = [
    finding({ what: 'WHAT-one', file: 'src/one.ts', line: 10 }),
    finding({ what: 'WHAT-two', file: 'src/two.ts', line: 20, lens: 'diff/security' }),
    finding({ what: 'WHAT-three', file: 'src/three.ts', line: 30, lens: 'diff/necessity' }),
  ];

  const fixedClaim = (id: number, more: Partial<EarlierClaim> = {}): EarlierClaim => ({
    id,
    state: 'fixed',
    file: 'src/ignored.ts',
    line: 1,
    reason: `CLAIM-${id}`,
    ...more,
  });
  const standing = (id: number, file: string, line: number): EarlierClaim => ({
    id,
    state: 'standing',
    file,
    line,
    reason: `STANDS-${id}`,
  });
  const answer = (id: number, fixed: boolean): EarlierAnswer => ({
    id,
    fixed,
    reason: `ANSWER-${id}`,
  });

  const rechecked = (claims: readonly EarlierClaim[], answers: readonly EarlierAnswer[]) =>
    recheckedFindings(earlier, claims, answers);

  it('marks a finding fixed when a Stocktaker claims it and the sceptic confirms it, keeping where it was and giving the sceptic reason', () => {
    const [one] = rechecked([fixedClaim(1)], [answer(1, true)]);
    assert.deepEqual(one, { ...earlier[0], fixed: true, reason: 'ANSWER-1' });
  });

  it('gives each earlier finding once, in the order it was given, whatever the claims and answers say', () => {
    const found = rechecked(
      [fixedClaim(3), fixedClaim(1)],
      [answer(3, true), answer(2, false), answer(1, true)],
    );
    assert.deepEqual(
      found.map(({ what, fixed }) => [what, fixed]),
      [
        ['WHAT-one', true],
        ['WHAT-two', false],
        ['WHAT-three', true],
      ],
    );
  });

  it('keeps the new file and line of a finding a Stocktaker found standing elsewhere, with all else of the finding', () => {
    const found = rechecked([standing(2, 'src/moved/two.ts', 44)], [answer(2, false)]);
    assert.deepEqual(found[1], {
      ...earlier[1],
      file: 'src/moved/two.ts',
      line: 44,
      fixed: false,
      refuted: false,
      reason: 'ANSWER-2',
    });
    assert.deepEqual([found[0]?.file, found[0]?.line], ['src/one.ts', 10]);
  });

  it('keeps a finding found standing where it was at its place, open', () => {
    const found = rechecked([standing(1, 'src/one.ts', 10)], [answer(1, false)]);
    assert.deepEqual(
      [found[0]?.file, found[0]?.line, found[0]?.fixed, found[0]?.refuted],
      ['src/one.ts', 10, false, false],
    );
  });

  it('leaves open a finding a Stocktaker claims fixed and the sceptic does not confirm, at the place it was', () => {
    const found = rechecked([fixedClaim(1, { file: 'src/else.ts', line: 99 })], [answer(1, false)]);
    assert.deepEqual(
      [found[0]?.file, found[0]?.line, found[0]?.fixed, found[0]?.refuted],
      ['src/one.ts', 10, false, false],
    );
  });

  it('leaves open a finding a Stocktaker claims fixed and the sceptic never answered', () => {
    const found = rechecked([fixedClaim(1)], []);
    assert.equal(found[0]?.fixed, false);
    assert.equal(found[0]?.what, 'WHAT-one');
    assert.match(found[0]?.reason ?? '', /\S/);
  });

  it('leaves open a finding the sceptic says is fixed when no Stocktaker claimed it, so the sceptic alone closes none', () => {
    const found = rechecked([], [answer(1, true)]);
    assert.equal(found[0]?.fixed, false);
  });

  it('leaves open a finding of the earlier stocktake that nobody rechecked, as it was, with a reason that says so', () => {
    const found = rechecked([], []);
    assert.deepEqual(
      found.map(({ fixed, refuted }) => [fixed, refuted]),
      [
        [false, false],
        [false, false],
        [false, false],
      ],
    );
    assert.deepEqual(
      found.map(({ file, line }) => [file, line]),
      [
        ['src/one.ts', 10],
        ['src/two.ts', 20],
        ['src/three.ts', 30],
      ],
    );
    assert.match(found[0]?.reason ?? '', /\S/);
    assert.notEqual(found[0]?.reason, earlier[0]?.reason);
  });

  it('does not close a finding when one Stocktaker claims it fixed and another found it standing', () => {
    const found = rechecked([fixedClaim(1), standing(1, 'src/one.ts', 10)], [answer(1, true)]);
    assert.equal(found[0]?.fixed, false);
  });

  it('does not close a finding when the sceptic confirms it fixed once and denies it once', () => {
    const found = rechecked([fixedClaim(1)], [answer(1, true), answer(1, false)]);
    assert.equal(found[0]?.fixed, false);
  });

  it('adds no finding for a claim or an answer that names no earlier finding', () => {
    const found = rechecked(
      [fixedClaim(0), fixedClaim(4), fixedClaim(-1), fixedClaim(1.5), fixedClaim(Number.NaN)],
      [
        answer(0, true),
        answer(4, true),
        answer(-1, true),
        answer(1.5, true),
        answer(2 ** 53, true),
      ],
    );
    assert.equal(found.length, 3);
    assert.deepEqual(
      found.map(({ fixed }) => fixed),
      [false, false, false],
    );
  });

  it('gives no finding for no earlier finding, whatever is claimed and answered', () => {
    assert.deepEqual(recheckedFindings([], [fixedClaim(1)], [answer(1, true)]), []);
  });

  it('keeps the lens, severity, confidence, what and example of every finding, fixed or not', () => {
    const found = rechecked([fixedClaim(2)], [answer(2, true)]);
    for (const [at, each] of found.entries()) {
      const was = earlier[at];
      assert.deepEqual(
        [each.lens, each.severity, each.confidence, each.what, each.example],
        [was?.lens, was?.severity, was?.confidence, was?.what, was?.example],
      );
    }
  });

  it('settles a long list of earlier findings, each once', () => {
    const many = Array.from({ length: 3000 }, (_, at) =>
      finding({ what: `WHAT-${at}`, line: at + 1 }),
    );
    const found = recheckedFindings(
      many,
      many.map((_, at) => fixedClaim(at + 1)),
      many.map((_, at) => answer(at + 1, at % 2 === 0)),
    );
    assert.equal(found.length, 3000);
    assert.equal(found.filter(({ fixed }) => fixed === true).length, 1500);
    assert.equal(found[2999]?.what, 'WHAT-2999');
  });
});
