// What a push the remote refuses comes back as, with real git (ADR 0507): a bare origin, the
// user's clone and another clone that moves the bottle branch, so that the line the push parses is
// the one git prints, not one written by hand.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { removeTree } from '../../src/platform/remove.ts';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import { runGit } from '../../src/workspace/git.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const bottle = 'foedrum/acme.brewery/12-1/acme.app';

describe('a push the remote refuses, with real git', () => {
  let dir: TempDir;
  let origin: string;
  let user: string;
  let other: string;
  let runs = 0;

  before(() => {
    dir = makeTempDir('branch-push-refusal');
  });
  after(() => removeTree(dir.path));
  beforeEach(() => {
    const run = join(dir.path, String(++runs));
    origin = join(run, 'origin.git');
    user = join(run, 'user');
    other = join(run, 'other');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    git(dir.path, ['clone', '-q', origin, user]);
    git(user, ['commit', '-q', '--allow-empty', '-m', 'Start']);
    git(user, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    git(dir.path, ['clone', '-q', origin, other]);
  });

  /** A commit on top of the start in the clone, which the other clone does not have. */
  const commitIn = (clone: string, message: string): string => {
    git(clone, ['commit', '-q', '--allow-empty', '-m', message]);
    return git(clone, ['rev-parse', 'HEAD']).trim();
  };
  const tipOf = (): string => git(origin, ['rev-parse', `refs/heads/${bottle}`]).trim();
  const push = () => openBranchPush({ git: runGit, clone: user });
  /** The tip an ended batch left, from the other clone. */
  const leave = (message: string): string => {
    const left = commitIn(other, message);
    git(other, ['push', '-q', '-f', 'origin', `HEAD:refs/heads/${bottle}`]);
    return left;
  };

  it('pushes over the tip the lease names, and answers nothing', async () => {
    const left = leave('Left by an ended batch');
    const ours = commitIn(user, 'Ours');
    assert.equal(await push().replace(ours, bottle, left), undefined);
    assert.equal(tipOf(), ours);
  });

  it("answers with git's rejected line when the branch moved after the lease was read", async () => {
    const left = leave('Left by an ended batch');
    const ours = commitIn(user, 'Ours');
    const moved = commitIn(other, 'Pushed after the check');
    git(other, ['push', '-q', '-f', 'origin', `HEAD:refs/heads/${bottle}`]);
    const answer = await push().replace(ours, bottle, left);
    assert.match(
      answer?.rejected ?? '',
      /^! \[(remote )?rejected\] .*-> foedrum\/acme\.brewery\/12-1/,
    );
    assert.equal(tipOf(), moved);
  });

  it("answers with git's rejected line for a push that is no fast-forward", async () => {
    const left = leave('Left by an ended batch');
    const ours = commitIn(user, 'Ours');
    const answer = await push().push(ours, bottle);
    assert.match(
      answer?.rejected ?? '',
      /^! \[(remote )?rejected\] .*-> foedrum\/acme\.brewery\/12-1/,
    );
    assert.equal(tipOf(), left);
  });
});
