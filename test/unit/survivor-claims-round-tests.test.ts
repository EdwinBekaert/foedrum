// A survivor claim that names a test file the Gauger's round itself changed or added (#1931): the
// engine judges that file at the round's own commit, which holds the round's tests, and a file the
// round left alone at the commit Brett tested, as before. A fake git that holds Brett's commit, the
// round's start and its tip, fake scratch trees and a fake test run, as the other claim tests have.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TestRunEnd } from '../../src/checks/check-runner.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { SurvivorAnswer } from '../../src/engine/survivors.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import { HEAD } from '../helpers/brett-mutated.ts';
import {
  baseline,
  claim,
  claimEvents,
  claimGitWith,
  claimsOver,
  type Edited,
  GAUGER_TIP,
  gaugerAnswering,
  killsSubtractionAt,
  ran,
  survivedAdd,
  TEST,
} from '../helpers/survivor-claims.ts';

/** A test file Brett's commit holds, which the round leaves alone in the tests that say so. */
const OTHER = 'test/unit/other.test.ts';
/** A test file only the round's commit holds. */
const ADDED = 'test/unit/added.test.ts';

const survivedClamp: MutantRecord = {
  file: 'src/add.mjs',
  line: 2,
  description: 'clamp at ten',
  original: 'export const clamp = (n) => (n > 10 ? 10 : n);',
  replacement: 'export const clamp = (n) => (n >= 10 ? 10 : n);',
  verdict: { kind: 'survived' },
  durationMs: 0,
};

/** The one answer a test expects, or fails. */
const only = (ended: AttemptEnd): SurvivorAnswer => {
  const [answer, ...rest] = ended.survivorAnswers ?? [];
  assert.ok(answer !== undefined && rest.length === 0, JSON.stringify(ended.survivorAnswers));
  return answer;
};

const killed = (test: string, line = 1): SurvivorAnswer => ({
  file: 'src/add.mjs',
  line,
  test,
  verdict: { kind: 'killed', by: 'adds two numbers' },
});

describe('claimed, a test file the round itself changed', () => {
  it('judges a fixed claim on a test file the round itself changed at the round’s own commit', async () => {
    // The #386 case: the file exists at Brett's commit and kills the mutant only with the round's
    // new case in it, which only the round's commit holds.
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: claimGitWith({ changed: [TEST] }),
      runs: killsSubtractionAt(GAUGER_TIP),
    });
    assert.deepStrictEqual((await end()).survivorAnswers, [killed(TEST)]);
  });

  it('runs the unmutated file and the mutant, each in a tree at the round’s commit', async () => {
    const { end, calls, opened } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: claimGitWith({ changed: [TEST] }),
      runs: killsSubtractionAt(GAUGER_TIP),
    });
    await end();
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [GAUGER_TIP, GAUGER_TIP],
    );
    assert.deepStrictEqual(
      calls.map(({ scope }) => scope?.files),
      [[TEST], [TEST]],
    );
  });

  it('leaves the attempt succeeded when the file, as the round changed it, kills the mutant', async () => {
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: claimGitWith({ changed: [TEST] }),
      runs: killsSubtractionAt(GAUGER_TIP),
    });
    assert.equal((await end()).ending.kind, 'succeeded');
  });

  it('keeps the finding open when the file, as the round changed it, still kills nothing', async () => {
    const { end, opened } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: claimGitWith({ changed: [TEST] }),
      runs: () => ran(baseline),
    });
    const { verdict } = only(await end());
    assert.equal(verdict.kind, 'open');
    assert.match(
      verdict.kind === 'open' ? verdict.why : '',
      /did not kill the mutant: it survived/,
    );
    // The verdict is the round's commit's: no tree of Brett's commit was judged instead.
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [GAUGER_TIP, GAUGER_TIP],
    );
  });
});

describe('claimed, a test file only the round holds', () => {
  it('judges a test file the round added, which Brett’s commit lacks, at the round’s own commit', async () => {
    const { end, opened } = claimsOver({
      runner: gaugerAnswering([claim(ADDED)]),
      git: claimGitWith({ added: [ADDED] }),
      runs: killsSubtractionAt(GAUGER_TIP),
    });
    const ended = await end();
    assert.deepStrictEqual(ended.survivorAnswers, [killed(ADDED)]);
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [GAUGER_TIP, GAUGER_TIP],
    );
  });

  it('refuses the same file when the round did not add it, so the refusal is the commit’s', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(ADDED)]),
      git: claimGitWith({ changed: [TEST] }),
      runs: killsSubtractionAt(GAUGER_TIP),
    });
    const { verdict } = only(await end());
    assert.equal(verdict.kind, 'open');
    assert.match(verdict.kind === 'open' ? verdict.why : '', /not in the attempt's commit/);
    assert.deepStrictEqual(calls, []);
  });
});

describe('claimed, a test file the round left alone', () => {
  it('keeps judging a test file the round did not change at Brett’s commit, when it changed another one', async () => {
    const { end, opened } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: claimGitWith({ changed: [OTHER] }),
      runs: killsSubtractionAt(HEAD),
    });
    const ended = await end();
    assert.deepStrictEqual(ended.survivorAnswers, [killed(TEST)]);
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [HEAD, HEAD],
    );
  });

  it('keeps judging a test file at Brett’s commit when the round committed no test at all', async () => {
    const { end, opened } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: claimGitWith(),
      runs: killsSubtractionAt(HEAD),
    });
    assert.deepStrictEqual((await end()).survivorAnswers, [killed(TEST)]);
    assert.deepStrictEqual(
      opened.map(({ commit }) => commit),
      [HEAD, HEAD],
    );
  });
});

describe('claimed, claims on a changed file and on a file left alone in one round', () => {
  it('judges each claim at the commit its own file stands at', async () => {
    const hurts = ran({ ...baseline, 'adds two numbers': 'failed' });
    // The changed file kills the add mutant at the round's commit only, the other file the clamp
    // mutant at Brett's commit only: each claim is killed only when its file is judged where it is.
    const runs = (edit: Edited | undefined, _scope: unknown, commit: string): TestRunEnd => {
      if (commit === GAUGER_TIP && edit?.content.includes('a - b') === true) return hurts;
      if (commit === HEAD && edit?.content.includes('n >= 10') === true) return hurts;
      return ran(baseline);
    };
    const { end, opened } = claimsOver({
      runner: gaugerAnswering([claim(TEST, 1), claim(OTHER, 2)]),
      events: claimEvents([survivedAdd, survivedClamp]),
      git: claimGitWith({ changed: [TEST] }),
      runs,
    });
    const ended = await end();
    assert.deepStrictEqual(ended.survivorAnswers, [killed(TEST, 1), killed(OTHER, 2)]);
    assert.equal(ended.ending.kind, 'succeeded');
    const mutantTrees = opened.flatMap(({ commit, edit }) => (edit === undefined ? [] : [commit]));
    assert.deepStrictEqual(mutantTrees, [GAUGER_TIP, HEAD]);
    const unmutatedTrees = opened.flatMap(({ commit, edit }) =>
      edit === undefined ? [commit] : [],
    );
    assert.deepStrictEqual(unmutatedTrees, [GAUGER_TIP, HEAD]);
  });
});
