// What the kept package's code does where its input is not the expected one: a tool or a file that
// answers something else, and a command that writes nothing when only imported. Fakes answer for
// gh, tar and npm; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { installPackage } from '../../scripts/install-package/core.ts';
import { writeCommitWhenMain } from '../../scripts/package-commit.ts';
import type { RunProcess } from '../../scripts/process-runner.ts';
import { cliFromCheckout } from '../../src/cli/cli-main.ts';
import { fetchPackageBehind, packageCommit } from '../../src/cli/package-behind.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeGit } from '../helpers/attempt-worktrees.ts';
import { cannedGhLogin, MADE_UP_GH, noDenylist } from '../helpers/canned-gh.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { installedPackage } from '../helpers/installed-package.ts';
import { local, serveInputs } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const COMMIT = 'a1'.repeat(20);
const OTHER = 'b2'.repeat(20);

let folder: TempDir;
beforeEach(() => {
  folder = makeTempDir('kept-package-edges');
});
afterEach(() => folder.remove());

describe('installPackage, where a tool answers something else', () => {
  interface Answers {
    /** The commit GitHub reads the argument as. */
    sha?: string;
    /** The file `gh run download` leaves in its folder. */
    downloads?: string;
    /** What `npm root --global` prints. */
    root?: string;
  }

  const machine = ({ sha = COMMIT, downloads = 'foedrum-0.0.0.tgz', root }: Answers) => {
    const calls: string[] = [];
    const lines: string[] = [];
    const answer = (args: string[]): string => {
      const asked = args.at(-1) ?? '';
      if (asked.includes('/commits/')) return JSON.stringify({ sha });
      if (asked.includes('/runs?')) {
        const found = { id: 7, head_sha: sha, event: 'push', head_branch: 'main' };
        return JSON.stringify({ workflow_runs: [found] });
      }
      if (asked.includes('/jobs?')) {
        return JSON.stringify({ jobs: [{ id: 1, name: 'ci-ok', conclusion: 'success' }] });
      }
      if (asked.includes('/artifacts?')) {
        return JSON.stringify({ artifacts: [{ name: `foedrum-${sha}`, expired: false }] });
      }
      if (args[1] === 'download') {
        const into = args.at(-1) ?? '';
        mkdirSync(into, { recursive: true });
        writeFileSync(join(into, downloads), '');
        return '';
      }
      if (args[0] === '-xOf') return JSON.stringify({ commit: sha });
      return args[0] === 'root' ? (root ?? '') : '';
    };
    const run: RunProcess = async (file, args) => {
      calls.push(`${file} ${args.join(' ')}`);
      return { exitCode: 0, output: answer(args) };
    };
    const install = (asked: string) =>
      installPackage([asked], { run, out: (line) => lines.push(line), root: folder.path });
    return { install, run, calls, said: () => lines.join('\n') };
  };

  /** A global folder of npm's that holds a package of `COMMIT`, as npm prints it. */
  const globalRoot = (): string => {
    const modules = join(folder.path, 'global');
    installedPackage(join(modules, 'foedrum'), COMMIT);
    return modules;
  };

  it('takes a commit written in upper case', async () => {
    const { install, said } = machine({ root: `${globalRoot()}\n` });
    assert.equal(await install(COMMIT.slice(0, 8).toUpperCase()), 0, said());
  });

  it('finds the folder npm names among its warnings', async () => {
    const { install, said } = machine({ root: `${globalRoot()}\nnpm warn Unknown env config\n` });
    assert.equal(await install(COMMIT), 0, said());
  });

  it('refuses a commit GitHub reads as another, a branch or a tag of that name', async () => {
    const { install, calls, said } = machine({ sha: OTHER });
    assert.equal(await install(COMMIT.slice(0, 7)), 1, said());
    assert.match(said(), new RegExp(OTHER));
    assert.equal(calls.length, 1, calls.join('\n'));
  });

  it('refuses a package that holds no tarball, before tar and npm', async () => {
    const { install, calls, said } = machine({ downloads: 'notes.txt' });
    assert.equal(await install(COMMIT), 1, said());
    assert.match(said(), /holds no tarball/);
    assert.deepEqual(
      calls.filter((call) => !call.startsWith('gh ')),
      [],
    );
  });

  it('fails when npm names no global folder', async () => {
    const { install, said } = machine({ root: 'npm warn Unknown env config\n' });
    assert.equal(await install(COMMIT), 1, said());
    assert.match(said(), /named no folder/);
  });

  it('gives every gh, tar and npm call a deadline of 5 minutes and the stop signal', async () => {
    const { run } = machine({ root: `${globalRoot()}\n` });
    const { signal } = new AbortController();
    const tools = new Set<string>();
    const given: unknown[] = [];
    const code = await installPackage([COMMIT], {
      run: (file, args, cwd, options) => {
        tools.add(file);
        given.push(options);
        return run(file, args, cwd);
      },
      out: () => {},
      root: folder.path,
      signal,
    });
    assert.equal(code, 0);
    assert.deepEqual([...tools].sort(), ['gh', 'npm', 'tar']);
    assert.deepEqual(
      given,
      given.map(() => ({ timeoutMs: 300_000, signal })),
    );
  });

  it('says that the deadline ended a call that did not answer in time', async () => {
    const lines: string[] = [];
    const code = await installPackage([COMMIT], {
      run: async () => ({ exitCode: null, output: '', killed: 'timed-out' }),
      out: (line) => lines.push(line),
      root: folder.path,
    });
    assert.equal(code, 1);
    assert.deepEqual(lines, ['gh api failed: timed out after 300 s']);
  });
});

