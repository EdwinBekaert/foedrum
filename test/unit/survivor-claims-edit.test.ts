// A survivor claim whose mutant cannot be run again says so, and names the commit it reads the
// named file at (#1810): the event keeps a survivor's edit squeezed and cut, so its line may no
// longer match the file, which is no verdict of the named test.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { MutantRecord } from '../../src/schemas/events.ts';
import type { Git } from '../../src/workspace/git.ts';
import { gitOk } from '../helpers/brett-mutated.ts';
import {
  claim,
  claimEvents,
  claimGit,
  claimsOver,
  code,
  gaugerAnswering,
  killsSubtraction,
  survivedAdd,
  TEST,
} from '../helpers/survivor-claims.ts';

/** The line as the file holds it, with two spaces, and as the event keeps it, squeezed to one. */
const spaced = "const msg = 'a  b' + x;";
const squeezed = "const msg = 'a b' + x;";
const survivedMsg: MutantRecord = {
  ...survivedAdd,
  original: squeezed,
  replacement: "const msg = 'a b' - x;",
};

/** git whose clone reads `text` for the file at any commit, and answers the rest as `claimGit`. */
const readingBlob =
  (text: string): Git =>
  (cwd, args, options) =>
    args.includes('blob') ? Promise.resolve(gitOk(text)) : claimGit(cwd, args, options);

const whyOf = (ended: AttemptEnd): string => {
  const [answer] = ended.survivorAnswers ?? [];
  assert.equal(answer?.verdict.kind, 'open');
  return answer?.verdict.kind === 'open' ? answer.verdict.why : '';
};

describe('claimed, a survivor whose edit cannot be applied again', () => {
  it('leaves the finding open saying so, and spends no run on the named file', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      events: claimEvents([survivedMsg]),
      git: readingBlob(`${spaced}\n`),
      runs: killsSubtraction,
    });
    const why = whyOf(await end());
    assert.match(
      why,
      /^the survivor's edit cannot be applied again: no line of src\/add\.mjs is the original/,
    );
    assert.doesNotMatch(why, /did not kill/);
    assert.deepStrictEqual(calls, []);
  });

  it('runs the named file when the edit applies to the file as the commit holds it', async () => {
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      git: readingBlob(code),
      runs: killsSubtraction,
    });
    assert.equal((await end()).survivorAnswers?.[0]?.verdict.kind, 'killed');
    assert.equal(calls.length, 2);
  });

  it('goes on to the run when git cannot read the file: the run says what is wrong', async () => {
    // `claimGit` answers no blob read, as git does for a file it cannot read.
    const { end, calls } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      runs: killsSubtraction,
    });
    assert.equal((await end()).survivorAnswers?.[0]?.verdict.kind, 'killed');
    assert.equal(calls.length, 2);
  });
});

describe('claimed, a refused named file', () => {
  it('refuses a file neither Brett’s commit nor the round’s holds, without calling the commit Brett’s alone', async () => {
    const { end } = claimsOver({ runner: gaugerAnswering([claim('test/unit/missing.test.ts')]) });
    const why = whyOf(await end());
    assert.match(
      why,
      /^"test\/unit\/missing\.test\.ts" cannot be run: not in the attempt's commit/,
    );
    assert.doesNotMatch(why, /Brett tested/);
  });

  it('adds no such words to a file that is usable', async () => {
    const { end } = claimsOver({
      runner: gaugerAnswering([claim(TEST)]),
      runs: killsSubtraction,
    });
    const [answer] = (await end()).survivorAnswers ?? [];
    assert.doesNotMatch(JSON.stringify(answer), /the one Brett tested/);
  });
});
