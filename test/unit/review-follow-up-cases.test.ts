// The cases of a follow-up review beside its specification: a git that cannot say whether the
// commit read last is in the history, an answer with no list of answers, and a problem with no
// line. Through runCli and runServe on a fake GitHub, and the pure parts directly; no process
// starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { reviewPrompt } from '../../src/brewers/review-session.ts';
import { reviewSessionOf } from '../../src/cli/serve-review.ts';
import { reviewEnd } from '../../src/engine/review-record.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { reviewRecord, reviewStream, verdictBrewery } from '../helpers/review-verdict.ts';

const H1 = '1a2b3c4d'.repeat(5);
const H2 = '5e6f7a8b'.repeat(5);
const BASE = 'b'.repeat(40);

describe('a follow-up review, beside its specification', () => {
  const w = verdictBrewery();

  /** Whether the clone has no object of the commit read last. */
  let absent = false;
  beforeEach(() => {
    absent = false;
  });

  /** git that fails to compare two commits. */
  const git = () =>
    fakeGit((cwd, args) => {
      if (args.includes('cat-file') && absent) return { code: 1, stdout: '', stderr: '' };
      if (args.includes('diff')) return ok('src/price.js\0');
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('--is-ancestor')) {
        return { code: 128, stdout: '', stderr: 'fatal: bad object\n' };
      }
      if (args.includes('merge-base') || args.includes('rev-parse')) return ok(`${BASE}\n`);
      return undefined;
    }).git;

  const run = async (): Promise<void> => {
    const running: Promise<unknown>[] = [];
    const session = reviewSessionOf({
      setup: w.f.setup,
      git: git(),
      platform: 'linux',
      setupExec: async () => assert.fail('the repository has no setup'),
      exec: async () => {
        const answered = { type: 'result', structured_output: reviewRecord() };
        const stdout = `${reviewStream}\n${JSON.stringify(answered)}\n`;
        return { exitCode: 0, stdout, stderr: '', output: '' };
      },
    });
    await w.serve(
      {
        reviewSession: (request, signal) => {
          const result = session(request, signal);
          running.push(result);
          return result;
        },
      },
      {
        each: async () => {
          await Promise.all(running);
        },
      },
    );
  };

  /** A full review of one head, then a follow-up of the next, run; what `--show` then prints. */
  const followedUp = async (): Promise<string> => {
    await w.serve();
    w.pushByHand(H1);
    await w.serve();
    assert.equal((await w.cli(['review', w.target()])).exitCode, 0);
    await run();
    w.pushByHand(H2);
    await w.serve();
    assert.equal((await w.cli(['review', w.target(), '--follow-up'])).exitCode, 0);
    await run();
    return w.show();
  };

  it('asks for a full review when the clone no longer holds the commit read last', async () => {
    absent = true;

    const shown = await followedUp();

    assert.match(shown, /1a2b3c4d1 read last is no longer in the branch's history/);
    assert.match(shown, /ask for a full review/);
  });

  it('fails with what git said when it cannot compare the commits', async () => {
    const shown = await followedUp();

    assert.match(shown, /git merge-base failed: fatal: bad object/);
    // Only a rewritten history asks for a full review.
    assert.doesNotMatch(shown, /ask for a full review/);
  });

  it('records each problem asked about as not answered when the record has no answers', () => {
    const end = reviewEnd(
      { kind: 'done', changed: [], record: reviewRecord(), stream: '' },
      undefined,
      () => false,
      [2, 5],
    );

    assert.equal(end.kind, 'done');
    assert.deepEqual(end.kind === 'done' && [end.answers, end.unanswered], [[], [2, 5]]);
  });

  it('gives a problem with no line by its file alone', () => {
    const prompt = reviewPrompt({
      issue: 'the issue',
      pullRequest: 'the pull request',
      comments: [],
      brief: 'the brief',
      followUp: {
        since: H1,
        problems: [
          {
            number: 3,
            path: 'src/price.js',
            what: 'no rounding',
            evidence: 'ran it',
            confidence: 0.5,
            checked: 'read',
          },
        ],
      },
    });

    assert.ok(prompt.includes('Problem 3, src/price.js: no rounding\nEvidence: ran it'), prompt);
  });
});