describe('serve of a checkout, with a commit file beside its code', () => {
  it('says how far the checkout is behind and asks GitHub nothing, with the store serve passes', async () => {
    const ready = serveSetup(
      serveInputs({
        files: { ...serveInputs().files, local: local({ workRoot: join(folder.path, 'work') }) },
      }),
    );
    const setup = ready.kind === 'ready' ? ready.setup : assert.fail(ready.problems.join('; '));
    const { git } = fakeGit((_cwd, args) =>
      args.includes('rev-list') ? { code: 0, stdout: '41\n', stderr: '' } : undefined,
    );
    const gh = ghOver(async () => new Response(JSON.stringify({ ahead_by: 7 })));
    const shell = serveShell(setup, {
      root: folder.path,
      git,
      out: () => {},
      listen: () => {},
      checkout: () => '/code/foedrum',
      packageModule: installedPackage(join(folder.path, 'package'), COMMIT),
      gh: gh.exec,
    });
    const store = openSqliteEventStore(':memory:');
    try {
      assert.equal(
        await shell.behind?.(undefined, store),
        'this checkout is 41 commits behind origin/main: pull and restart serve to run them',
      );
      assert.deepEqual(gh.calls, []);
    } finally {
      store.close();
    }
  });
});

describe('the command that writes the commit of the package', () => {
  const written = () => join(folder.path, 'dist', 'commit.json');
  beforeEach(() => mkdirSync(join(folder.path, 'dist')));

  it('writes nothing when its file is only imported', () => {
    writeCommitWhenMain(false, folder.path, { GITHUB_SHA: COMMIT });
    assert.equal(existsSync(written()), false);
  });

  it("writes the run's commit, and an empty one where CI names none", () => {
    writeCommitWhenMain(true, folder.path, { GITHUB_SHA: COMMIT });
    assert.deepEqual(JSON.parse(readFileSync(written(), 'utf8')), { commit: COMMIT });
    writeCommitWhenMain(true, folder.path, {});
    assert.deepEqual(JSON.parse(readFileSync(written(), 'utf8')), { commit: '' });
  });
});

describe('the reader of an installed package', () => {
  it('reports a commit file it cannot read, which is not a missing one', () => {
    const module = installedPackage(join(folder.path, 'package'), COMMIT);
    // A folder where the file should be: there is something, and it cannot be read.
    mkdirSync(join(folder.path, 'broken', 'dist', 'commit.json'), { recursive: true });
    const broken = module.replace('/package/', '/broken/');
    assert.equal(packageCommit(module), COMMIT);
    assert.throws(() => packageCommit(broken), { code: 'EISDIR' });
  });

  it('does not end serve for a commit file it cannot read, and says so in one line', async () => {
    mkdirSync(join(folder.path, 'broken', 'dist', 'commit.json'), { recursive: true });
    const module = installedPackage(join(folder.path, 'package'), COMMIT);
    const ready = serveSetup(
      serveInputs({
        files: { ...serveInputs().files, local: local({ workRoot: join(folder.path, 'work') }) },
      }),
    );
    const setup = ready.kind === 'ready' ? ready.setup : assert.fail(ready.problems.join('; '));
    const shell = serveShell(setup, {
      root: folder.path,
      git: fakeGit().git,
      out: () => {},
      listen: () => {},
      checkout: () => undefined,
      packageModule: module.replace('/package/', '/broken/'),
    });
    const store = openSqliteEventStore(':memory:');
    try {
      assert.match(
        (await shell.behind?.(undefined, store)) ?? '',
        /^could not read the commit of this installed package: EISDIR[^\n]*$/,
      );
    } finally {
      store.close();
    }
  });

  it('says in one line that the count could not be recorded', async () => {
    const { exec } = ghOver(async () => new Response(JSON.stringify({ ahead_by: 41 })));
    const store = {
      withTransaction: () => {
        throw new Error('database is locked');
      },
    };
    assert.equal(
      await fetchPackageBehind({ exec, commit: COMMIT, store }),
      'could not record how far main is past this package: database is locked',
    );
  });

  it('says nothing of main in status where the Brewery has no store yet', async () => {
    mkdirSync(join(folder.path, '.foedrum'));
    const result = await cliFromCheckout(['status', '--watch'], folder.path, {
      exec: cannedGhLogin(async (file) => {
        throw new Error(`status started ${file}`);
      }),
      resolve: (name) => (name === 'gh' ? MADE_UP_GH : `/made-up/bin/${name}`),
      denylist: noDenylist,
      env: {},
      checkout: () => undefined,
      packageModule: installedPackage(join(folder.path, 'package'), COMMIT),
      board: {
        stream: {
          isTTY: true,
          columns: 100,
          rows: 30,
          on: () => {},
          off: () => {},
          cursorTo: () => true,
          moveCursor: () => true,
          clearLine: () => true,
          clearScreenDown: () => true,
          write: (text) => {
            assert.doesNotMatch(text, /behind/);
            if (text === 'No live batches.') process.emit('SIGBREAK', 'SIGBREAK');
            return true;
          },
        },
        env: { TERM: 'xterm' },
      },
    });
    assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '' });
  });
});
