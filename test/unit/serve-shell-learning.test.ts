// The clones `foedrum serve`'s shell gives the writeLearnings action and the stocktake's findings
// file (#1906): a managed clone of the Brewery's repository beside the target
// clones, fetched before a worktree is opened, a worktree of its own for each branch written, and
// a push from the same clone. A fake git holds the remote; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { type ServeRepository, type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import {
  managedClonePath,
  ownGitDirsRoot,
  ownRemote,
} from '../../src/workspace/attempt-worktrees.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import {
  COMMITTED,
  callsOf,
  DEVELOP,
  type LearningGitOptions,
  learningGit,
  MAIN,
} from '../helpers/learning-git.ts';
import { clone, local, serveInputs } from '../helpers/serve-brewery.ts';

const AUDITS = 'foedrum/audits/stocktake';
const BRANCH = 'foedrum/acme.brewery/12-1/acme.web';
const REMOTE_TIP = 'e'.repeat(40);

describe('serveShell: the clones of the learning branches (#1906)', () => {
  const nextFolder = suiteFolders('serve-shell-learning');
  let workRoot: string;
  let setup: ServeSetup;
  beforeEach(() => {
    workRoot = nextFolder();
    const result = serveSetup(
      serveInputs({ files: { ...serveInputs().files, local: local({ workRoot }) } }),
    );
    setup = result.kind === 'ready' ? result.setup : assert.fail();
  });
  const web = (fields: Partial<ServeRepository> = {}): ServeRepository => ({
    repo: 'acme/web',
    source: 'local',
    base: 'origin/main',
    clone,
    tools: [],
    checks: { build: null, typecheck: null, lint: null, format: null, test: null },
    ...fields,
  });
  const inside = (folder: string, path: string): boolean => {
    const found = relative(folder, path);
    return found !== '' && !found.startsWith('..') && !isAbsolute(found);
  };

  const shellOver = (given: LearningGitOptions = {}) => {
    const made = learningGit(given);
    const shell = serveShell(setup, {
      root: 'brewery',
      git: made.git,
      out: () => {},
      listen: () => {},
    });
    const learning = shell.learning ?? assert.fail("serve's shell gives no learning clones");
    return { ...made, learning };
  };
  const breweryClone = () => managedClonePath(workRoot, setup.brewery);

  describe("the Brewery's clone", () => {
    it('gives a worktree and a push on the Brewery, whose base is main', async () => {
      const { learning } = shellOver();
      const brewery = await learning.brewery();
      assert.equal(brewery.base, 'main');
      assert.equal(typeof brewery.worktree.open, 'function');
      assert.equal(typeof brewery.push.push, 'function');
    });

    it("makes the Brewery's managed clone from its repository on GitHub, beside the target clones", async () => {
      const { learning, calls } = shellOver();
      const brewery = await learning.brewery();
      await brewery.worktree.open(AUDITS);
      const cloned = callsOf(calls, 'clone');
      assert.equal(cloned.length, 1, JSON.stringify(calls));
      assert.ok(cloned[0]?.includes(ownRemote(workRoot, setup.brewery).url), String(cloned[0]));
      assert.equal(breweryClone(), join(workRoot, 'acme.brewery', 'clone.git'));
      assert.equal(
        dirname(dirname(breweryClone())),
        dirname(dirname(managedClonePath(workRoot, 'acme/web'))),
      );
      assert.equal(existsSync(breweryClone()), true);
    });

    it("makes no clone where the Brewery's managed clone is there already", async () => {
      mkdirSync(breweryClone(), { recursive: true });
      const { learning, calls } = shellOver();
      const brewery = await learning.brewery();
      await brewery.worktree.open(AUDITS);
      assert.deepStrictEqual(callsOf(calls, 'clone'), []);
    });

    it("fetches the clone's origin before it adds the worktree of a branch, each time one is opened", async () => {
      mkdirSync(breweryClone(), { recursive: true });
      const { learning, calls } = shellOver();
      const brewery = await learning.brewery();
      await brewery.worktree.open(AUDITS);
      await brewery.worktree.open(BRANCH);
      const here = calls.filter(([cwd]) => cwd === breweryClone());
      // A fetch since the last worktree was added comes before each one.
      let fetchedSince = false;
      let adds = 0;
      for (const [, command, sub] of here) {
        if (command === 'fetch') fetchedSince = true;
        if (command === 'worktree' && sub === 'add') {
          assert.ok(
            fetchedSince,
            `a worktree was added with no fetch before it: ${JSON.stringify(here)}`,
          );
          fetchedSince = false;
          adds++;
        }
      }
      assert.equal(adds, 2);
      assert.ok(callsOf(here, 'fetch').every((call) => call.includes('origin')));
    });

    it("opens each branch's worktree in the managed clone, one for each, and never touches the Brewery's checkout", async () => {
      mkdirSync(breweryClone(), { recursive: true });
      const { learning, calls, added } = shellOver();
      const brewery = await learning.brewery();
      const first = await brewery.worktree.open(AUDITS);
      const second = await brewery.worktree.open(BRANCH);
      assert.notEqual(second, first);
      assert.deepStrictEqual(
        calls
          .filter(([, command, sub]) => command === 'worktree' && sub === 'add')
          .map(([cwd]) => cwd),
        [breweryClone(), breweryClone()],
      );
      for (const path of [first, second]) {
        assert.ok(inside(join(workRoot, 'acme.brewery'), path), path);
        assert.equal(inside(join(workRoot, 'acme.brewery', 'attempts'), path), false, path);
      }
      assert.equal(added.size, 2);
      assert.equal(
        calls.some(([cwd]) => cwd === 'brewery'),
        false,
        JSON.stringify(calls),
      );
    });

    it("starts a branch at the tip of the Brewery's main, or at the tip the remote holds for it", async () => {
      mkdirSync(breweryClone(), { recursive: true });
      const { learning, added } = shellOver({ remote: { [AUDITS]: REMOTE_TIP } });
      const brewery = await learning.brewery();
      const audits = await brewery.worktree.open(AUDITS);
      const written = await brewery.worktree.open(BRANCH);
      assert.equal(added.get(audits)?.at, REMOTE_TIP);
      assert.equal(added.get(written)?.at, MAIN);
    });

    it("pushes from the managed clone by its origin, and fetches the base from the Brewery's own repository", async () => {
      mkdirSync(breweryClone(), { recursive: true });
      const { learning, calls } = shellOver({ remote: { [AUDITS]: REMOTE_TIP } });
      const brewery = await learning.brewery();
      assert.equal(await brewery.push.remoteTip(AUDITS), REMOTE_TIP);
      assert.equal(await brewery.push.baseTip('main'), MAIN);
      await brewery.push.push(COMMITTED, AUDITS);
      const pushed = callsOf(calls, 'push');
      assert.deepStrictEqual(
        pushed.map((call) => [call[0], call.at(-2), call.at(-1)]),
        [[breweryClone(), 'origin', `${COMMITTED}:refs/heads/${AUDITS}`]],
      );
      assert.ok(
        callsOf(calls, 'ls-remote').every(([cwd]) => cwd === breweryClone()),
        JSON.stringify(callsOf(calls, 'ls-remote')),
      );
      // The base is fetched in a git directory of Foedrum's own, from the Brewery's URL.
      const fetched = calls.filter(
        (call) => call[1]?.startsWith('--git-dir=') === true && call.includes('fetch'),
      );
      assert.equal(fetched.length, 1, JSON.stringify(calls));
      assert.ok(fetched[0]?.includes(ownRemote(workRoot, setup.brewery).url), String(fetched[0]));
      assert.ok(
        inside(
          ownGitDirsRoot(workRoot, setup.brewery),
          fetched[0]?.[1]?.slice('--git-dir='.length) ?? '',
        ),
        String(fetched[0]),
      );
    });
  });

  describe("a target repository's clone", () => {
    it("opens a local repository's worktrees in the user's clone, cloning nothing, and pushes from it", async () => {
      const { learning, calls, added } = shellOver();
      const { worktree, push } = await learning.repository(web());
      const path = await worktree.open(BRANCH);
      await push.push(COMMITTED, BRANCH);
      assert.deepStrictEqual(callsOf(calls, 'clone'), []);
      const fetched = callsOf(calls, 'fetch').filter(([cwd]) => cwd === clone);
      assert.equal(fetched.length, 1, JSON.stringify(calls));
      assert.ok(fetched[0]?.includes('origin'));
      assert.deepStrictEqual(
        calls
          .filter(([, command, sub]) => command === 'worktree' && sub === 'add')
          .map(([cwd]) => cwd),
        [clone],
      );
      assert.equal(added.get(path)?.at, MAIN);
      assert.ok(inside(join(workRoot, 'acme.web'), path), path);
      assert.equal(inside(join(workRoot, 'acme.web', 'attempts'), path), false, path);
      assert.deepStrictEqual(
        callsOf(calls, 'push').map((call) => [call[0], call.at(-2)]),
        [[clone, 'origin']],
      );
    });

    it("opens a managed repository's worktrees in its managed clone, making it first, and pushes from it", async () => {
      const managed = managedClonePath(workRoot, 'acme/web');
      const { learning, calls } = shellOver();
      const { worktree, push } = await learning.repository(web({ source: 'managed' }));
      await worktree.open(BRANCH);
      await push.push(COMMITTED, BRANCH);
      assert.equal(callsOf(calls, 'clone').length, 1, JSON.stringify(calls));
      assert.equal(existsSync(managed), true);
      assert.deepStrictEqual(
        callsOf(calls, 'push').map((call) => [call[0], call.at(-2)]),
        [[managed, 'origin']],
      );
      assert.ok(callsOf(calls, 'worktree').every(([cwd]) => cwd === managed));
    });

    it("starts a branch at the tip of the repository's own base, not the Brewery's", async () => {
      const { learning, added } = shellOver({ remote: { develop: DEVELOP } });
      const { worktree } = await learning.repository(web({ base: 'origin/develop' }));
      const path = await worktree.open(BRANCH);
      assert.equal(added.get(path)?.at, DEVELOP);
    });

    it('refuses a local repository without a clone instead of running git in the Brewery checkout', async () => {
      const { clone: _, ...cloneless } = web();
      const { learning, calls } = shellOver();
      await assert.rejects(async () => learning.repository(cloneless), {
        message: 'The local repository acme/web names no clone',
      });
      assert.deepStrictEqual(calls, []);
    });
  });

  describe('the files at the base', () => {
    const rule = { '.foedrum/house-yeast/a.md': 'rule a' };

    it("reads the Brewery's at its main, making its managed clone first", async () => {
      const { learning, calls } = shellOver({ files: { [MAIN]: rule } });
      const read = learning.brewery().files ?? assert.fail('the Brewery clone reads no files');
      assert.deepStrictEqual(await read(), rule);
      assert.equal(callsOf(calls, 'clone').length, 1, JSON.stringify(calls));
      assert.ok(callsOf(calls, 'ls-tree').every(([cwd]) => cwd === breweryClone()));
    });

    it("reads a repository's in its own clone, at its own base", async () => {
      const { learning, calls } = shellOver({
        remote: { develop: DEVELOP },
        files: { [DEVELOP]: rule },
      });
      const { files } = learning.repository(web({ base: 'origin/develop' }));
      assert.deepStrictEqual(await (files ?? assert.fail('the clone reads no files'))(), rule);
      assert.ok(callsOf(calls, 'ls-tree').every(([cwd]) => cwd === clone));
    });
  });

  describe('the shell as it is made', () => {
    it('runs no git for the clones while the shell is made', () => {
      const { calls } = shellOver();
      assert.deepStrictEqual(calls, []);
    });
  });
});
