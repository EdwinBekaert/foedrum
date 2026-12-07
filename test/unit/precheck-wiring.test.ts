// The gate's wiring in scripts/precheck.ts (ADR 0252, ADR 0021): runHook hands the policies ten
// real dependencies, and runHookWhenMain the script's input, output and exit code. The processes
// are fakes that record their calls; the files are a project of the test's own, so a dependency
// dropped or swapped there lets a push through that a test below refuses.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { type Machine, runHook, runHookWhenMain } from '../../scripts/precheck.ts';
import type { ProcessOutcome, RunOptions } from '../../scripts/process-runner.ts';
import type { ExecOptions, ExecResult } from '../../src/platform/processes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const dirs: TempDir[] = [];
const tempDir = (prefix: string): string => {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir.path;
};
after(() => {
  for (const dir of dirs) dir.remove();
});

const execPath = '/fake/bin/node';
const npmCli = '/fake/lib/npm-cli.js';
const stopSignal = new AbortController().signal;

const hookInput = (command: string, cwd: string): string =>
  JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    cwd,
  });

// A project that holds package.json only, so its node_modules is not compared with a lock file.
const project = (): string => {
  const dir = tempDir('wiring-project');
  writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  return dir;
};

// What the fake processes answer.
interface Answers {
  // `git symbolic-ref -q HEAD` exits 1 on a detached HEAD.
  detached?: boolean;
  // The `npm run check` outcome.
  check?: ProcessOutcome;
  // What `git config -z --get-regexp` prints.
  config?: string;
  // gh's answers to `gh pr view` and `gh api`.
  view?: string;
}

interface Call {
  file: string;
  args: readonly string[];
  cwd: string;
  options: RunOptions | ExecOptions | undefined;
}

// A machine whose processes answer from `answers` and are recorded, in `env`.
const fakeMachine = (env: NodeJS.ProcessEnv, answers: Answers = {}) => {
  const spawned: Call[] = [];
  const executed: Call[] = [];
  const machine: Machine = {
    env,
    platform: process.platform,
    execPath,
    spawnProcess: async (file, args, cwd, options) => {
      spawned.push({ file, args, cwd, options });
      if (file === 'git') return { exitCode: answers.detached ? 1 : 0, output: '' };
      if (file === 'gh')
        return { exitCode: 0, output: args[0] === 'pr' ? (answers.view ?? '') : '' };
      return answers.check ?? { exitCode: 0, output: '' };
    },
    execProcess: async (file, args, options) => {
      executed.push({ file, args, cwd: options.cwd, options });
      const stdout =
        args[0] === 'config'
          ? (answers.config ?? '')
          : args[0] === 'for-each-ref'
            ? 'main\t\n'
            : '';
      const exitCode = args[0] === 'config' && answers.config === undefined ? 1 : 0;
      const result: ExecResult = { exitCode, stdout, stderr: '', output: stdout };
      return result;
    },
    findNpmCli: async () => ({ path: npmCli, tried: [] }),
    stop: async () => stopSignal,
  };
  return { machine, spawned, executed };
};

// The environment of a session working in `projectDir`, with a denylist of the test's own.
const sessionEnv = (projectDir: string, denylist?: string): NodeJS.ProcessEnv => ({
  CLAUDE_PROJECT_DIR: projectDir,
  FOEDRUM_DENYLIST:
    denylist ?? join(import.meta.dirname, '..', 'fixtures', 'denylist', 'empty.txt'),
});

const denylistWith = (words: string): string => {
  const path = join(tempDir('wiring-list'), 'denylist.txt');
  writeFileSync(path, `${words}\n`);
  return path;
};

describe('runHook runs the check of the push, as the machine starts it', () => {
  it('blocks a push whose check fails, and starts it with this node, npm, the tree and the stop signal', async () => {
    const dir = project();
    const failed = { exitCode: 1, output: 'src/a.ts: type error TS2322' };
    const { machine, spawned } = fakeMachine(sessionEnv(dir), { check: failed });
    const result = await runHook(hookInput('git push', dir), machine);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /^npm run check failed, so this command was blocked\./);
    assert.match(result.stderr, /type error TS2322/);
    const check = spawned.find(({ file }) => file === execPath);
    assert.deepEqual(check?.args, [npmCli, 'run', 'check', '--', '--no-tests']);
    assert.equal(check?.cwd, dir);
    assert.equal(check?.options?.signal, stopSignal);
  });

  it('lets a push whose check passes through', async () => {
    const dir = project();
    const { machine } = fakeMachine(sessionEnv(dir));
    assert.deepEqual(await runHook(hookInput('git push', dir), machine), {
      exitCode: 0,
      stderr: '',
    });
  });

  it('lets a call that does not name git or gh through, starting nothing', async () => {
    const dir = project();
    const { machine, spawned, executed } = fakeMachine(sessionEnv(dir));
    assert.deepEqual(await runHook(hookInput('ls -la src', dir), machine), {
      exitCode: 0,
      stderr: '',
    });
    assert.deepEqual([...spawned, ...executed], []);
  });
});

