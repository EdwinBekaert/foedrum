// The worktrees of the learning branches (#1906): the writeLearnings action and the stocktake's
// findings file each write a branch in a clone of its repository, so each branch keeps a worktree of
// its own, opened at the tip the remote holds for it or at the base's, after a fetch. A fake git
// holds the remote's branches and the worktrees; no process starts.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openLearningWorktrees } from '../../src/workspace/learning-worktrees-git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import {
  COMMITTED,
  callsOf,
  DEVELOP,
  type LearningGitOptions,
  learningGit,
  MAIN,
} from '../helpers/learning-git.ts';

const BRANCH = 'foedrum/acme.brewery/12-1/acme.web';
const OTHER = 'foedrum/audits/stocktake';
const REMOTE_TIP = 'e'.repeat(40);

describe('openLearningWorktrees', () => {
  const nextFolder = suiteFolders('learning-worktrees');
  let workRoot: string;
  let clone: string;
  beforeEach(() => {
    workRoot = nextFolder();
    clone = join(workRoot, 'acme.web', 'clone.git');
  });

  const opener = (git: LearningGitOptions = {}, base = 'origin/main') => {
    const made = learningGit(git);
    const worktrees = openLearningWorktrees({
      git: made.git,
      workRoot,
      repo: 'acme/web',
      clone,
      base,
    });
    return { ...made, worktrees };
  };
  const inside = (folder: string, path: string): boolean => {
    const found = relative(folder, path);
    return found !== '' && !found.startsWith('..') && !isAbsolute(found);
  };

  describe('open', () => {
    it("fetches the clone's origin, then adds the worktree at the tip of the base while the remote has no such branch", async () => {
      const { worktrees, calls, added: made } = opener();
      const path = await worktrees.open(BRANCH);
      const fetched = calls.findIndex(([cwd, command]) => cwd === clone && command === 'fetch');
      const added = calls.findIndex(([, command, sub]) => command === 'worktree' && sub === 'add');
      assert.ok(fetched >= 0, 'no fetch ran in the clone');
      assert.ok(calls[fetched]?.includes('origin'), JSON.stringify(calls[fetched]));
      assert.ok(
        added > fetched,
        `the worktree was added before the fetch: ${JSON.stringify(calls)}`,
      );
      assert.equal(calls[added]?.[0], clone);
      assert.ok(existsSync(path), `${path} was not made`);
      assert.equal(made.get(path)?.at, MAIN);
    });

    it('adds the worktree at the base the destination names', async () => {
      const { worktrees, added } = opener({ remote: { develop: DEVELOP } }, 'origin/develop');
      const path = await worktrees.open(BRANCH);
      assert.equal(added.get(path)?.at, DEVELOP);
    });

    it('adds the worktree at the tip the remote holds for the branch, so a retried attempt builds on what the first pushed', async () => {
      const { worktrees, added } = opener({ remote: { [BRANCH]: REMOTE_TIP } });
      const path = await worktrees.open(BRANCH);
      assert.equal(added.get(path)?.at, REMOTE_TIP);
    });

    it('starts a branch the remote lacks at the base, though another branch of the remote has a tip', async () => {
      const { worktrees, added } = opener({ remote: { [OTHER]: REMOTE_TIP } });
      const path = await worktrees.open(BRANCH);
      assert.equal(added.get(path)?.at, MAIN);
    });

    it('starts a branch the remote has deleted at the base, though the clone still tracks its old tip', async () => {
      const { worktrees, added } = opener({ stale: { [BRANCH]: REMOTE_TIP } });
      const path = await worktrees.open(BRANCH);
      assert.equal(added.get(path)?.at, MAIN);
    });

    it('gives the same path to a branch opened again after its first open ended, and fetches and adds its worktree again, so nothing a refused push left stays', async () => {
      const { worktrees, calls } = opener();
      const first = await worktrees.open(BRANCH);
      const second = await worktrees.open(BRANCH);
      assert.equal(second, first);
      assert.equal(callsOf(calls, 'fetch').length, 2);
      assert.equal(
        calls.filter(([, command, sub]) => command === 'worktree' && sub === 'add').length,
        2,
      );
    });

    it('adds one worktree for a branch opened twice at once', async () => {
      const { worktrees, calls } = opener();
      const [first, second] = await Promise.all([worktrees.open(BRANCH), worktrees.open(BRANCH)]);
      assert.equal(second, first);
      assert.equal(
        calls.filter(([, command, sub]) => command === 'worktree' && sub === 'add').length,
        1,
      );
    });

    it('gives each branch a worktree of its own, in the work root and outside the attempts', async () => {
      const { worktrees, added } = opener();
      const first = await worktrees.open(BRANCH);
      const second = await worktrees.open(OTHER);
      assert.notEqual(second, first);
      for (const path of [first, second]) {
        assert.ok(inside(join(workRoot, 'acme.web'), path), path);
        // A cleanup of the attempts removes every worktree there that no attempt claims.
        assert.equal(inside(join(workRoot, 'acme.web', 'attempts'), path), false, path);
        assert.equal(inside(join(workRoot, 'brewery-orders'), path), false, path);
      }
      assert.equal(added.size, 2);
    });

    it('keeps two branches that differ only in where a slash falls apart', async () => {
      const { worktrees } = opener();
      const first = await worktrees.open('foedrum/ab/c-d');
      const second = await worktrees.open('foedrum/ab-c/d');
      assert.notEqual(second, first);
    });

    it('fetches again for each branch it opens, so the remote tip is the one now', async () => {
      const { worktrees, calls } = opener();
      await worktrees.open(BRANCH);
      await worktrees.open(OTHER);
      assert.equal(callsOf(calls, 'fetch').length, 2);
    });

    it('fetches one at a time when two branches are opened together', async () => {
      const { worktrees, state } = opener();
      await Promise.all([worktrees.open(BRANCH), worktrees.open(OTHER)]);
      assert.equal(state.mostFetching, 1);
    });

    it('gives the call its signal for the fetch', async () => {
      const { worktrees, calls, given } = opener();
      const { signal } = new AbortController();
      await worktrees.open(BRANCH, signal);
      const fetched = calls.findIndex(([, command]) => command === 'fetch');
      assert.equal(given[fetched]?.signal, signal);
    });

    for (const branch of ['main', 'foedrum', '../escape', 'foedrum/../../escape', '--detach', '']) {
      it(`refuses ${JSON.stringify(branch)}, which is no branch Foedrum pushes, before any git runs`, async () => {
        const { worktrees, calls } = opener();
        await assert.rejects(worktrees.open(branch), /is no branch in foedrum\//);
        assert.deepStrictEqual(calls, []);
      });
    }
  });

  describe('files', () => {
    const held = {
      '.foedrum/house-yeast/a.md': 'rule a, é',
      'house-yeast/acme/web/b.md': 'rule b',
      'recipes/ale.jsonc': '{}',
      'defaults/recipes/stout.jsonc': '{ "name": "stout" }',
    };

    it('reads the rules and recipes at the tip of the base, after a fetch, and no other file', async () => {
      const { worktrees, calls } = opener(
        {
          remote: { develop: DEVELOP },
          files: { [DEVELOP]: { ...held, 'src/a.ts': 'code' }, [MAIN]: { 'recipes/x.jsonc': 'x' } },
        },
        'origin/develop',
      );
      assert.deepStrictEqual(await worktrees.files(), held);
      const commands = calls.map(([, command]) => command);
      assert.ok(commands.indexOf('fetch') >= 0, JSON.stringify(calls));
      assert.ok(commands.indexOf('fetch') < commands.indexOf('ls-tree'), JSON.stringify(calls));
    });

    it('holds a file that is no text as an empty one, so its path is still taken', async () => {
      const text = `not ${String.fromCodePoint(0xfffd)} text`;
      const { worktrees } = opener({ files: { [MAIN]: { 'house-yeast/a.md': text } } });
      assert.deepStrictEqual(await worktrees.files(), { 'house-yeast/a.md': '' });
    });

    it('holds nothing where the base has no such file, and refuses a base that is no commit', async () => {
      assert.deepStrictEqual(await opener().worktrees.files(), {});
      await assert.rejects(() => opener({}, 'origin/gone').worktrees.files(), /origin.gone/);
    });
  });

  describe('write', () => {
    it('writes each file into the worktree, making its folders, and replaces a file that is there', async () => {
      const { worktrees } = opener();
      const path = await worktrees.open(BRANCH);
      await worktrees.write(path, [
        { path: 'house-yeast/first.md', text: 'first\n' },
        { path: 'house-yeast/acme/web/second.md', text: 'second\n' },
      ]);
      await worktrees.write(path, [{ path: 'house-yeast/first.md', text: 'again\n' }]);
      assert.equal(readFileSync(join(path, 'house-yeast', 'first.md'), 'utf8'), 'again\n');
      assert.equal(
        readFileSync(join(path, 'house-yeast', 'acme', 'web', 'second.md'), 'utf8'),
        'second\n',
      );
    });

    for (const file of ['../escape.txt', 'house-yeast/../../escape.txt', '.git/hooks/pre-commit']) {
      it(`refuses ${JSON.stringify(file)}, which leaves the worktree or reaches git's own files, and writes none of the files`, async () => {
        const { worktrees } = opener();
        const path = await worktrees.open(BRANCH);
        await assert.rejects(
          worktrees.write(path, [
            { path: 'house-yeast/first.md', text: 'first\n' },
            { path: file, text: 'x\n' },
          ]),
          /leaves the worktree/,
        );
        assert.equal(existsSync(join(path, 'house-yeast', 'first.md')), false);
        assert.equal(existsSync(join(path, '..', 'escape.txt')), false);
      });
    }
  });

  describe('commit', () => {
    const adds = (calls: readonly string[][], path: string) =>
      calls.filter(([cwd, command]) => cwd === path && command === 'add');

    it("stages every change of the worktree, commits it with the message, and answers the new commit's full sha", async () => {
      const { worktrees, calls, given } = opener();
      const path = await worktrees.open(BRANCH);
      await worktrees.write(path, [{ path: 'house-yeast/first.md', text: 'first\n' }]);
      const message = 'Write the learnings a person accepted';
      assert.equal(await worktrees.commit(path, message), COMMITTED);
      const staged = calls.findIndex(([cwd, command]) => cwd === path && command === 'add');
      const committed = calls.findIndex(([cwd, command]) => cwd === path && command === 'commit');
      assert.ok(staged >= 0 && committed > staged, JSON.stringify(calls));
      // Untracked files too: what afterRules made is no tracked file.
      const stagedAll = adds(calls, path).some((call) =>
        ['-A', '--all', '.'].some((all) => call.includes(all)),
      );
      assert.ok(stagedAll, JSON.stringify(adds(calls, path)));
      const call: string[] = calls[committed] ?? [];
      assert.equal(call[call.indexOf('-m') + 1], message, JSON.stringify(call));
      // No hook of the clone runs, as in the state branch's own commit.
      const hooksOff =
        call.includes('--no-verify') ||
        typeof given[committed]?.config?.['core.hooksPath'] === 'string';
      assert.ok(hooksOff, JSON.stringify([call, given[committed]]));
    });

    it('answers the commit the branch is at, and makes no commit, when nothing changed', async () => {
      const { worktrees, calls } = opener({ remote: { [BRANCH]: REMOTE_TIP }, dirty: false });
      const path = await worktrees.open(BRANCH);
      assert.equal(await worktrees.commit(path, 'Write the learnings'), REMOTE_TIP);
      assert.deepStrictEqual(callsOf(calls, 'commit'), []);
    });

    it("commits in the branch's own worktree and leaves another branch's where it is", async () => {
      const { worktrees, added, calls } = opener();
      const first = await worktrees.open(BRANCH);
      const second = await worktrees.open(OTHER);
      assert.equal(await worktrees.commit(first, 'Write the learnings'), COMMITTED);
      assert.equal(added.get(first)?.head, COMMITTED);
      assert.equal(added.get(second)?.head, MAIN);
      assert.deepStrictEqual(
        callsOf(calls, 'commit').map(([cwd]) => cwd),
        [first],
      );
    });
  });
});
