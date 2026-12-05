// How far the Brewery's checkout is behind origin's main, and the one line that says it (#1376):
// the fetch serve makes at its start, and the read `foedrum status` makes of what that fetch left.
// A fake git answers fetch and rev-list; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { behindLine, fetchBehind, readBehind } from '../../src/workspace/checkout-behind.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';

const CHECKOUT = '/work/brewery';
const BEHIND_41 =
  'this checkout is 41 commits behind origin/main: pull and restart serve to run them';

/** A git that answers the fetch and the count of commits, and anything else with success. */
const answering = (answers: { fetch?: GitResult; behind?: GitResult }) =>
  fakeGit((_cwd, args) => {
    if (args.includes('fetch')) return answers.fetch ?? ok();
    if (args.includes('rev-list')) return answers.behind ?? ok('0\n');
    return undefined;
  });

const fetches = (calls: readonly string[][]) => calls.filter((call) => call.includes('fetch'));
const counts = (calls: readonly string[][]) => calls.filter((call) => call.includes('rev-list'));

describe('behindLine', () => {
  it('names how many commits the checkout is behind origin/main and what to do', () => {
    assert.equal(behindLine(41), BEHIND_41);
  });

  it('says one commit, not "1 commits"', () => {
    assert.equal(
      behindLine(1),
      'this checkout is 1 commit behind origin/main: pull and restart serve to run it',
    );
  });

  it('says nothing for a checkout that is 0 commits behind', () => {
    assert.equal(behindLine(0), undefined);
  });
});

describe('readBehind: the count from the last fetch, with no fetch of its own', () => {
  it('says how far the checkout is behind the remote ref it finds', async () => {
    const { git } = answering({ behind: ok('41\n') });
    assert.equal(await readBehind(git, CHECKOUT), BEHIND_41);
  });

  it('counts in the checkout, against origin/main, and runs no fetch', async () => {
    const { git, calls } = answering({ behind: ok('41\n') });
    await readBehind(git, CHECKOUT);
    assert.deepEqual(fetches(calls), []);
    const [count, ...more] = counts(calls);
    assert.equal(more.length, 0);
    assert.equal(count?.[0], CHECKOUT);
    assert.ok(count?.join(' ').includes('origin/main'), String(count));
  });

  it('reads nothing to say from a count of 0', async () => {
    const { git } = answering({ behind: ok('0\n') });
    assert.equal(await readBehind(git, CHECKOUT), undefined);
  });

  it('says nothing, and does not throw, when the remote ref cannot be read: nothing was fetched yet', async () => {
    const { git } = answering({
      behind: failed("fatal: ambiguous argument 'HEAD..origin/main': unknown revision\n"),
    });
    assert.equal(await readBehind(git, CHECKOUT), undefined);
  });

  it('says nothing, and does not throw, when git cannot start', async () => {
    const git: Git = async () => {
      throw new Error('spawn git ENOENT');
    };
    assert.equal(await readBehind(git, CHECKOUT), undefined);
  });
});

describe("fetchBehind: serve's fetch at its start", () => {
  it("fetches origin's main in the checkout, then says how far the checkout is behind", async () => {
    const { git, calls } = answering({ behind: ok('41\n') });
    assert.equal(await fetchBehind(git, CHECKOUT), BEHIND_41);
    const [fetch, ...more] = fetches(calls);
    assert.equal(more.length, 0);
    assert.equal(fetch?.[0], CHECKOUT);
    assert.ok(fetch?.includes('origin') && fetch.includes('main'), String(fetch));
  });

  it('counts after the fetch, never before it', async () => {
    const { git, calls } = answering({ behind: ok('3\n') });
    await fetchBehind(git, CHECKOUT);
    const order = calls.map((call) =>
      call.includes('fetch') ? 'fetch' : call.includes('rev-list') ? 'count' : 'other',
    );
    assert.ok(order.indexOf('fetch') >= 0, order.join());
    assert.ok(order.indexOf('count') > order.indexOf('fetch'), order.join());
  });

  it('names the number the count gave', async () => {
    const { git } = answering({ behind: ok('7\n') });
    assert.match(
      (await fetchBehind(git, CHECKOUT)) ?? '',
      /^this checkout is 7 commits behind origin\/main/,
    );
  });

  it('says nothing after a fetch that leaves a count of 0', async () => {
    const { git } = answering({ behind: ok('0\n') });
    assert.equal(await fetchBehind(git, CHECKOUT), undefined);
  });

  it("says that the fetch failed, in one line with git's reason, and not that it is behind", async () => {
    const { git } = answering({
      fetch: failed(
        "fatal: unable to access 'https://github.com/acme/brewery.git/': Could not resolve host\nhint: more\n",
      ),
      behind: ok('41\n'),
    });
    const line = await fetchBehind(git, CHECKOUT);
    assert.ok(line !== undefined, 'a failed fetch says so');
    assert.equal(line.includes('\n'), false, line);
    assert.match(line, /fetch/i);
    assert.ok(line.includes('Could not resolve host'), line);
    assert.doesNotMatch(line, /commits? behind/);
  });

  it('says that the fetch failed when git was killed before it exited', async () => {
    const { git } = answering({ fetch: { code: null, stdout: '', stderr: '' } });
    const line = await fetchBehind(git, CHECKOUT);
    assert.ok(line !== undefined, 'a fetch that did not finish says so');
    assert.equal(line.includes('\n'), false, line);
    assert.match(line, /fetch/i);
  });

  it('says that the fetch failed when git cannot start, and does not reject', async () => {
    const git: Git = async () => {
      throw new Error('spawn git ENOENT');
    };
    const line = await fetchBehind(git, CHECKOUT);
    assert.ok(line !== undefined, 'a git that cannot start says so');
    assert.equal(line.includes('\n'), false, line);
    assert.match(line, /fetch/i);
    assert.ok(line.includes('spawn git ENOENT'), line);
  });
});