describe('runHook reads the tree it pushes from', () => {
  it('blocks a push from a checkout whose node_modules is out of date, before the check runs', async () => {
    const dir = project();
    const zod = { version: '4.6.5', integrity: 'sha512-z' };
    const packages = { '': {}, 'node_modules/zod': zod };
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ packages }));
    const { machine, spawned } = fakeMachine(sessionEnv(dir));
    const { exitCode, stderr } = await runHook(hookInput('git push', dir), machine);
    assert.equal(exitCode, 2);
    assert.match(
      stderr,
      /^node_modules is out of date with package-lock\.json \(.+\); run npm ci\n$/,
    );
    assert.equal(
      spawned.some(({ file }) => file === execPath),
      false,
    );
  });

  it('blocks a push whose HEAD is detached, asking git in the tree', async () => {
    const dir = project();
    const { machine, spawned } = fakeMachine(sessionEnv(dir), { detached: true });
    const { exitCode, stderr } = await runHook(hookInput('git push', dir), machine);
    assert.equal(exitCode, 2);
    assert.match(stderr, /^git push is blocked: HEAD is detached in /);
    const head = spawned.find(({ file }) => file === 'git');
    assert.deepEqual(head?.args, ['symbolic-ref', '-q', 'HEAD']);
    assert.equal(head?.cwd, dir);
  });

  it("blocks a push that git's configuration makes mirror, reading it in the tree", async () => {
    const dir = project();
    const config = 'remote.origin.mirror\ntrue\0';
    const { machine, executed } = fakeMachine(sessionEnv(dir), { config });
    const { exitCode, stderr } = await runHook(hookInput('git push', dir), machine);
    assert.equal(exitCode, 2);
    assert.match(stderr, /\(remote\.origin\.mirror true\)/);
    const read = executed.find(({ args }) => args[0] === 'config');
    assert.equal(read?.file, 'git');
    assert.equal(read?.cwd, dir);
  });
});

describe('runHook holds a push to the project', () => {
  it('blocks a push from a folder outside CLAUDE_PROJECT_DIR, running nothing', async () => {
    const [inside, outside] = [project(), project()];
    const { machine, spawned } = fakeMachine(sessionEnv(inside));
    const { exitCode, stderr } = await runHook(hookInput('git push', outside), machine);
    assert.equal(exitCode, 2);
    assert.match(stderr, /^git push is blocked: it runs in .*, outside the project/);
    assert.deepEqual(spawned, []);
  });

  it('blocks a push when the session names no project', async () => {
    const dir = project();
    const { machine } = fakeMachine({ FOEDRUM_DENYLIST: sessionEnv(dir).FOEDRUM_DENYLIST });
    const { exitCode, stderr } = await runHook(hookInput('git push', dir), machine);
    assert.equal(exitCode, 2);
    assert.match(stderr, /outside the project/);
  });
});

