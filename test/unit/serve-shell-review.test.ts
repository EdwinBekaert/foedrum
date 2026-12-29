// serveShell's review session: the claude of a review through the process runner it is given, in a
// working copy of its own at the head, with its guarded command line, settings and tagged prompt,
// and its answer read into the record. A fake git, and a fake claude that answers with a stream
// captured from claude; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import type { ReviewRecord, ReviewRequest } from '../../src/engine/review-session.ts';
import { pathInside } from '../../src/platform/paths.ts';
import type { ExecOptions, ExecResult } from '../../src/platform/processes.ts';
import { fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { handHead, reviewStream, webSetup } from '../helpers/review-verdict.ts';
import { agentSetup, home } from '../helpers/serve-brewery.ts';

// What git lists as changed. The record names all but the last, so the two can be told apart.
const CHANGED = ['src/price.js', 'src/receipt.js', 'src/total.js'];

const RECORD: ReviewRecord = {
  items: [{ item: 'a discount from 100 euro', found: 'src/price.js' }],
  files: [
    { path: 'src/price.js', read: true },
    { path: 'src/receipt.js', read: false, why: 'only its import' },
  ],
  runs: [{ command: 'git diff --stat HEAD~1 HEAD', result: '2 files changed' }],
  problems: [
    {
      number: 7,
      path: 'src/price.js',
      line: 8,
      what: 'an order of exactly 100 euro pays full price',
      evidence: 'sum > 100',
      confidence: 0.8,
      checked: 'read',
    },
  ],
  notDone: [{ what: 'the tests', why: 'there are none' }],
  rules: [{ rule: 'from 100 euro', main: 'node main.js', branch: 'node branch.js' }],
};

const request = (fields: Partial<ReviewRequest> = {}): ReviewRequest => ({
  batchId: '12-1',
  pullRequest: 'https://github.com/acme/web/pull/1',
  head: handHead,
  inputs: {
    issue: 'ISSUE-MARK: give a discount',
    pullRequest: 'PULL-MARK: the discount',
    comments: ['COMMENT-MARK: mind the cents'],
    brief: 'BRIEF-MARK: checks passed',
  },
  ...fields,
});

/** The captured stream, run in `cwd`, whose final answer is `answer`. */
const streamOf = (cwd: string, answer: string, structured?: ReviewRecord): string =>
  reviewStream
    .replaceAll('/work/brewery/worktree', JSON.stringify(cwd).slice(1, -1))
    .split('\n')
    .map((line) => {
      if (line === '') return line;
      const event = JSON.parse(line) as {
        type: string;
        result?: string;
        structured_output?: ReviewRecord;
        message?: { content?: unknown };
      };
      const content = event.message?.content;
      if (Array.isArray(content)) {
        for (const block of content as { type: string; text?: string }[]) {
          if (block.type === 'text') block.text = answer;
        }
      }
      if (event.type === 'result') {
        event.result = answer;
        if (structured !== undefined) event.structured_output = structured;
      }
      return JSON.stringify(event);
    })
    .join('\n');

const answered = (cwd: string): ExecResult => {
  const stdout = streamOf(cwd, JSON.stringify(RECORD), RECORD);
  return { exitCode: 0, stdout, stderr: '', output: stdout };
};

interface ClaudeRun {
  file: string;
  args: readonly string[];
  options: ExecOptions;
  /** The settings file as claude would read it when it starts. */
  settings: {
    apiKeyHelper?: string;
    env?: Record<string, string>;
    sandbox?: {
      enabled?: boolean;
      failIfUnavailable?: boolean;
      credentials?: { envVars?: { name: string; mode: string }[] };
    };
    permissions?: { blockReadsOutsideWorkingDirectories?: boolean };
  };
}

/** The value the command line gives `option`. */
const optionValue = (args: readonly string[], option: string): string | undefined =>
  args.includes(option) ? args[args.indexOf(option) + 1] : undefined;

describe('serveShell: the session of a review of a pull request', () => {
  const nextFolder = suiteFolders('serve-shell-review');
  let workRoot: string;
  let setup: ServeSetup;
  beforeEach(() => {
    workRoot = nextFolder();
    setup = webSetup(workRoot);
  });

  /** Runs the review `asked` through serveShell's session, whose claude answers with `answer`. */
  const reviewed = async (
    asked: ReviewRequest = request(),
    answer: (cwd: string, options: ExecOptions) => ExecResult = answered,
    signal: AbortSignal = new AbortController().signal,
  ) => {
    const runs: ClaudeRun[] = [];
    const printed: string[] = [];
    const { calls, git } = fakeGit((cwd, args) => {
      if (args.includes('diff') || args.includes('diff-tree')) {
        return ok(args.includes('-z') ? `${CHANGED.join('\0')}\0` : `${CHANGED.join('\n')}\n`);
      }
      if (args.includes('--git-common-dir')) return ok(`${join(cwd, '.git')}\n`);
      if (args.includes('merge-base') || args.includes('rev-parse')) return ok(`${asked.head}\n`);
      return undefined;
    });
    const shell = serveShell(setup, {
      root: 'brewery',
      git,
      out: () => {},
      listen: () => {},
      checkout: () => undefined,
      gh: async () => ({ exitCode: 1, stdout: '', stderr: 'no GitHub here', output: '' }),
      checks: {
        exec: async () => ({ exitCode: 0, stdout: '', stderr: '', output: '' }),
        platform: 'linux',
        findBwrap: () => '/usr/bin/bwrap',
        realPath: (path: string) => path,
        gitDirOf: () => undefined,
        home: '/home/brewer',
      },
      review: async (file, args, options) => {
        const settingsFile = optionValue(args, '--settings') ?? assert.fail('no --settings');
        const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as ClaudeRun['settings'];
        runs.push({ file, args, options, settings });
        const result = answer(options.cwd, options);
        printed.push(result.stdout);
        return result;
      },
    });
    const session = shell.reviewSession;
    assert.ok(session, 'serveShell gives no review session');
    const result = await session(asked, signal);
    const [run, ...others] = runs;
    assert.ok(run, JSON.stringify(result));
    assert.deepEqual(others, []);
    return { result, run, stdout: printed[0] ?? '', gitCalls: calls };
  };

  it('runs claude in a working copy of its own, checked out at the head', async () => {
    const { run, gitCalls } = await reviewed();
    assert.equal(run.file, setup.claude);
    const { cwd } = run.options;
    assert.ok(pathInside(workRoot, cwd) !== undefined, cwd);
    assert.ok(
      gitCalls.some((call) => call.includes(cwd) && call.includes(handHead)),
      JSON.stringify(gitCalls),
    );
  });

  it('starts claude with the guards of a review and settings outside its working copy', async () => {
    const { run } = await reviewed();
    const { args, settings } = run;
    assert.ok(args.includes('--print'), `${args}`);
    assert.equal(optionValue(args, '--output-format'), 'stream-json');
    assert.equal(optionValue(args, '--permission-mode'), 'dontAsk');
    assert.equal(optionValue(args, '--setting-sources'), '');
    assert.ok(args.includes('--safe-mode'), `${args}`);
    assert.ok(args.includes('--strict-mcp-config'), `${args}`);
    assert.deepEqual(optionValue(args, '--tools')?.split(',').sort(), [
      'Bash',
      'Glob',
      'Grep',
      'Read',
    ]);
    assert.equal(settings.sandbox?.enabled, true);
    assert.equal(settings.sandbox.failIfUnavailable, true);
    assert.equal(settings.permissions?.blockReadsOutsideWorkingDirectories, true);
    const settingsFile = optionValue(args, '--settings') ?? '';
    assert.equal(pathInside(run.options.cwd, settingsFile), undefined, settingsFile);
  });

  it('gives claude no login of the machine in its environment', async (t) => {
    // What the shell that started serve may export, set here so no machine lacks it.
    for (const name of ['GH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'FOEDRUM_REVIEW_SHELL_MARK']) {
      const before = process.env[name];
      process.env[name] = 'exported by the shell';
      t.after(() => {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
      });
    }

    const { run } = await reviewed();
    const { env } = run.options;
    assert.ok(env, 'claude gets the environment of serve itself');
    assert.equal(env.HOME, home);
    assert.equal(env.PATH, '/usr/bin');
    const { base, forced } = setup.brewerEnv;
    const given = new Set([...Object.keys(base), ...Object.keys(forced)]);
    assert.deepEqual(
      Object.keys(process.env).filter(
        (name) => !given.has(name) && env[name] === process.env[name],
      ),
      [],
    );
  });

  it('gives a review the settings of the agent in use and denies its key to commands', async () => {
    const apiKeyHelper = '/home/ann/bin/anthropic-key-helper';
    const env = { ANTHROPIC_API_KEY: 'a key of the agent' };
    setup = { ...setup, models: agentSetup({ apiKeyHelper, env }).models };

    const { run } = await reviewed();
    const { settings } = run;
    assert.equal(settings.apiKeyHelper, apiKeyHelper);
    assert.deepEqual(settings.env, env);
    assert.deepEqual(settings.sandbox?.credentials?.envVars, [
      { name: 'ANTHROPIC_API_KEY', mode: 'deny' },
    ]);
  });

  it('stops the running claude when serve stops the review', async () => {
    const stop = new AbortController();
    const aborted: (boolean | undefined)[] = [];
    const stoppedMidway = (cwd: string, options: ExecOptions): ExecResult => {
      aborted.push(options.signal?.aborted);
      stop.abort();
      aborted.push(options.signal?.aborted);
      return answered(cwd);
    };

    await reviewed(request(), stoppedMidway, stop.signal);
    assert.deepEqual(aborted, [false, true]);
  });

  it('gives claude the texts of the order and its pull request as tagged data', async () => {
    const { run } = await reviewed();
    const prompt = run.options.stdin ?? '';
    const tagged = /<(untrusted-input-[0-9a-f]{32})[^>]*>\n[\s\S]*?\n<\/\1>/g;
    const inside = prompt.match(tagged)?.join('\n') ?? '';
    for (const mark of ['ISSUE-MARK', 'PULL-MARK', 'COMMENT-MARK', 'BRIEF-MARK']) {
      assert.ok(inside.includes(mark), `${mark} is not tagged in:\n${prompt}`);
    }
  });

  it('tells claude which files a review of named files is of', async () => {
    const { run } = await reviewed(request({ files: ['docs/design/tip-jar.md'] }));
    assert.ok(run.options.stdin?.includes('docs/design/tip-jar.md'), run.options.stdin);
  });

  it('answers with the record claude gave, the changed files and the stream', async () => {
    const { result, stdout } = await reviewed();
    assert.deepEqual(result, { kind: 'done', changed: CHANGED, record: RECORD, stream: stdout });
  });

  it('is failed, with the reason, when claude fails', async () => {
    const { result } = await reviewed(request(), () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'API Error: the model was overloaded',
      output: 'API Error: the model was overloaded',
    }));
    assert.equal(result.kind, 'failed', JSON.stringify(result));
    assert.match(result.kind === 'failed' ? result.reason : '', /overloaded/);
  });

  it('is failed when the answer of claude is no record', async () => {
    const { result } = await reviewed(request(), (cwd) => {
      const stdout = streamOf(cwd, 'I could not review it.');
      return { exitCode: 0, stdout, stderr: '', output: stdout };
    });
    assert.equal(result.kind, 'failed', JSON.stringify(result));
    assert.match(result.kind === 'failed' ? result.reason : '', /record/i);
  });
});
