import assert from 'node:assert/strict';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import {
  ensureManagedClone,
  openAttemptWorktrees,
} from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import {
  attempt,
  BASE,
  branch,
  catFileAnswer,
  failed,
  fakeGit,
  ok,
  porcelain,
  suiteFolders,
  TIP,
} from '../helpers/attempt-worktrees.ts';

describe('openAttemptWorktrees with a fake git', () => {
  const nextFolder = suiteFolders('attempt-worktrees');
  let dir: { path: string };
  let clone: string;
  let workRoot: string;
  let root: string;
  let path: string;

  beforeEach(() => {
    dir = { path: nextFolder() };
    clone = join(dir.path, 'clone');
    workRoot = join(dir.path, 'work');
    root = join(workRoot, 'acme.app', 'attempts');
    path = join(root, '12-1', 'implement', '1');
    mkdirSync(join(clone, '.git', 'worktrees'), { recursive: true });
  });

  const url = 'https://github.com/acme/app.git';
  const open = (git: Git, now?: () => number) =>
    openAttemptWorktrees({
      git,
      workRoot,
      repo: 'acme/app',
      clone,
      own: { url, root: join(workRoot, 'git'), id: () => 'f1' },
      ...(now === undefined ? {} : { now }),
    });

  // A worktree on disk with its record, as git leaves it.
  const worktreeOnDisk = (folder: string, name: string): string => {
    const record = join(clone, '.git', 'worktrees', name);
    mkdirSync(folder, { recursive: true });
    mkdirSync(record, { recursive: true });
    writeFileSync(join(folder, '.git'), `gitdir: ${record}\n`);
    writeFileSync(join(record, 'gitdir'), `${join(folder, '.git')}\n`);
    return record;
  };

  describe('create', () => {
    it('fetches, then adds the attempt branch at the base commit in the attempts root', async () => {
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args[0] === 'rev-parse' && args.includes('origin/main^{commit}'))
          return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        if (args[0] === 'worktree' && args[1] === 'list')
          return ok(porcelain([{ path: clone, branch: 'main' }]));
        return undefined;
      });

      const worktree = await open(git).create(attempt, 'origin/main');

      assert.deepEqual(worktree, { path, branch, commit: BASE });
      // The fetch runs in the clone, by its remote, and prunes: a branch the remote made again
      // as a folder never stops it. No maintenance outlives it and no submodule's remote is
      // fetched.
      assert.deepEqual(calls, [
        [
          clone,
          'fetch',
          '--quiet',
          '--prune',
          '--no-auto-maintenance',
          '--no-recurse-submodules',
          'origin',
        ],
        [clone, 'rev-parse', '--verify', '--quiet', '--end-of-options', 'origin/main^{commit}'],
        [clone, 'worktree', 'list', '--porcelain', '-z'],
        [clone, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
        [clone, 'worktree', 'add', '-b', branch, '--', path, BASE],
      ]);
    });

    it('runs every git call in the clone with no hook or fsmonitor (ADR 0137)', async () => {
      const { calls, options, git } = fakeGit((_cwd, args) => {
        if (args.includes('origin/main^{commit}')) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse' && !args.includes('--show-object-format')) return failed('');
        if (args[0] === 'worktree' && args[1] === 'list') return ok('');
        return undefined;
      });

      await open(git).create(attempt, 'origin/main');

      const inClone = calls.flatMap((call, i) => (call[0] === clone ? [{ call, i }] : []));
      assert.ok(inClone.length >= 5, String(inClone.length));
      for (const { call, i } of inClone) {
        const { config } = options[i] ?? {};
        assert.equal(config?.['core.hooksPath'], devNull, call.join(' '));
        assert.equal(config?.['core.fsmonitor'], 'false', call.join(' '));
      }
    });

    it("fetches on its own as create does, for a plan's check of a base the clone has no ref of (ADR 0233)", async () => {
      const { calls, git } = fakeGit(() => undefined);
      await open(git).fetch();
      assert.deepEqual(calls, [
        [
          clone,
          'fetch',
          '--quiet',
          '--prune',
          '--no-auto-maintenance',
          '--no-recurse-submodules',
          'origin',
        ],
      ]);
      const fails = fakeGit((_cwd, args) => (args.includes('fetch') ? failed() : undefined));
      await assert.rejects(open(fails.git).fetch(), /fetch/);
    });

    it("names git's first non-blank line when stderr starts with a blank one", async () => {
      const fails = fakeGit((_cwd, args) =>
        args.includes('fetch') ? failed('   \nfatal: x\n') : undefined,
      );
      await assert.rejects(open(fails.git).fetch(), { message: 'git fetch failed: fatal: x' });
    });

    it("runs one fetch at a time: a second waits for the first, as create's does (regression test)", async () => {
      const seen: string[] = [];
      let release = (): void => {};
      const held = new Promise<void>((done) => {
        release = done;
      });
      let fetches = 0;
      const git: Git = async (_cwd, args) => {
        if (args[0] !== 'fetch') return ok();
        fetches += 1;
        const n = fetches;
        seen.push(`start ${n}`);
        if (n === 1) await held;
        seen.push(`end ${n}`);
        return ok();
      };
      const worktrees = open(git);
      const both = Promise.all([worktrees.fetch(), worktrees.fetch()]);
      await new Promise((done) => setImmediate(done));
      assert.deepEqual(seen, ['start 1']);
      release();
      await both;
      assert.deepEqual(seen, ['start 1', 'end 1', 'start 2', 'end 2']);
    });

    it('fetches by the remote it is given', async () => {
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args.includes('upstream/main^{commit}')) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return failed('');
        if (args[0] === 'worktree' && args[1] === 'list') return ok('');
        return undefined;
      });
      const worktrees = openAttemptWorktrees({
        git,
        workRoot,
        repo: 'acme/app',
        clone,
        remote: 'upstream',
        own: { url, root: join(workRoot, 'git') },
      });

      await worktrees.create(attempt, 'upstream/main');

      assert.equal(calls.find((call) => call.includes('fetch'))?.at(-1), 'upstream');
    });

    it('throws, without adding anything, when the fetch or the base fails', async () => {
      const fetchFails = fakeGit((_cwd, args) => (args.includes('fetch') ? failed() : undefined));
      await assert.rejects(open(fetchFails.git).create(attempt, 'origin/main'), /fetch/);
      const noBase = fakeGit((_cwd, args) => (args[0] === 'rev-parse' ? failed('') : undefined));
      await assert.rejects(open(noBase.git).create(attempt, 'origin/nope'), /origin\/nope/);
      for (const { calls } of [fetchFails, noBase]) {
        assert.ok(!calls.some(([, ...args]) => args[0] === 'worktree' && args[1] === 'add'));
      }
    });

    it('throws when a folder git does not know is in the way', async () => {
      mkdirSync(path, { recursive: true });
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args.includes('origin/main^{commit}')) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        return undefined;
      });

      await assert.rejects(open(git).create(attempt, 'origin/main'), /12-1\/implement\/1/);
      assert.ok(!calls.some(([, ...args]) => args[0] === 'worktree' && args[1] === 'add'));
    });

    it('gives the checkout as long as a fetch: a partial clone downloads every file then', async () => {
      const deadlines = new Map<string, number | undefined>();
      const git: Git = async (cwd, args, options) => {
        const command = args.filter((arg) => !arg.startsWith('--git-dir='));
        deadlines.set(command.slice(0, 2).join(' '), options?.timeoutMs);
        if (args.includes('--show-object-format')) return ok(`${join(cwd, '.git')}\nsha1\n`);
        if (args.includes('origin/main^{commit}')) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        if (args[0] === 'worktree' && args[1] === 'list') return ok('');
        return ok();
      };

      await open(git).create(attempt, 'origin/main');

      assert.equal(deadlines.get('worktree add'), deadlines.get('fetch --quiet'));
      assert.ok((deadlines.get('worktree add') ?? 0) >= 300_000);
    });

    it('fetches one at a time when attempts start together: git locks the refs it updates', async () => {
      let running = 0;
      let most = 0;
      const git: Git = async (cwd, args) => {
        if (args.includes('--show-object-format')) return ok(`${join(cwd, '.git')}\nsha1\n`);
        if (args.includes('fetch')) {
          running += 1;
          most = Math.max(most, running);
          await new Promise((resolve) => setImmediate(resolve));
          running -= 1;
          return ok();
        }
        if (args.includes('origin/main^{commit}')) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        if (args[0] === 'worktree' && args[1] === 'list') return ok('');
        return ok();
      };
      const worktrees = open(git);

      await Promise.all([
        worktrees.create(attempt, 'origin/main'),
        worktrees.create({ ...attempt, stepId: 'review' }, 'origin/main'),
      ]);

      assert.equal(most, 1);
    });

    it('refuses an attempt id that is no path segment before running git', async () => {
      const { calls, git } = fakeGit();
      await assert.rejects(open(git).create({ ...attempt, batchId: '../x' }, BASE), /attempt/i);
      assert.deepEqual(calls, []);
    });
  });

  describe('recreate', () => {
    it('checks out the branch of a resumed attempt again when its worktree is gone', async () => {
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args[0] === 'rev-parse') return ok(`${TIP}\n`);
        if (args[0] === 'worktree' && args[1] === 'list')
          return ok(porcelain([{ path: clone, branch: 'main' }]));
        return undefined;
      });

      const worktree = await open(git).recreate(attempt, BASE);

      assert.deepEqual(worktree, { path, branch, commit: TIP });
      assert.deepEqual(calls.at(-1), [clone, 'worktree', 'add', '--', path, branch]);
      assert.ok(!calls.some((call) => call.includes('fetch')));
    });

    it('refuses a recorded commit that is no commit, before adding anything', async () => {
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        if (args[0] === 'worktree' && args[1] === 'list') return ok('');
        return undefined;
      });

      await assert.rejects(open(git).recreate(attempt, '--orphan'), /--orphan/);
      assert.ok(
        calls.some(
          (call) => call.includes('--end-of-options') && call.includes('--orphan^{commit}'),
        ),
      );
      assert.ok(!calls.some(([, ...args]) => args[0] === 'worktree' && args[1] === 'add'));
    });

    it('gives back the worktree that is there', async () => {
      worktreeOnDisk(path, 'implement1');
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args.includes('--git-common-dir')) return ok(`${join(clone, '.git')}\n`);
        if (args[0] === 'rev-parse') return ok(`${TIP}\n`);
        if (args[0] === 'worktree' && args[1] === 'list') return ok(porcelain([{ path, branch }]));
        if (args.includes('status')) return ok(' M file.txt\n');
        return undefined;
      });

      assert.deepEqual(await open(git).recreate(attempt, BASE), { path, branch, commit: TIP });
      assert.ok(!calls.some(([, ...args]) => args[0] === 'worktree' && args[1] === 'add'));
    });

    it('prunes the record a crash left at the folder before adding the worktree again', async () => {
      // The folder is gone; only its record is left.
      const record = worktreeOnDisk(path, 'implement1');
      rmSync(path, { recursive: true });
      let recordAtAdd: boolean | undefined;
      const { git } = fakeGit((_cwd, args) => {
        if (args.includes('--git-common-dir')) return ok(`${join(clone, '.git')}\n`);
        if (args.includes(`${BASE}^{commit}`)) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        if (args[0] === 'worktree' && args[1] === 'list') return ok(porcelain([{ path, branch }]));
        if (args[0] === 'worktree' && args[1] === 'add') recordAtAdd = existsSync(record);
        return undefined;
      });

      const worktree = await open(git).recreate(attempt, BASE);

      assert.deepEqual(worktree, { path, branch, commit: BASE });
      assert.equal(recordAtAdd, false);
    });

    describe("the clone's common git directory, asked once per opened manager", () => {
      const asks = (calls: readonly (readonly string[])[]) =>
        calls.filter((call) => call.includes('--git-common-dir')).length;

      /** A clone whose listed worktrees are `listed`, all dirty, and whose common directory `named` gives. */
      const cloneWith = (
        listed: { path: string; branch: string }[],
        named: (ask: number) => GitResult = () => ok(`${join(clone, '.git')}\n`),
      ) => {
        let ask = 0;
        return fakeGit((_cwd, args) => {
          if (args.includes('--git-common-dir')) {
            ask += 1;
            return named(ask);
          }
          if (args[0] === 'rev-parse') return ok(`${TIP}\n`);
          if (args[0] === 'worktree' && args[1] === 'list') return ok(porcelain(listed));
          if (args.includes('status')) return ok(' M file.txt\n');
          return undefined;
        });
      };

      it("asks for it once for every attempt a manager starts, and reads the clone's records again each time", async () => {
        worktreeOnDisk(path, 'implement1');
        const listed = [{ path, branch }];
        const { calls, git } = cloneWith(listed);
        const worktrees = open(git);
        await worktrees.recreate(attempt, BASE);
        // A worktree made after the first ask: its record is not there yet when the first is read.
        const review = { ...attempt, stepId: 'review' };
        const reviewPath = join(root, '12-1', 'review', '1');
        const reviewBranch = 'foedrum/12-1/review/1';
        const record = worktreeOnDisk(reviewPath, 'review1');
        listed.push({ path: reviewPath, branch: reviewBranch });
        assert.deepEqual(await worktrees.recreate(review, BASE), {
          path: reviewPath,
          branch: reviewBranch,
          commit: TIP,
        });
        const status = calls.find(
          (call) => call.includes('status') && call.includes(`--work-tree=${reviewPath}`),
        );
        assert.equal(status?.[1], `--git-dir=${record}`);
        assert.equal(asks(calls), 1);
      });

      it('asks again after an ask that failed, and then keeps the answer it got', async () => {
        worktreeOnDisk(path, 'implement1');
        const { calls, git } = cloneWith([{ path, branch }], (ask) =>
          ask === 1 ? failed() : ok(`${join(clone, '.git')}\n`),
        );
        const worktrees = open(git);
        await assert.rejects(worktrees.recreate(attempt, BASE), /rev-parse/);
        assert.deepEqual(await worktrees.recreate(attempt, BASE), { path, branch, commit: TIP });
        assert.deepEqual(await worktrees.recreate(attempt, BASE), { path, branch, commit: TIP });
        assert.equal(asks(calls), 2);
      });

      it('keeps no answer past the manager it was opened for: another one opened on the clone asks for itself', async () => {
        worktreeOnDisk(path, 'implement1');
        const { calls, git } = cloneWith([{ path, branch }]);
        const [first, second] = [open(git), open(git)];
        for (const worktrees of [first, second, first, second]) {
          assert.deepEqual(await worktrees.recreate(attempt, BASE), { path, branch, commit: TIP });
        }
        assert.equal(asks(calls), 2);
      });
    });

    it('adds the worktree at the commit git resolved the recorded one to, when its branch is gone', async () => {
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args.includes('v1^{commit}')) return ok(`${TIP}\n`);
        if (args[0] === 'rev-parse') return { code: 1, stdout: '', stderr: '' };
        if (args[0] === 'worktree' && args[1] === 'list') {
          return ok(porcelain([{ path: clone, branch: 'main' }]));
        }
        return undefined;
      });

      const worktree = await open(git).recreate(attempt, 'v1');

      assert.deepEqual(worktree, { path, branch, commit: TIP });
      assert.deepEqual(calls.at(-1), [clone, 'worktree', 'add', '-b', branch, '--', path, TIP]);
    });
  });

  describe('fromCommit', () => {
    const isAdd = (call: readonly string[]) => call[1] === 'worktree' && call[2] === 'add';

    // A clone that has the commit `BASE` from the moment `has` says so, and whose fetch of it
    // answers `fetchAnswer`; a fetch that answers ok brings the commit when `brings` is true.
    const cloneLacking = (fetchAnswer: GitResult = ok(), brings = true) => {
      let has = false;
      const fake = fakeGit((_cwd, args) => {
        if (args[0] === 'fetch') {
          has = brings && fetchAnswer.code === 0;
          return fetchAnswer;
        }
        if (args[0] === 'cat-file') return catFileAnswer(args, has);
        if (args.includes(`${BASE}^{commit}`)) return has ? ok(`${BASE}\n`) : failed('');
        if (args[0] === 'rev-parse') return failed('');
        if (args[0] === 'worktree' && args[1] === 'list')
          return ok(porcelain([{ path: clone, branch: 'main' }]));
        return undefined;
      });
      return fake;
    };

    it('makes the worktree at a commit the clone has, with no fetch', async () => {
      const { calls, git } = fakeGit((_cwd, args) => {
        if (args.includes(`${BASE}^{commit}`)) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return failed('');
        if (args[0] === 'worktree' && args[1] === 'list')
          return ok(porcelain([{ path: clone, branch: 'main' }]));
        return undefined;
      });

      const made = await open(git).fromCommit(attempt, BASE);

      assert.deepEqual(made, { kind: 'made', worktree: { path, branch, commit: BASE } });
      assert.ok(calls.some((call) => call[1] === 'cat-file' && call.some((a) => a.includes(BASE))));
      assert.deepEqual(calls.at(-1), [clone, 'worktree', 'add', '-b', branch, '--', path, BASE]);
      assert.ok(!calls.some((call) => call.includes('fetch')));
    });

    it('fetches a commit the clone lacks by its full sha from origin into no ref, then makes the worktree', async () => {
      const { calls, options, git } = cloneLacking();

      const made = await open(git).fromCommit(attempt, BASE);

      assert.deepEqual(made, { kind: 'made', worktree: { path, branch, commit: BASE } });
      const fetches = calls.filter((call) => call.includes('fetch'));
      assert.equal(fetches.length, 1);
      const [fetch] = fetches;
      // Whatever follows `--end-of-options` is a remote and the sha: git cannot read either as an
      // option, and the sha has no destination, so no ref is written.
      const tail = fetch?.slice((fetch?.indexOf('--end-of-options') ?? -1) + 1);
      assert.deepEqual(tail, ['origin', BASE]);
      // The first element is the clone's path, which may hold a drive colon: look at the arguments.
      assert.ok(!fetch?.slice(1).some((arg) => arg.includes(':') || arg.startsWith('refs/')));
      const at = (match: (call: string[]) => boolean) => calls.findIndex(match);
      const lookedFirst = at((call) => call[1] === 'cat-file');
      const fetched = at((call) => call.includes('fetch'));
      const added = at(isAdd);
      assert.ok(lookedFirst >= 0 && lookedFirst < fetched, `${lookedFirst} ${fetched}`);
      assert.ok(fetched < added, `${fetched} ${added}`);
      assert.deepEqual(calls[added], [clone, 'worktree', 'add', '-b', branch, '--', path, BASE]);
      // A fetch of a large repository takes as long as any other.
      assert.ok((options[fetched]?.timeoutMs ?? 0) >= 300_000);
    });

    it('answers gone, adding nothing, when the fetch cannot bring the commit', async () => {
      const { calls, git } = cloneLacking(
        failed('fatal: remote error: upload-pack: not our ref\n'),
      );

      assert.deepEqual(await open(git).fromCommit(attempt, BASE), { kind: 'gone' });
      assert.ok(calls.some((call) => call.includes('fetch')));
      assert.ok(!calls.some(isAdd));
    });

    it('answers gone, adding nothing, when the fetch ends well but the commit is still missing', async () => {
      const { calls, git } = cloneLacking(ok(), false);

      assert.deepEqual(await open(git).fromCommit(attempt, BASE), { kind: 'gone' });
      assert.ok(calls.some((call) => call.includes('fetch')));
      assert.ok(!calls.some(isAdd));
    });

    it('runs the fetch of a commit after another fetch, never beside it, as one at a time (ADR 0137)', async () => {
      const seen: string[] = [];
      let release = (): void => {};
      const held = new Promise<void>((done) => {
        release = done;
      });
      let brought = false;
      const inner = fakeGit((_cwd, args) => {
        if (args[0] === 'cat-file') return catFileAnswer(args, brought);
        if (args[0] === 'rev-parse') return failed('');
        if (args[0] === 'worktree' && args[1] === 'list')
          return ok(porcelain([{ path: clone, branch: 'main' }]));
        return undefined;
      });
      const git: Git = async (cwd, args, given) => {
        if (args[0] !== 'fetch') return inner.git(cwd, args, given);
        const byCommit = args.includes(TIP);
        const name = byCommit ? 'commit' : 'base';
        seen.push(`start ${name}`);
        if (!byCommit) await held;
        else brought = true;
        seen.push(`end ${name}`);
        return inner.git(cwd, args, given);
      };
      const worktrees = open(git);

      const both = Promise.all([worktrees.fetch(), worktrees.fromCommit(attempt, TIP)]);
      await new Promise((done) => setImmediate(done));
      assert.deepEqual(seen, ['start base']);
      release();
      await both;

      assert.deepEqual(seen, ['start base', 'end base', 'start commit', 'end commit']);
    });

    it('fetches a commit by the remote it is given, not by origin', async () => {
      const { calls, git } = cloneLacking();
      const worktrees = openAttemptWorktrees({
        git,
        workRoot,
        repo: 'acme/app',
        clone,
        remote: 'upstream',
        own: { url, root: join(workRoot, 'git') },
      });

      await worktrees.fromCommit(attempt, BASE);

      const fetch = calls.find((call) => call.includes('fetch'));
      assert.deepEqual(fetch?.slice(-2), ['upstream', BASE]);
    });

    it('throws, not gone, when the worktree of a commit that is there cannot be added', async () => {
      const { git } = fakeGit((_cwd, args) => {
        if (args.includes(`${BASE}^{commit}`)) return ok(`${BASE}\n`);
        if (args[0] === 'rev-parse') return failed('');
        if (args[0] === 'worktree' && args[1] === 'list') return ok('');
        if (args[0] === 'worktree' && args[1] === 'add') return failed('fatal: cannot add\n');
        return undefined;
      });

      await assert.rejects(open(git).fromCommit(attempt, BASE), /git worktree add failed/);
    });

    it('refuses what is no full sha before running git: it never reaches git as an option', async () => {
      for (const sha of [
        '--upload-pack=evil',
        'main',
        BASE.slice(0, 12),
        'B'.repeat(40),
        `${BASE}0`,
      ]) {
        const { calls, git } = fakeGit();
        await assert.rejects(open(git).fromCommit(attempt, sha), (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.ok(error.message.includes(sha), error.message);
          assert.ok(!error.message.includes('not implemented'), error.message);
          return true;
        });
        assert.deepEqual(calls, [], sha);
      }
    });

    it('refuses an attempt id that is no path segment before running git', async () => {
      const { calls, git } = fakeGit();
      await assert.rejects(open(git).fromCommit({ ...attempt, batchId: '../x' }, BASE), /attempt/i);
      assert.deepEqual(calls, []);
    });

    it('runs every git call in the clone, the fetch too, with no hook or fsmonitor (ADR 0137)', async () => {
      const { calls, options, git } = cloneLacking();

      await open(git).fromCommit(attempt, BASE);

      const inClone = calls.flatMap((call, i) => (call[0] === clone ? [{ call, i }] : []));
      assert.ok(inClone.length >= 4, String(inClone.length));
      for (const { call, i } of inClone) {
        const { config } = options[i] ?? {};
        assert.equal(config?.['core.hooksPath'], devNull, call.join(' '));
        assert.equal(config?.['core.fsmonitor'], 'false', call.join(' '));
      }
    });
  });
});

