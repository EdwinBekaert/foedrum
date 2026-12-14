// What graphGit answers for a revision it does not hold, in git's words, for the commands and forms
// the commit count sends (src/workspace/attempt-commits-git.ts, src/workspace/clone-git.ts).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { graphGit } from '../helpers/attempt-graph-git.ts';

// Commits are told apart by a digit, built at run time, never written as a literal.
const sha = (digit: string): string => digit.repeat(40);

const BASE = sha('1');
const TIP = sha('2');
const MISSING = sha('9');
const BRANCH = 'refs/heads/foedrum/12-1/implement-1';
const GONE = 'refs/heads/foedrum/12-1/implement-2';

const fake = () =>
  graphGit({ [BASE]: { parents: [] }, [TIP]: { parents: [BASE] } }, { [BRANCH]: TIP }).git;

const refused = (stderr: string) => ({ code: 128, stdout: '', stderr: `${stderr}\n` });

describe('graphGit refuses a revision it does not hold in git words', () => {
  it('refuses a range from a commit it does not hold as an invalid revision range', async () => {
    const git = fake();
    for (const args of [
      ['rev-list', '--merges', `${MISSING}..${BRANCH}`],
      ['rev-list', '--count', `${MISSING}..${BRANCH}`],
    ]) {
      assert.deepEqual(
        await git('/clone', args, undefined),
        refused(`fatal: Invalid revision range ${MISSING}..${BRANCH}`),
      );
    }
  });

  it('refuses a range to a ref it does not hold as an ambiguous argument', async () => {
    assert.deepEqual(
      await fake()('/clone', ['rev-list', '--count', `${BASE}..${GONE}`], undefined),
      refused(
        `fatal: ambiguous argument '${BASE}..${GONE}': unknown revision or path not in the working tree.`,
      ),
    );
  });

  it('refuses a range read from stdin from a commit it does not hold as an invalid revision range', async () => {
    const stdin = `${MISSING}..${BRANCH}\n`;
    assert.deepEqual(
      await fake()('/clone', ['rev-list', '--count', '--stdin'], { stdin }),
      refused(`fatal: Invalid revision range ${MISSING}..${BRANCH}`),
    );
  });

  it('refuses a range read from stdin to a ref it does not hold as a bad revision', async () => {
    const stdin = `${BASE}..${GONE}\n`;
    assert.deepEqual(
      await fake()('/clone', ['rev-list', '--count', '--stdin'], { stdin }),
      refused(`fatal: bad revision '${BASE}..${GONE}'`),
    );
  });

  it('refuses an exclusion read from stdin of a commit it does not hold as a bad object', async () => {
    const stdin = `${BASE}..${BRANCH}\n^${MISSING}\n`;
    assert.deepEqual(
      await fake()('/clone', ['rev-list', '--count', '--stdin'], { stdin }),
      refused(`fatal: bad object ${MISSING}`),
    );
  });

  // git answers a full sha it lacks outside a range as a bad object, whether given as an argument
  // or piped, excluded or not.
  for (const [what, args, stdin] of [
    ['an exclusion given as an argument', ['rev-list', '--count', TIP, `^${MISSING}`], undefined],
    ['a piped commit that is no exclusion', ['rev-list', '--count', '--stdin'], `${MISSING}\n`],
  ] as const) {
    it(`refuses ${what} it does not hold as a bad object`, async () => {
      assert.deepEqual(
        await fake()('/clone', args, stdin === undefined ? undefined : { stdin }),
        refused(`fatal: bad object ${MISSING}`),
      );
    });
  }

  it('refuses a piped exclusion of a ref it does not hold, but not as a bad object', async () => {
    const stdin = `${TIP}\n^${GONE}\n`;
    const result = await fake()('/clone', ['rev-list', '--count', '--stdin'], { stdin });
    assert.equal(result.code, 128);
    assert.doesNotMatch(result.stderr, /bad object/);
  });

  it('refuses merge-base --is-ancestor of a commit it does not hold as no valid commit name', async () => {
    assert.deepEqual(
      await fake()('/clone', ['merge-base', '--is-ancestor', MISSING, BRANCH], undefined),
      refused(`fatal: Not a valid commit name ${MISSING}`),
    );
  });

  it('refuses merge-base --is-ancestor of a ref it does not hold as no valid object name', async () => {
    assert.deepEqual(
      await fake()('/clone', ['merge-base', '--is-ancestor', BASE, GONE], undefined),
      refused(`fatal: Not a valid object name ${GONE}`),
    );
  });
});
