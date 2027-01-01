// `foedrum serve` on the real machine, with a fake git and fake signals: which signals
// stop it, and where each repository's attempt worktrees come from (a local clone, or a managed
// clone made from GitHub that borrows the local clone's objects).

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { type ServeRepository, type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { listenWhileServing, serveShell } from '../../src/cli/serve-shell.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { realPath } from '../../src/platform/real-path.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { worktreeClonePath } from '../../src/workspace/attempt-worktrees-git.ts';
import { fakeGit, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { clone, config, local, serveInputs } from '../helpers/serve-brewery.ts';

describe('serveShell', () => {
  const nextFolder = suiteFolders('serve-shell');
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
  const listening = () => {
    const handlers = new Map<string, () => void>();
    return {
      handlers,
      listen: (name: NodeJS.Signals, handler: () => void) => handlers.set(name, handler),
    };
  };

  it('stops on Ctrl+C, a kill, a closed terminal and Ctrl+Break', () => {
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
      const { handlers, listen } = listening();
      const shell = serveShell(setup, {
        root: 'brewery',
        git: fakeGit().git,
        out: () => {},
        listen,
      });
      assert.deepStrictEqual([...handlers.keys()].sort(), [
        'SIGBREAK',
        'SIGHUP',
        'SIGINT',
        'SIGTERM',
      ]);
      assert.equal(shell.signal.aborted, false);
      handlers.get(name)?.();
      assert.equal(shell.signal.aborted, true, name);
    }
  });

  it("opens a local repository's worktrees in the user's clone, cloning nothing", async () => {
    const { calls, git } = fakeGit();
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const manager = await shell.worktrees(web());
    assert.equal(manager.root, join(workRoot, 'acme.web', 'attempts'));
    assert.deepStrictEqual(calls, []);
  });

  it("starts a check step's command line in the OS sandbox, never as it is (ADR 0076)", async () => {
    const { git } = fakeGit();
    const started: string[] = [];
    const checks = {
      exec: async (file: string) => {
        started.push(file);
        return { exitCode: 0, stdout: '', stderr: '', output: '' };
      },
      platform: 'linux' as const,
      findBwrap: () => '/usr/bin/bwrap',
      realPath: (path: string) => path,
      gitDirOf: () => undefined,
      home: '/home/brewer',
    };
    const shell = serveShell(setup, {
      root: 'brewery',
      git,
      out: () => {},
      listen: () => {},
      checks,
    });
    await shell.exec('npm test', [], { cwd: '/work/wt', shell: true });
    assert.deepStrictEqual(started, ['/usr/bin/bwrap']);
  });

  // The clone's objects reach a merged tree's check only from Foedrum's own git directories, never
  // from an attempt's worktree.
  it("binds a repository's borrowed stores only from its own git directories", async () => {
    const { git } = fakeGit();
    const store = '/home/brewer/clones/acme.web/.git/objects';
    const started: string[][] = [];
    const shellWith = (repository: string) =>
      serveShell(setup, {
        root: 'brewery',
        git,
        out: () => {},
        listen: () => {},
        checks: {
          exec: async (file: string, args: readonly string[]) => {
            started.push([file, ...args]);
            return { exitCode: 0, stdout: '', stderr: '', output: '' };
          },
          platform: 'linux' as const,
          findBwrap: () => '/usr/bin/bwrap',
          // The setup's user-mode network stack, never looked up on this machine.
          findStackTool: (name: string) => (name === 'pasta' ? '/usr/bin/pasta' : undefined),
          // Never the host's resolver files: behind a stub, pasta would be asked its help first.
          readResolvConf: () => 'nameserver 192.168.1.1\n',
          readSystemdResolvConf: () => undefined,
          realPath: (path: string) => path,
          gitDirOf: () => repository,
          borrowedOf: () => [store],
          home: '/home/brewer',
        },
      });
    const gitDirs = join(workRoot, 'acme.web', 'git-dirs');
    mkdirSync(gitDirs, { recursive: true });
    const own = join(gitDirs, '0b6f2c1e-3d4a-4f5b-8c6d-7e8f9a0b1c2d.git');
    mkdirSync(own);
    await shellWith(own).exec('npm test', [], { cwd: workRoot, shell: true });
    await shellWith(own).setup('npm ci', [], { cwd: workRoot, shell: true });
    const attempt = join(workRoot, 'acme.web', 'attempts', '12-1', 'build', '1', 'x');
    mkdirSync(attempt, { recursive: true });
    await shellWith(attempt).exec('npm test', [], { cwd: workRoot, shell: true });
    assert.deepStrictEqual(
      started.map((args) => args.includes(store)),
      [true, true, false],
    );
  });

  // A managed clone made with --reference keeps part of its history only in the user's clone.
  it("binds the objects of the user's clone a managed clone borrows, and never those of a local one", async () => {
    const user = join(workRoot, 'code', 'web');
    mkdirSync(join(user, '.git', 'objects'), { recursive: true });
    const started: string[][] = [];
    const shellOf = (source: ServeRepository['source']) =>
      serveShell(
        { ...setup, repositories: [web({ source, clone: user })] },
        {
          root: 'brewery',
          git: fakeGit().git,
          out: () => {},
          listen: () => {},
          checks: {
            exec: async (file: string, args: readonly string[]) => {
              started.push([file, ...args]);
              return { exitCode: 0, stdout: '', stderr: '', output: '' };
            },
            platform: 'linux' as const,
            findBwrap: () => '/usr/bin/bwrap',
            findStackTool: (name: string) => (name === 'pasta' ? '/usr/bin/pasta' : undefined),
            readResolvConf: () => 'nameserver 192.168.1.1\n',
            readSystemdResolvConf: () => undefined,
            gitDirOf: () => managed(),
            borrowedOf: () => [join(user, '.git', 'objects')],
            home: '/home/brewer',
          },
        },
      );
    const call = { cwd: workRoot, shell: true };
    await shellOf('managed').exec('git status', [], call);
    await shellOf('managed').setup('npm ci', [], call);
    await shellOf('local').exec('git status', [], call);
    assert.deepStrictEqual(
      started.map((args) => args.includes(realPath(join(user, '.git', 'objects')))),
      [true, true, false],
    );
  });

  it("starts a repository's setup in the OS sandbox with the network kept, never as it is (ADR 0158)", async () => {
    const { git } = fakeGit();
    const started: string[][] = [];
    const checks = {
      exec: async (file: string, args: readonly string[]) => {
        started.push([file, ...args]);
        return { exitCode: 0, stdout: '', stderr: '', output: '' };
      },
      platform: 'linux' as const,
      findBwrap: () => '/usr/bin/bwrap',
      findStackTool: (name: string) => (name === 'pasta' ? '/usr/bin/pasta' : undefined),
      // Never the host's resolver files: behind a stub, pasta would be asked its help first.
      readResolvConf: () => 'nameserver 192.168.1.1\n',
      readSystemdResolvConf: () => undefined,
      realPath: (path: string) => path,
      gitDirOf: () => undefined,
      home: '/home/brewer',
    };
    const shell = serveShell(setup, {
      root: 'brewery',
      git,
      out: () => {},
      listen: () => {},
      checks,
    });
    await shell.setup('npm ci', [], { cwd: '/work/wt', shell: true });
    assert.equal(started.length, 1);
    assert.equal(started[0]?.[0], '/usr/bin/bwrap');
    assert.ok(started[0]?.includes('/home/brewer'));
    // The network kept, through a namespace of its own that a user-mode network stack joins:
    // only a setup's bwrap tells its child's pid and gets the stack's resolver.
    assert.ok(started[0]?.includes('--unshare-net'));
    assert.ok(started[0]?.includes('--info-fd'));
    assert.ok(started[0]?.includes('--ro-bind-data'));
    assert.deepStrictEqual(started[0]?.slice(-3), ['/bin/sh', '-c', 'npm ci']);
  });

  // A fresh brewer attempt's setup goes through the same sandbox, before claude starts.
  it("runs a brewer attempt's setup in the OS sandbox with the network kept, before claude", async () => {
    const { git } = fakeGit();
    const started: string[][] = [];
    const checks = {
      exec: async (file: string, args: readonly string[]) => {
        started.push([file, ...args]);
        // A setup that fails, so the runner never starts claude.
        return { exitCode: 1, stdout: '', stderr: '', output: 'npm ERR!' };
      },
      platform: 'linux' as const,
      findBwrap: () => '/usr/bin/bwrap',
      findStackTool: (name: string) => (name === 'pasta' ? '/usr/bin/pasta' : undefined),
      // Never the host's resolver files: behind a stub, pasta would be asked its help first.
      readResolvConf: () => 'nameserver 192.168.1.1\n',
      readSystemdResolvConf: () => undefined,
      realPath: (path: string) => path,
      gitDirOf: () => undefined,
      home: '/home/brewer',
    };
    const shell = serveShell(setup, {
      root: 'brewery',
      git,
      out: () => {},
      listen: () => {},
      checks,
    });
    const assembled = assembleBrewerPrompt('Plan the change.', []);
    if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
    const settingsFile = join(workRoot, 'attempt-settings', 'plan.json');
    mkdirSync(dirname(settingsFile), { recursive: true });
    const runner = shell.runner('/opt/claude/bin/claude', async () => ({
      cwd: '/work/wt',
      env: { PATH: '/usr/bin' },
      prompt: assembled.prompt,
      call: {
        model: 'claude-haiku-5-5',
        effort: 'low',
        tools: ['Read'],
        session: { kind: 'new', id: '00000000-0000-4000-8000-000000000001' },
      },
      permissions: { allow: ['Read'], deny: [], sandbox: false },
      settingsFile,
      setup: {
        run: { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false },
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
        env: { PATH: '/usr/bin' },
      },
    }));
    const limits = { outDoc: { file: 'plan.md', schema: OutDocFrontmatter } };
    const end = await runner.start({ ref: { batchId: '1-1', stepId: 'plan', attempt: 1 }, limits })
      .ended;
    assert.equal(started.length, 1);
    assert.equal(started[0]?.[0], '/usr/bin/bwrap');
    // The network kept, through a namespace of its own that a user-mode network stack joins:
    // only a setup's bwrap tells its child's pid and gets the stack's resolver.
    assert.ok(started[0]?.includes('--unshare-net'));
    assert.ok(started[0]?.includes('--info-fd'));
    assert.ok(started[0]?.includes('--ro-bind-data'));
    assert.deepStrictEqual(started[0]?.slice(-3), ['/bin/sh', '-c', 'npm ci']);
    assert.deepStrictEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the setup "npm ci" failed with exit code 1',
    });
  });

  // The real runner reaches its checks only after claude and git ran, so the shell is given a
  // headless runner factory that keeps the process runner it is handed for them.
  it('hands the brewer runner the OS sandbox of the checks, for those before its end', async () => {
    const started: string[][] = [];
    const handed: (ExecProcess | undefined)[] = [];
    const built: BrewerRunner = {
      start: () => assert.fail('no attempt starts'),
      progress: () => undefined,
    };
    const shell = serveShell(setup, {
      root: 'brewery',
      git: fakeGit().git,
      out: () => {},
      listen: () => {},
      checks: {
        exec: async (file: string, args: readonly string[]) => {
          started.push([file, ...args]);
          return { exitCode: 0, stdout: '', stderr: '', output: '' };
        },
        platform: 'linux' as const,
        findBwrap: () => '/usr/bin/bwrap',
        realPath: (path: string) => path,
        gitDirOf: () => undefined,
        home: '/home/brewer',
      },
      headless: (_claude, _setup, checks) => {
        handed.push(checks);
        return () => built;
      },
    });
    const runner = shell.runner('/opt/claude/bin/claude', async () =>
      assert.fail('no plan is made'),
    );
    assert.equal(runner, built);
    const [checks] = handed;
    assert.ok(checks !== undefined, 'the runner got no process runner for its checks');
    await checks('tsc', [], { cwd: '/work/wt', shell: true });
    assert.equal(started[0]?.[0], '/usr/bin/bwrap');
    assert.deepStrictEqual(started[0]?.slice(-3), ['/bin/sh', '-c', 'tsc']);
    // The checks' sandbox has no network: only a setup's gets a user-mode network stack.
    assert.ok(started[0]?.includes('--unshare-net'));
    assert.ok(!started[0]?.includes('--info-fd'));
  });

  const managed = () => join(workRoot, 'acme.web', 'clone.git');
  const gitDirs = () => join(workRoot, 'acme.web', 'git-dirs');
  const github = 'https://github.com/acme/web.git';
  /** Where each call of `command` ran, its git directory's folder and the URL it reached. */
  const reached = (calls: string[][], command: string) =>
    calls
      .filter((call) => call.includes(command))
      .map((call) => [call[0], dirname(call[1]?.slice('--git-dir='.length) ?? ''), call.at(-2)]);
  /** The clone whose objects each git directory of Foedrum's own was made for. */
  const objectsOf = (calls: string[][]) =>
    calls.filter((call) => call.includes('--show-object-format')).map((call) => call[0]);

  it("pushes from the user's clone of a local repository, and from the managed clone, by its origin (ADR 0071, ADR 0137)", async () => {
    const tip = 'c'.repeat(40);
    const branch = 'foedrum/acme.brewery/12-1/acme.web';
    const { calls, git } = fakeGit();
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    await shell.push(web()).push(tip, branch);
    await shell.push(web({ source: 'managed' })).push(tip, branch);
    assert.deepStrictEqual(
      calls.filter((call) => call.includes('push')).map((call) => [call[0], call.at(-2)]),
      [
        [clone, 'origin'],
        [managed(), 'origin'],
      ],
    );
  });

  it("fetches each repository's base from GitHub into a git directory of the work root, from its clone's objects (ADR 0090)", async () => {
    const { calls, git } = fakeGit((_cwd, args) => {
      if (args.includes('refs/heads/main'))
        return { code: 0, stdout: `${'e'.repeat(40)}\n`, stderr: '' };
      return undefined;
    });
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    await shell.push(web()).baseTip('main');
    await shell.push(web({ source: 'managed' })).baseTip('main');
    assert.deepStrictEqual(objectsOf(calls), [clone, managed()]);
    assert.deepStrictEqual(reached(calls, 'fetch'), [
      [gitDirs(), gitDirs(), github],
      [gitDirs(), gitDirs(), github],
    ]);
  });

  it("fetches in each repository's clone, by its origin, before an attempt starts (ADR 0137)", async () => {
    mkdirSync(managed(), { recursive: true });
    const { calls, git } = fakeGit((_cwd, args) =>
      args.includes('main^{commit}')
        ? { code: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' }
        : undefined,
    );
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const attempt = { batchId: '12-1', stepId: 'plan', attempt: 1 };
    await (await shell.worktrees(web())).create(attempt, 'origin/main');
    await (await shell.worktrees(web({ source: 'managed' }))).create(attempt, 'origin/main');
    assert.deepStrictEqual(
      calls.filter((call) => call.includes('fetch')).map((call) => [call[0], call.at(-1)]),
      [
        [clone, 'origin'],
        [managed(), 'origin'],
      ],
    );
  });

  it('refuses a local repository without a clone instead of running git in the Brewery checkout (#202)', async () => {
    const { clone: _, ...cloneless } = web();
    const { calls, git } = fakeGit();
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const message = 'The local repository acme/web names no clone';
    assert.throws(() => shell.push(cloneless), { message });
    await assert.rejects(shell.worktrees(cloneless), { message });
    assert.deepStrictEqual(calls, []);
  });

  describe("how far the checkout of Foedrum's code is behind origin/main (#1376)", () => {
    const counting = (stdout: string) =>
      fakeGit((_cwd, args) =>
        args.includes('rev-list') ? { code: 0, stdout, stderr: '' } : undefined,
      );
    // Where Foedrum's code runs from: never the Brewery's folder, whose origin is the Brewery's repository.
    const CODE = '/code/foedrum';

    it("fetches origin's main in the checkout of the code, not the Brewery's folder, and says how far it is behind", async () => {
      const { calls, git } = counting('41\n');
      const shell = serveShell(setup, {
        root: 'brewery',
        git,
        out: () => {},
        listen: () => {},
        checkout: () => CODE,
      });
      assert.ok(shell.behind, 'the shell of serve can tell');
      assert.equal(
        await shell.behind(),
        'this checkout is 41 commits behind origin/main: pull and restart serve to run them',
      );
      const fetches = calls.filter((call) => call.includes('fetch'));
      assert.deepEqual(
        fetches.map((call) => call[0]),
        [CODE],
      );
      assert.ok(fetches[0]?.includes('origin') && fetches[0].includes('main'), String(fetches[0]));
      // The count is made where the fetch was, and nothing runs in the Brewery's folder.
      assert.deepEqual(
        calls.filter((call) => call.includes('rev-list')).map((call) => call[0]),
        [CODE],
      );
      assert.equal(
        calls.some((call) => call[0] === 'brewery'),
        false,
        JSON.stringify(calls),
      );
    });

    it('says nothing, and runs no git, where the code has no checkout', async () => {
      const { calls, git } = counting('41\n');
      const shell = serveShell(setup, {
        root: 'brewery',
        git,
        out: () => {},
        listen: () => {},
        checkout: () => undefined,
      });
      assert.ok(shell.behind, 'the shell of serve can tell');
      assert.equal(await shell.behind(), undefined);
      assert.deepEqual(calls, []);
    });

    it("fetches in the checkout this code lies in when it is given no other, never the Brewery's folder", async () => {
      const { calls, git } = counting('41\n');
      const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
      assert.ok(shell.behind, 'the shell of serve can tell');
      await shell.behind();
      // From the test's own place: a copy of the tree with no .git is no checkout, and runs no git.
      const own = resolve(import.meta.dirname, '..', '..');
      assert.deepEqual(
        calls.filter((call) => call.includes('fetch')).map((call) => resolve(call[0] ?? '')),
        existsSync(join(own, '.git')) ? [own] : [],
      );
    });

    it('says nothing from the shell of serve when the checkout is not behind', async () => {
      const { git } = counting('0\n');
      const shell = serveShell(setup, {
        root: 'brewery',
        git,
        out: () => {},
        listen: () => {},
        checkout: () => CODE,
      });
      assert.ok(shell.behind, 'the shell of serve can tell');
      assert.equal(await shell.behind(), undefined);
    });

    it('says a failed fetch in one line, and rejects nothing', async () => {
      const { git } = fakeGit((_cwd, args) =>
        args.includes('fetch')
          ? { code: 128, stdout: '', stderr: 'fatal: could not read from remote repository\n' }
          : undefined,
      );
      const shell = serveShell(setup, {
        root: 'brewery',
        git,
        out: () => {},
        listen: () => {},
        checkout: () => CODE,
      });
      assert.ok(shell.behind, 'the shell of serve can tell');
      const line = await shell.behind();
      assert.ok(line !== undefined, 'a failed fetch says so');
      assert.ok(line.includes('could not read from remote repository'), line);
      assert.equal(line.includes('\n'), false, line);
    });

    it('runs no git until it is asked: regression test', () => {
      const { calls, git } = counting('41\n');
      serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
      assert.deepStrictEqual(calls, []);
    });
  });

  /** A git whose `clone` makes the folder it clones into, as git would. */
  const cloningGit = () =>
    fakeGit((_cwd, args) => {
      if (args[0] === 'clone') mkdirSync(args.at(-1) ?? '', { recursive: true });
      return undefined;
    });

  it("makes a managed repository's clone from GitHub, borrowing the user's clone's objects", async () => {
    const { calls, git } = cloningGit();
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const manager = await shell.worktrees(web({ source: 'managed' }));
    assert.equal(manager.root, join(workRoot, 'acme.web', 'attempts'));
    const cloned = calls.find(([, command]) => command === 'clone');
    assert.deepStrictEqual(cloned?.slice(1, -1), [
      'clone',
      '--bare',
      '--filter=blob:none',
      '--reference',
      clone,
      '--',
      'https://github.com/acme/web.git',
    ]);
    assert.equal(existsSync(join(workRoot, 'acme.web', 'clone.git')), true);
  });

  it("says on serve's output that the state branch removed a stale index.lock (ADR 0107)", async () => {
    const gitDir = join(workRoot, 'brewery-git', 'worktrees', 'state');
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, 'index.lock'), '');
    const { git } = fakeGit((_cwd, args) => {
      const [command, first] = args;
      if (command === 'ls-remote') return { code: 2, stdout: '', stderr: '' };
      if (command === 'rev-parse' && first === '--absolute-git-dir') {
        return { code: 0, stdout: `${gitDir}\n`, stderr: '' };
      }
      if (command === 'rev-parse' && first === '--path-format=absolute') {
        return { code: 0, stdout: `${join(workRoot, 'brewery-git')}\n`, stderr: '' };
      }
      if (command === 'rev-parse' || command === 'config')
        return { code: 1, stdout: '', stderr: '' };
      if (command === 'write-tree' || command === 'commit-tree') {
        return { code: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
      }
      return undefined;
    });
    const said: string[] = [];
    const shell = serveShell(setup, {
      root: 'brewery',
      git,
      out: (line) => said.push(line),
      listen: () => {},
    });
    const store = openSqliteEventStore(':memory:');
    try {
      await shell.stateBranch(store).start();
    } finally {
      store.close();
    }
    assert.deepStrictEqual(said, [
      `foedrum serve: removed a stale index.lock from the state worktree: ${join(gitDir, 'index.lock')}`,
    ]);
  });

  // A Brewery's clone with a packed-refs.lock that a killed git left, as a start meets it.
  const packedRefsStart = async (root: string, shellSetup: ServeSetup = setup) => {
    const common = join(workRoot, 'brewery-git');
    const packedLock = join(common, 'packed-refs.lock');
    mkdirSync(common, { recursive: true });
    writeFileSync(packedLock, '');
    const { git } = fakeGit((_cwd, args) => {
      const [command, first] = args;
      if (command === 'ls-remote') return { code: 2, stdout: '', stderr: '' };
      if (command === 'update-ref' && first === '-d' && existsSync(packedLock)) {
        return {
          code: 1,
          stdout: '',
          stderr: `error: Unable to create '${packedLock}': File exists.\n`,
        };
      }
      if (command === 'rev-parse' && first === '--absolute-git-dir') {
        return { code: 0, stdout: `${join(common, 'worktrees', 'state')}\n`, stderr: '' };
      }
      if (command === 'rev-parse' && first === '--path-format=absolute') {
        return { code: 0, stdout: `${common}\n`, stderr: '' };
      }
      if (command === 'rev-parse' || command === 'config')
        return { code: 1, stdout: '', stderr: '' };
      if (command === 'write-tree' || command === 'commit-tree') {
        return { code: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
      }
      return undefined;
    });
    const said: string[] = [];
    const shell = serveShell(shellSetup, {
      root,
      git,
      out: (line) => said.push(line),
      listen: () => {},
    });
    const store = openSqliteEventStore(':memory:');
    try {
      const started = await shell
        .stateBranch(store)
        .start()
        .then(
          (result) => ({ result }),
          (error: unknown) => ({ error }),
        );
      return { started, said, packedLock };
    } finally {
      store.close();
    }
  };

  it("removes a stale packed-refs.lock from the Brewery's clone at serve's start, says so, and goes on (#941)", async () => {
    const { started, said, packedLock } = await packedRefsStart('brewery');

    assert.deepStrictEqual(started, { result: { decision: 'ready' } });
    assert.equal(existsSync(packedLock), false);
    assert.deepStrictEqual(said, [
      `foedrum serve: removed a stale packed-refs.lock from the clone's common git folder: ${packedLock}`,
    ]);
  });

  it("leaves packed-refs.lock when the Brewery's checkout is also a local repository's clone, written another way (ADR 0351)", async () => {
    // Not built with join, which would normalise it back to the clone's own spelling.
    const { started, said, packedLock } = await packedRefsStart(`${clone}${sep}`);

    assert.ok('error' in started, 'the start stops');
    assert.match(String(started.error), /delete .*packed-refs\.lock once no git runs in/);
    assert.equal(existsSync(packedLock), true);
    assert.deepStrictEqual(said, []);
  });

  it("leaves packed-refs.lock when a local repository's clone is a link to the Brewery's checkout (ADR 0351)", async () => {
    const checkout = join(workRoot, 'brewery');
    const link = join(workRoot, 'brewery-link');
    mkdirSync(checkout, { recursive: true });
    // A junction on Windows, which needs no privilege; a link to a folder elsewhere.
    symlinkSync(checkout, link, 'junction');
    const linked = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          local: local({ workRoot, clones: { 'acme/web': link } }),
        },
      }),
    );

    const { started, said, packedLock } = await packedRefsStart(
      checkout,
      linked.kind === 'ready' ? linked.setup : assert.fail(),
    );

    assert.ok('error' in started, 'the start stops');
    assert.equal(existsSync(packedLock), true);
    assert.deepStrictEqual(said, []);
  });

  it("removes packed-refs.lock when only a managed repository borrows the Brewery's checkout (ADR 0351)", async () => {
    const managed = serveSetup(
      serveInputs({
        files: {
          ...serveInputs().files,
          config: config({}, { source: 'managed' }),
          local: local({ workRoot }),
        },
      }),
    );

    const { started, packedLock } = await packedRefsStart(
      clone,
      managed.kind === 'ready' ? managed.setup : assert.fail(),
    );

    assert.deepStrictEqual(started, { result: { decision: 'ready' } });
    assert.equal(existsSync(packedLock), false);
  });

  it('keeps listening for stop signals while serve shuts down, and stops listening after', () => {
    const calls: string[] = [];
    const listening = listenWhileServing({
      on: (name) => calls.push(`on ${name}`),
      off: (name) => calls.push(`off ${name}`),
    });
    const handler = () => {};
    listening.listen('SIGINT', handler);
    listening.listen('SIGHUP', handler);
    listening.stop();
    assert.deepStrictEqual(calls, ['on SIGINT', 'on SIGHUP', 'off SIGINT', 'off SIGHUP']);
  });

  it("opens a Brett attempt's scratch tree from the repository's clone (ADR 0313, regression test)", async () => {
    const calls: string[][] = [];
    const git = async (cwd: string, args: readonly string[]) => {
      calls.push([cwd, ...args]);
      return { code: 128, stdout: '', stderr: 'fatal: not a git repository\n' };
    };
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const tree = shell.commitTree?.(web()) ?? assert.fail('the shell opens no scratch tree');
    await assert.rejects(tree('c'.repeat(40), async () => undefined));
    const [first] = calls;
    assert.equal(first?.[0], worktreeClonePath(workRoot, web()));
    assert.ok(first?.includes('--git-common-dir'), JSON.stringify(first));
  });

  it('borrows nothing for a managed repository without a clone of the user', async () => {
    const { calls, git } = cloningGit();
    const shell = serveShell(setup, { root: 'brewery', git, out: () => {}, listen: () => {} });
    const { clone: _, ...managed } = web({ source: 'managed' });
    await shell.worktrees(managed);
    const cloned = calls.find(([, command]) => command === 'clone');
    assert.equal(cloned?.includes('--reference'), false);
  });

  it('runs the notify command through the runner it is given, in no sandbox (#1062)', async () => {
    const started: string[] = [];
    const exec: ExecProcess = async (file, args) => {
      started.push([file, ...args].join(' '));
      return { exitCode: 0, stdout: '', stderr: '', output: '' };
    };
    const shell = serveShell(setup, {
      root: 'brewery',
      git: fakeGit().git,
      out: () => {},
      listen: () => {},
      notify: exec,
    });
    const run = shell.notify ?? assert.fail('the shell has no runner for the notify command');
    await run('send it', [], { cwd: 'brewery', shell: true });
    assert.deepStrictEqual(started, ['send it']);
  });

  it('runs the notify command through the real process runner when given none (#1062)', () => {
    const shell = serveShell(setup, {
      root: 'brewery',
      git: fakeGit().git,
      out: () => {},
      listen: () => {},
    });
    // gh always runs through the real runner, which a unit test may not import.
    assert.ok(shell.gh, 'the shell has a runner for gh');
    assert.equal(shell.notify, shell.gh);
  });

  describe('keeping the machine awake while an attempt runs (ADR 0195)', () => {
    const caffeinate = { kind: 'caffeinate', program: '/usr/bin/caffeinate' } as const;
    const recording = () => {
      const started: string[] = [];
      const exec: ExecProcess = (file, args) => {
        started.push([file, ...args].join(' '));
        return new Promise(() => {});
      };
      return { started, exec };
    };

    it("holds the machine awake through this machine's mechanism, watching Foedrum's process", () => {
      const { started, exec } = recording();
      const shell = serveShell(setup, {
        root: 'brewery',
        git: fakeGit().git,
        out: () => {},
        listen: () => {},
        keepAwake: { mechanism: caffeinate, pid: 4242, exec },
      });
      (shell.awake ?? assert.fail('the shell has no hold')).attemptStarted();
      assert.deepStrictEqual(started, ['/usr/bin/caffeinate -i -w 4242']);
    });

    it('starts nothing when the Brewery or this machine says keepAwake: false', () => {
      const { started, exec } = recording();
      const off = serveSetup(
        serveInputs({
          files: { ...serveInputs().files, local: local({ workRoot, keepAwake: false }) },
        }),
      );
      const shell = serveShell(off.kind === 'ready' ? off.setup : assert.fail(), {
        root: 'brewery',
        git: fakeGit().git,
        out: () => {},
        listen: () => {},
        keepAwake: { mechanism: caffeinate, pid: 4242, exec },
      });
      (shell.awake ?? assert.fail('the shell has no hold')).attemptStarted();
      assert.deepStrictEqual(started, []);
    });

    it('starts nothing on a machine with no mechanism', () => {
      const { started, exec } = recording();
      const shell = serveShell(setup, {
        root: 'brewery',
        git: fakeGit().git,
        out: () => {},
        listen: () => {},
        keepAwake: { mechanism: { kind: 'none', why: 'no caffeinate on PATH' }, pid: 4242, exec },
      });
      (shell.awake ?? assert.fail('the shell has no hold')).attemptStarted();
      assert.deepStrictEqual(started, []);
    });
  });
});