describe('runHook holds what a push or gh sends to the denylist the environment names', () => {
  it('blocks a push to a branch whose name holds a word, reading the commits through exec', async () => {
    const dir = project();
    const list = denylistWith('examplecorp');
    const { machine, executed } = fakeMachine(sessionEnv(dir, list));
    const { exitCode, stderr } = await runHook(
      hookInput('git push origin HEAD:refs/heads/examplecorp-x', dir),
      machine,
    );
    assert.equal(exitCode, 2);
    assert.match(stderr, /^git push is blocked: it would send a word .* at branch name\. /);
    assert.doesNotMatch(stderr, /example ?corp/i);
    assert.equal(executed.filter(({ args }) => args.includes('--patch')).length, 1);
    assert.ok(executed.every(({ cwd }) => cwd === dir));
  });

  it('lets the same push through when the list holds no such word', async () => {
    const dir = project();
    const { machine } = fakeMachine(sessionEnv(dir, denylistWith('othercorp')));
    const { exitCode } = await runHook(
      hookInput('git push origin HEAD:refs/heads/examplecorp-x', dir),
      machine,
    );
    assert.equal(exitCode, 0);
  });

  it('blocks a gh text with a word, inline or in a body file read from the hook folder', async () => {
    const dir = project();
    const { machine } = fakeMachine(sessionEnv(dir, denylistWith('examplecorp')));
    const inline = await runHook(
      hookInput('gh pr comment 5 --body "for ExampleCorp"', dir),
      machine,
    );
    assert.equal(inline.exitCode, 2);
    assert.match(inline.stderr, /^gh pr comment is blocked: it would send a word on your denylist/);
    writeFileSync(join(dir, 'body.md'), 'Thanks\nfor ExampleCorp\n');
    const file = await runHook(hookInput('gh pr comment 5 --body-file body.md', dir), machine);
    assert.equal(file.exitCode, 2);
    assert.match(file.stderr, /at gh pr comment --body-file body\.md:2\. /);
    assert.doesNotMatch(file.stderr, /example ?corp/i);
    writeFileSync(join(dir, 'body.md'), 'Thanks\n');
    assert.deepEqual(
      await runHook(hookInput('gh pr comment 5 --body-file body.md', dir), machine),
      { exitCode: 0, stderr: '' },
    );
  });
});

describe('runHook on gh pr ready and npx', () => {
  it('looks the pull request up through gh, and blocks one without the review summary', async () => {
    const dir = project();
    const head = 'a'.repeat(40);
    const view = JSON.stringify({
      number: 5,
      url: 'https://github.com/owner/repo/pull/5',
      headRefOid: head,
      comments: [],
    });
    const { machine, spawned } = fakeMachine(sessionEnv(dir), { view });
    const { exitCode, stderr } = await runHook(hookInput('gh pr ready 5', dir), machine);
    assert.equal(exitCode, 2);
    assert.match(stderr, /^gh pr ready is blocked: pull request #5 has no \/brew-review summary/);
    assert.deepEqual(
      spawned.filter(({ file }) => file === 'gh').map(({ args }) => args[0]),
      ['pr', 'api'],
    );
  });

  it('lets npx run a binary in node_modules/.bin of the package around cwd, and no other', async () => {
    const dir = project();
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', '.bin', 'biome'), '');
    mkdirSync(join(dir, 'src'));
    const { machine } = fakeMachine(sessionEnv(dir));
    const cwd = join(dir, 'src');
    assert.deepEqual(await runHook(hookInput('npx biome check', cwd), machine), {
      exitCode: 0,
      stderr: '',
    });
    const refused = await runHook(hookInput('npx prettier --write x.ts', cwd), machine);
    assert.equal(refused.exitCode, 2);
    assert.match(refused.stderr, /^`npx prettier` would download a package/);
  });
});

describe('runHookWhenMain', () => {
  const input = hookInput('git push --force', '/work/tree');

  it('reads the input, writes what the hook says to stderr and sets its exit code', async () => {
    const { machine } = fakeMachine({});
    const written: string[] = [];
    const exit: { exitCode?: number | string | null } = {};
    await runHookWhenMain(
      true,
      async () => input,
      machine,
      (text) => written.push(text),
      exit,
    );
    assert.equal(exit.exitCode, 2);
    assert.equal(written.length, 1);
    assert.match(written[0] ?? '', /^Force push is blocked/);
  });

  it('sets exit code 0 and writes nothing when the hook lets the call through', async () => {
    const { machine } = fakeMachine({});
    const written: string[] = [];
    const exit: { exitCode?: number | string | null } = { exitCode: 7 };
    const ls = hookInput('ls -la', '/work/tree');
    await runHookWhenMain(
      true,
      async () => ls,
      machine,
      (text) => written.push(text),
      exit,
    );
    assert.equal(exit.exitCode, 0);
    assert.deepEqual(written, []);
  });

  it('reads no input, writes nothing and sets no exit code when the file is only imported', async () => {
    const { machine, spawned, executed } = fakeMachine({});
    const calls: string[] = [];
    const exit: { exitCode?: number | string | null } = {};
    await runHookWhenMain(
      false,
      async () => {
        calls.push('read');
        return input;
      },
      machine,
      (text) => calls.push(`write ${text}`),
      exit,
    );
    assert.deepEqual(calls, []);
    assert.deepEqual([...spawned, ...executed], []);
    assert.equal('exitCode' in exit, false);
  });
});