describe('ensureManagedClone with a fake git', () => {
  const nextFolder = suiteFolders('managed-clone');
  let dir: { path: string };
  beforeEach(() => {
    dir = { path: nextFolder() };
  });

  it('makes a bare partial clone once, through a folder it renames when the clone is done', async () => {
    const folder = join(dir.path, 'acme.app');
    const partial = join(folder, 'clone.partial');
    mkdirSync(join(partial, 'half'), { recursive: true });
    const { calls, git } = fakeGit((_cwd, args) => {
      if (args[0] === 'clone') mkdirSync(args.at(-1) ?? '', { recursive: true });
      return undefined;
    });
    const options = {
      git,
      workRoot: dir.path,
      repo: 'Acme/App',
      url: 'https://github.com/acme/app.git',
      reference: '/home/me/app',
    };

    const path = await ensureManagedClone(options);

    assert.equal(path, join(folder, 'clone.git'));
    assert.deepEqual(calls, [
      [
        folder,
        'clone',
        '--bare',
        '--filter=blob:none',
        '--reference',
        '/home/me/app',
        '--',
        'https://github.com/acme/app.git',
        partial,
      ],
      [partial, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
    ]);
    assert.ok(existsSync(path));
    assert.equal(existsSync(partial), false);
    // Made once: the next call finds it.
    assert.equal(await ensureManagedClone(options), path);
    assert.equal(calls.length, 2);
  });

  it('throws, leaving no clone, when the clone fails', async () => {
    const { git } = fakeGit((_cwd, args) => (args[0] === 'clone' ? failed() : undefined));
    const options = { git, workRoot: dir.path, repo: 'acme/app', url: 'https://x/acme/app.git' };
    await assert.rejects(ensureManagedClone(options), /clone/);
    assert.equal(existsSync(join(dir.path, 'acme.app', 'clone.git')), false);
  });

  it('names the clone URL without its credentials when the clone fails', async () => {
    const { git } = fakeGit((_cwd, args) => (args[0] === 'clone' ? failed() : undefined));
    const url = 'https://user:s3cret-token@github.com/acme/app.git';

    await assert.rejects(
      ensureManagedClone({ git, workRoot: dir.path, repo: 'acme/app', url }),
      (error: Error) => {
        assert.match(error.message, /github\.com\/acme\/app\.git/);
        assert.doesNotMatch(error.message, /s3cret-token|user:/);
        return true;
      },
    );
  });

  it('refuses a clone URL with credentials: they would be in the process list and the config', async () => {
    const { calls, git } = fakeGit();
    const url = 'https://user:s3cret-token@github.com/acme/app.git';

    await assert.rejects(
      ensureManagedClone({ git, workRoot: dir.path, repo: 'acme/app', url }),
      /credential/,
    );
    assert.deepEqual(calls, []);
  });

  it('retries moving the clone into place while Windows holds a file in it', async () => {
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] === 'clone') mkdirSync(args.at(-1) ?? '', { recursive: true });
      return undefined;
    });
    let tries = 0;
    const rename = async (from: string, to: string): Promise<void> => {
      tries += 1;
      if (tries === 1) throw Object.assign(new Error('busy'), { code: 'EPERM' });
      renameSync(from, to);
    };
    const options = { git, workRoot: dir.path, repo: 'acme/app', url: 'https://x/a.git', rename };

    const path = await ensureManagedClone(options);

    assert.equal(tries, 2);
    assert.ok(existsSync(path));
  });

  it('removes what a failed clone left in its partial folder', async () => {
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] !== 'clone') return undefined;
      mkdirSync(join(args.at(-1) ?? '', 'objects'), { recursive: true });
      return failed();
    });
    const options = { git, workRoot: dir.path, repo: 'acme/app', url: 'https://x/acme/app.git' };

    await assert.rejects(ensureManagedClone(options), /git clone of .* failed/);

    assert.equal(existsSync(join(dir.path, 'acme.app', 'clone.partial')), false);
  });
});
