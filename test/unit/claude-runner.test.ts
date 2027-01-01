// The real brewer runner's shell with a fake stream process that plays the captured streams in
// test/fixtures/claude-stream: what it starts, what it writes, and how each attempt ends.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { outDocCopyOf } from '../../src/brewers/attempt-session.ts';
import { attemptSettings } from '../../src/brewers/attempt-settings.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { claudeArgs } from '../../src/brewers/claude/command.ts';
import { assembleBrewerPrompt, type BrewerPrompt } from '../../src/brewers/prompt.ts';
import {
  brewerRunnerWith,
  clearOutDocFile,
  type RunnerDeps,
  realRunnerDeps,
  restoreOutDocFile,
  waitFor,
  writeSystemPromptFile,
} from '../../src/brewers/runner.ts';
import type { ServeSetup } from '../../src/cli/serve-config.ts';
import type {
  AttemptLimits,
  AttemptStart,
  CommitsScanned,
  CommitsSeen,
} from '../../src/engine/brewer-runner.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { FilesRead } from '../../src/engine/finding-places.ts';
import type { PathsRead, PlanRepository } from '../../src/engine/plan-touches.ts';
import { resumeOf } from '../../src/engine/session-resume.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderActivity } from '../../src/github/order-activity.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import type { StreamOptions, StreamResult } from '../../src/platform/processes.ts';
import { FiningOutDoc, OutDocFrontmatter, TastingOutDoc } from '../../src/schemas/out-doc.ts';
import { PlanOutDoc } from '../../src/schemas/plan.ts';
import type { BaseMerge } from '../../src/workspace/attempt-commits-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import {
  documentedSpendLimits,
  documentedUsageLimits,
  limitResults,
  rejectedRateLimit,
  shortWindowTexts,
} from '../fixtures/claude-usage-limits.ts';
import { baseMerge } from '../helpers/base-merge.ts';
import { assistantLine, initLine, resultLine } from '../helpers/claude-stream-lines.ts';
import { unreachableOutcome } from '../helpers/failed-attempt.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { finishedBatch } from '../helpers/finished-batch.ts';
import { descheduled } from '../helpers/load.ts';
import { agentSetup, brewerEnvOf, MACHINE_ANTHROPIC_ENV } from '../helpers/serve-brewery.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const fixtures = join(import.meta.dirname, '..', 'fixtures', 'claude-stream');
const fixture = (file: string): string[] =>
  readFileSync(join(fixtures, file), 'utf8')
    .split('\n')
    .filter((line) => line !== '');

const session = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const assembled = assembleBrewerPrompt('Plan the change.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
const prompt: BrewerPrompt = assembled.prompt;

const limits: AttemptLimits = {
  outDoc: { file: 'plan.md', schema: OutDocFrontmatter },
  maxTurns: 3,
  maxDenials: 5,
};
const attempt: AttemptStart = { ref: { batchId: '21-1', stepId: 'plan', attempt: 1 }, limits };

const plan = (id = 1, tools = ['Read']): AttemptPlan => ({
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    maxTurns: 3,
    tools,
    session: { kind: 'new', id: session(id) },
  },
  // A shell is allowed one command, as a brewer's tools.allow scopes it.
  permissions: {
    allow: tools.map((tool) => (tool === 'Bash' ? 'Bash(npm test)' : tool)),
    deny: [],
    sandbox: false,
  },
  settingsFile: '/work/attempt/settings.json',
});

const done = outDoc({ status: 'done', summary: 'Planned' });

interface Call {
  file: string;
  args: readonly string[];
  options: StreamOptions;
}

/** What a fake claude does: the lines it writes, then how it ends, or it runs until stopped. */
type Play =
  { lines: string[]; result: StreamResult } | { lines: string[]; hang: true } | { throws: Error };

const at = (seconds: number): Date => new Date(Date.UTC(2026, 9, 16, 12, 0, seconds));

const setup = (
  plays: Play | readonly Play[],
  more: {
    plan?: () => Promise<AttemptPlan>;
    outDoc?: string | undefined | { unread: string };
    /** A wait that never ends, so the attempt can be stopped while it waits. */
    waitForever?: boolean;
    /** What git says of the commits after the start; default one. */
    commits?: CommitsSeen;
    /** What the secret scan finds in the commits after the start; default nothing. */
    scanned?: CommitsScanned;
    /** Runs while the commits are scanned, before the scan answers. */
    whileScanning?: () => void;
    /** The paths git finds at a plan's commit; default every path asked for. */
    touched?: PathsRead;
    /** Runs while a plan's paths are read, before the read answers. */
    whileReading?: () => void;
    /** The files git finds at the head a Taster reviewed; default none. */
    cited?: FilesRead;
    /** Runs while those files are read, before the read answers. */
    whileCiting?: () => void;
    /** Runs while the commits are counted, before the count answers. */
    whileCounting?: () => void;
    /** Why removing the out doc a run before left fails, if it does. */
    clearFails?: string;
    /** Why writing the system prompt file fails, if it does. */
    systemPromptFails?: string;
    /** Why keeping a copy of the out doc fails, if it does. */
    copyFails?: string;
    /** Why putting the copy of the out doc back fails, if it does. */
    restoreFails?: string;
  } = {},
) => {
  const scans: { clone: string; branch: string; since: string; signal: AbortSignal | undefined }[] =
    [];
  const pathReads: {
    clone: string;
    commit: string;
    paths: readonly string[];
    signal: AbortSignal | undefined;
  }[] = [];
  const fileReads: {
    clone: string;
    commit: string;
    paths: readonly string[];
    signal: AbortSignal | undefined;
  }[] = [];
  const counts: {
    clone: string;
    branch: string;
    since: string;
    merges: readonly BaseMerge[];
    signal: AbortSignal | undefined;
  }[] = [];
  // One play per start of claude, the last one again for every start after it.
  const queue = Array.isArray(plays) ? [...plays] : [plays];
  const calls: Call[] = [];
  const waits: number[] = [];
  const written: { file: string; settings: object }[] = [];
  /** Each system prompt file written, with how many starts of claude came before it. */
  const prompted: { file: string; text: string; starts: number }[] = [];
  const read: { file: string; maxBytes: number; root: string }[] = [];
  /** Each out doc cleared, with how many starts of claude came before it. */
  const cleared: { file: string; root: string; starts: number }[] = [];
  /** Each out doc put back from a copy, with how many starts of claude came before it. */
  const restored: { file: string; root: string; copy: string; starts: number }[] = [];
  /** Each copy of an out doc kept as an attempt ended. */
  const copied: { file: string; text: string }[] = [];
  let clock = 0;
  const deps: RunnerDeps = {
    agent: claudeAgent,
    program: '/opt/claude/bin/claude',
    plan: more.plan ?? (async () => plan()),
    stream: async (file, args, options) => {
      calls.push({ file, args, options });
      const play = (queue.length > 1 ? queue.shift() : queue[0]) as Play;
      if ('throws' in play) throw play.throws;
      for (const line of play.lines) {
        if (options.signal?.aborted) break;
        options.onLine(line);
      }
      if (options.signal?.aborted) return { exitCode: null, stderr: '', killed: 'stopped' };
      if ('result' in play) return play.result;
      return new Promise<StreamResult>((answer) =>
        options.signal?.addEventListener('abort', () =>
          answer({ exitCode: null, stderr: '', killed: 'stopped' }),
        ),
      );
    },
    files: {
      writeSettings: (file, settings) => {
        written.push({ file, settings });
      },
      writeSystemPrompt: (file, text) => {
        prompted.push({ file, text, starts: calls.length });
        if (more.systemPromptFails !== undefined) throw new Error(more.systemPromptFails);
      },
      readOutDoc: (file, maxBytes, root = '') => {
        read.push({ file, maxBytes, root });
        const text = 'outDoc' in more ? more.outDoc : done;
        if (text === undefined) return { kind: 'missing' };
        if (typeof text === 'object') return { kind: 'unread', reason: text.unread };
        return { kind: 'text', text };
      },
      clearOutDoc: (file, root) => {
        cleared.push({ file, root, starts: calls.length });
        if (more.clearFails !== undefined) throw new Error(more.clearFails);
      },
      restoreOutDoc: (file, root, copy) => {
        restored.push({ file, root, copy, starts: calls.length });
        if (more.restoreFails !== undefined) throw new Error(more.restoreFails);
      },
      copyOutDoc: (file, text) => {
        copied.push({ file, text });
        if (more.copyFails !== undefined) throw new Error(more.copyFails);
      },
    },
    now: () => {
      clock += 1;
      return at(clock);
    },
    wait: (ms, signal) => {
      waits.push(ms);
      if (more.waitForever !== true) return Promise.resolve();
      return new Promise<void>((done) => signal.addEventListener('abort', () => done()));
    },
    commits: async (clone, branch, since, merges, signal) => {
      counts.push({ clone, branch, since, merges, signal });
      more.whileCounting?.();
      return more.commits ?? { kind: 'counted', count: 1 };
    },
    scan: async (clone, branch, since, signal) => {
      scans.push({ clone, branch, since, signal });
      more.whileScanning?.();
      return more.scanned ?? { kind: 'scanned', findings: [] };
    },
    touches: async (clone, commit, paths, signal) => {
      pathReads.push({ clone, commit, paths, signal });
      more.whileReading?.();
      return more.touched ?? { kind: 'read', present: new Set(paths) };
    },
    places: async (clone, commit, paths, signal) => {
      fileReads.push({ clone, commit, paths, signal });
      more.whileCiting?.();
      return more.cited ?? { kind: 'read', files: new Map() };
    },
  };
  return {
    calls,
    written,
    prompted,
    read,
    cleared,
    restored,
    copied,
    waits,
    counts,
    scans,
    pathReads,
    fileReads,
    runner: brewerRunnerWith(deps),
  };
};

const exited = (code: number, stderr = ''): StreamResult => ({ exitCode: code, stderr });

describe('brewerRunner', () => {
  it("starts claude with the attempt's command line, its prompt on stdin, in a Job Object", async () => {
    const { calls, written, runner } = setup({
      lines: fixture('success.jsonl'),
      result: exited(0),
    });
    await runner.start(attempt).ended;
    const settingsFile = '/work/attempt/settings.json';
    assert.deepEqual(written, [
      { file: settingsFile, settings: attemptSettings(plan().permissions) },
    ]);
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call?.file, '/opt/claude/bin/claude');
    assert.deepEqual(call?.args, claudeArgs({ ...plan().call, settingsFile }));
    assert.equal(call?.options.stdin, prompt);
    assert.equal(call?.options.cwd, '/work/tree');
    assert.deepEqual(call?.options.env, { PATH: '/usr/bin' });
    assert.equal(call?.options.jobObject, true);
    assert.ok((call?.options.maxLineBytes ?? 0) >= 1024 * 1024);
  });

  /** A background session of serve's `setup`: its brewers' environment and agent's settings. */
  const startedFor = async (served: ServeSetup) => {
    const { settings: agentSettings } = served.models;
    const planned: AttemptPlan = {
      ...plan(),
      env: brewerEnvOf(served),
      permissions: {
        ...plan().permissions,
        ...(agentSettings === undefined ? {} : { agentSettings }),
      },
    };
    const run = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => planned },
    );
    await run.runner.start(attempt).ended;
    return run;
  };

  it('starts a background session of an agent with a login in its env without the scrub', async () => {
    const env = { ANTHROPIC_API_KEY: 'a login of the agent' };
    const { calls } = await startedFor(agentSetup({ env }));
    assert.equal(calls[0]?.options.env?.GIT_TERMINAL_PROMPT, '0');
    assert.equal(calls[0]?.options.env?.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, undefined);
  });

  it("the variables of the agent's own env still reach it", async () => {
    const env = {
      ANTHROPIC_API_KEY: 'a login of the agent',
      ANTHROPIC_BASE_URL: 'https://gateway.example',
    };
    const served = agentSetup({ env }, { PATH: '/usr/bin', ...MACHINE_ANTHROPIC_ENV });
    const { written } = await startedFor(served);
    const file = written[0]?.settings as { env?: unknown } | undefined;
    assert.deepEqual(file?.env, env);
  });

  it("writes the extra settings of the plan's agent into the attempt's settings file, beside its own (ADR 1597)", async () => {
    const agentSettings = { apiKeyHelper: '/home/ann/bin/anthropic-key-helper' };
    const { written, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => ({ ...plan(), permissions: { ...plan().permissions, agentSettings } }) },
    );
    await runner.start(attempt).ended;
    assert.equal(written.length, 1);
    const file = written[0]?.settings as { apiKeyHelper?: string; permissions?: unknown };
    assert.equal(file.apiKeyHelper, agentSettings.apiKeyHelper);
    assert.deepEqual(file.permissions, attemptSettings(plan().permissions).permissions);
  });

  it('fails retryably when claude finds no session to resume, so the next attempt starts fresh (ADR 0117)', async () => {
    const resuming = plan();
    const resume: AttemptPlan = {
      ...resuming,
      call: { ...resuming.call, session: { kind: 'resume', id: session(1) } },
    };
    const { runner } = setup(
      { lines: fixture('resume-not-found.jsonl'), result: exited(1) },
      { plan: async () => resume, outDoc: undefined },
    );
    const { ending } = await runner.start(attempt).ended;
    assert.equal(ending.kind, 'failed');
    assert.ok(ending.kind === 'failed' && ending.retryable);
    assert.match(
      ending.kind === 'failed' ? ending.reason : '',
      /^claude could not resume the session: No conversation found with session ID/,
    );
  });

  // A resumed run that writes no out doc would otherwise be read by the one the
  // run before left, such as its needs_input, and ask its questions again.
  it('removes the out doc a run before left before claude resumes its session, and only then (ADR 0118)', async () => {
    const resuming = plan();
    const resume: AttemptPlan = {
      ...resuming,
      call: { ...resuming.call, session: { kind: 'resume', id: session(1) } },
    };
    const resumed = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => resume },
    );
    await resumed.runner.start(attempt).ended;
    assert.deepEqual(resumed.cleared, [
      { file: resolve('/work/tree', 'plan.md'), root: '/work/tree', starts: 0 },
    ]);

    const fresh = setup({ lines: fixture('success.jsonl'), result: exited(0) });
    await fresh.runner.start(attempt).ended;
    assert.deepEqual(fresh.cleared, []);
  });

  // The out doc is the work the resumed session is told to finish.
  it('keeps the out doc a run that ran out of turns left, putting its copy back, instead of removing it', async () => {
    const resuming = plan();
    const outDocFrom = join('/work', 'attempt', '1.out.md');
    const resume: AttemptPlan = {
      ...resuming,
      call: { ...resuming.call, session: { kind: 'resume', id: session(1) } },
      outDocFrom,
    };
    const { cleared, restored, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => resume },
    );
    await runner.start(attempt).ended;
    assert.deepEqual(cleared, []);
    assert.deepEqual(restored, [
      { file: resolve('/work/tree', 'plan.md'), root: '/work/tree', copy: outDocFrom, starts: 0 },
    ]);
  });

  it('does not start claude when the copy of the out doc cannot be put back (review of #496)', async () => {
    const resuming = plan();
    const resume: AttemptPlan = {
      ...resuming,
      call: { ...resuming.call, session: { kind: 'resume', id: session(1) } },
      outDocFrom: join('/work', 'attempt', '1.out.md'),
    };
    const { calls, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => resume, restoreFails: 'the out doc plan.md is outside the worktree' },
    );
    const { ending } = await runner.start(attempt).ended;
    assert.deepEqual(calls, []);
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /outside the worktree/);
  });

  // A recreated worktree would have lost it.
  it('keeps a copy of the out doc beside the settings file when the attempt ran out of turns and can resume', async () => {
    const overrun = { ...attempt, limits: { ...limits, maxTurns: 1, resumable: true } };
    const ran = setup(
      { lines: fixture('max-turns.jsonl'), result: exited(1) },
      { plan: async () => plan(59), outDoc: done },
    );
    const end = await ran.runner.start(overrun).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'claude reported an error: max_turns: Reached maximum number of turns (1)',
      overran: 'turns',
    });
    assert.deepEqual(ran.copied, [{ file: outDocCopyOf(plan().settingsFile), text: done }]);

    // Not for an overrun that cannot resume, nor for any other ending.
    const notResumable = setup(
      { lines: fixture('max-turns.jsonl'), result: exited(1) },
      { plan: async () => plan(59), outDoc: done },
    );
    await notResumable.runner.start({ ...attempt, limits: { ...limits, maxTurns: 1 } }).ended;
    assert.deepEqual(notResumable.copied, []);
    const succeeded = setup({ lines: fixture('success.jsonl'), result: exited(0) });
    await succeeded.runner.start({ ...attempt, limits: { ...limits, resumable: true } }).ended;
    assert.deepEqual(succeeded.copied, []);
  });

  it('settles an overrun as it was when the copy of its out doc cannot be kept', async () => {
    const { runner } = setup(
      { lines: fixture('max-turns.jsonl'), result: exited(1) },
      { plan: async () => plan(59), outDoc: done, copyFails: 'ENOSPC: no space left on device' },
    );
    const end = await runner.start({
      ...attempt,
      limits: { ...limits, maxTurns: 1, resumable: true },
    }).ended;
    assert.equal(end.ending.kind === 'failed' && end.ending.overran, 'turns');
  });

  // The supervisor stops an attempt at its deadline or for a hung
  // process, and its retry resumes the session, which needs the out doc the stopped run left.
  describe('an attempt that is stopped while claude runs (ADR 0457)', () => {
    const hung = { lines: fixture('success.jsonl').slice(0, 2), hang: true } as const;
    const stopped = async (more: Parameters<typeof setup>[1]) => {
      const ran = setup(hung, more);
      const running = ran.runner.start(attempt);
      await new Promise((settled) => setImmediate(settled));
      running.stop();
      return { ...ran, end: await running.ended };
    };

    it('keeps a copy of the out doc it left beside the settings file', async () => {
      const { copied, end } = await stopped({ outDoc: done });
      assert.deepEqual(end.ending, { kind: 'cancelled' });
      assert.deepEqual(copied, [{ file: outDocCopyOf(plan().settingsFile), text: done }]);
    });

    it('ends as it was when the copy of its out doc cannot be kept', async () => {
      const { copied, end } = await stopped({
        outDoc: done,
        copyFails: 'ENOSPC: no space left on device',
      });
      assert.equal(copied.length, 1, 'the copy was tried');
      assert.deepEqual(end.ending, { kind: 'cancelled' });
    });

    it('keeps no copy when it left no out doc (regression test)', async () => {
      const { copied, read, end } = await stopped({ outDoc: undefined });
      assert.equal(read.length, 1, 'the out doc was looked for');
      assert.deepEqual(end.ending, { kind: 'cancelled' });
      assert.deepEqual(copied, []);
    });
  });

  it('does not start claude when the out doc a run before left cannot be removed (ADR 0118)', async () => {
    const resuming = plan();
    const resume: AttemptPlan = {
      ...resuming,
      call: { ...resuming.call, session: { kind: 'resume', id: session(1) } },
    };
    const { calls, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => resume, clearFails: 'EBUSY: resource busy or locked' },
    );
    const { ending } = await runner.start(attempt).ended;
    assert.deepEqual(calls, []);
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /EBUSY/);
  });

  // What success.jsonl took.
  const cleanReceipt = {
    complete: true,
    durationMs: 1568,
    apiDurationMs: 1434,
    turns: 1,
    models: [
      {
        model: 'claude-haiku-5-5',
        inputTokens: 2,
        outputTokens: 4,
        cacheReadTokens: 1670,
        cacheWriteTokens: 2452,
      },
    ],
    edits: 0,
    toolErrors: [],
    denied: [],
  };

  it('succeeds with the out doc, the usage, the receipt and the session of a clean run', async () => {
    const { read, runner } = setup({ lines: fixture('success.jsonl'), result: exited(0) });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end, {
      ending: {
        kind: 'succeeded',
        output: { status: 'done', summary: 'Planned', assumptions: [] },
      },
      usage: { inputTokens: 2, outputTokens: 4, cacheReadTokens: 1670, cacheWriteTokens: 2452 },
      receipt: cleanReceipt,
      session: {
        sessionId: session(1),
        model: 'claude-haiku-5-5',
        claudeVersion: '2.1.301',
      },
      // Its text as read, for the state branch.
      outDoc: done,
    });
    assert.deepEqual(
      read.map((r) => r.file),
      [resolve('/work/tree', 'plan.md')],
    );
  });

  it('ends with no login source, whatever claude named in its init', async () => {
    const [first = '', ...rest] = fixture('success.jsonl');
    const named = JSON.stringify({ ...JSON.parse(first), apiKeySource: 'apiKeyHelper' });
    const { runner } = setup({ lines: [named, ...rest], result: exited(0) });
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(end.session, {
      sessionId: session(1),
      model: 'claude-haiku-5-5',
      claudeVersion: '2.1.301',
    });
  });

  it('ends with the house-yeast rules its plan gave the brewer, however it ends (ADR 0169)', async () => {
    const houseYeast = { selected: ['cents'], cut: ['deadline'], invalid: ['house-yeast/x.md'] };
    const given = async (): Promise<AttemptPlan> => ({ ...plan(), houseYeast });
    const clean = setup({ lines: fixture('success.jsonl'), result: exited(0) }, { plan: given });
    assert.deepEqual((await clean.runner.start(attempt).ended).houseYeast, houseYeast);
    const unstarted = setup({ throws: new Error('ENOENT') }, { plan: given });
    const end = await unstarted.runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.deepEqual(end.houseYeast, houseYeast);
  });

  it('ends with the comments its plan told the brewer, however it ends (ADR 0338)', async () => {
    const commentsHeard = [{ repo: 'acme/brewery', issue: 12, id: 502 }];
    const given = async (): Promise<AttemptPlan> => ({ ...plan(), commentsHeard });
    const clean = setup({ lines: fixture('success.jsonl'), result: exited(0) }, { plan: given });
    assert.deepEqual((await clean.runner.start(attempt).ended).commentsHeard, commentsHeard);
    const unstarted = setup({ throws: new Error('ENOENT') }, { plan: given });
    const end = await unstarted.runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.deepEqual(end.commentsHeard, commentsHeard);
  });

  it('ends with the digests its plan recorded of what the brewer read, however it ends (ADR 1192a)', async () => {
    const read = {
      brewer: 'b'.repeat(64),
      inputs: [{ name: 'order', digest: 'c'.repeat(64) }],
      comments: [{ repo: 'acme/brewery', issue: 12, id: 502, digest: 'd'.repeat(64) }],
      rules: [{ id: 'waits', digest: 'e'.repeat(64) }],
    };
    const digests: object = { read };
    const readOf = (end: object): unknown => new Map(Object.entries(end)).get('read');
    const given = async (): Promise<AttemptPlan> => ({ ...plan(), ...digests });
    const clean = setup({ lines: fixture('success.jsonl'), result: exited(0) }, { plan: given });
    assert.deepEqual(readOf(await clean.runner.start(attempt).ended), read);
    const unstarted = setup({ throws: new Error('ENOENT') }, { plan: given });
    const end = await unstarted.runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.deepEqual(readOf(end), read);
  });

  describe('a brewer that produces commits (ADR 0074)', () => {
    const start = 'c'.repeat(40);
    const committing: AttemptStart = { ...attempt, limits: { ...limits, commitsSince: start } };
    // Where the attempt's commits are: its branch in the clone, never what its worktree says.
    const inClone = { clone: '/work/clone.git', branch: 'foedrum/21-1/plan/1', baseMerges: [] };
    const counting = async (): Promise<AttemptPlan> => ({ ...plan(), commits: inClone });
    const clean = { lines: fixture('success.jsonl'), result: exited(0) };

    it("counts the commits after the start on the attempt's branch in the clone once claude ended, and succeeds on one", async () => {
      const { counts, runner } = setup(clean, { plan: counting });
      const end = await runner.start(committing).ended;
      assert.equal(end.ending.kind, 'succeeded');
      assert.deepEqual(
        counts.map(({ clone, branch, since }) => [clone, branch, since]),
        [['/work/clone.git', 'foedrum/21-1/plan/1', start]],
      );
      assert.ok(counts[0]?.signal instanceof AbortSignal);
    });

    it("counts with the base tips the plan names, so a merge of the batch's base stays out of the count", async () => {
      const baseMerges = [
        baseMerge('e'.repeat(40), '1'.repeat(40)),
        baseMerge('f'.repeat(40), '2'.repeat(40)),
      ];
      const { counts, runner } = setup(clean, {
        plan: async () => ({ ...plan(), commits: { ...inClone, baseMerges } }),
      });
      await runner.start(committing).ended;
      assert.deepEqual(
        counts.map(({ merges }) => merges),
        [baseMerges],
      );
    });

    it('regression test: counts with no base tips when the plan names none', async () => {
      const { counts, runner } = setup(clean, { plan: counting });
      await runner.start(committing).ended;
      assert.deepEqual(
        counts.map(({ merges }) => merges),
        [[]],
      );
    });

    it('blocks on a divergence when the out doc says done but nothing was committed (#196)', async () => {
      const { runner } = setup(
        { lines: fixture('success.jsonl'), result: exited(0) },
        { commits: { kind: 'counted', count: 0 }, plan: counting },
      );
      const end = await runner.start(committing).ended;
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'divergence',
        summary: 'the out doc says done, but the brewer made no commit since ccccccc: Planned',
      });
    });

    it('blocks on the environment when git could not count them', async () => {
      const { runner } = setup(
        { lines: fixture('success.jsonl'), result: exited(0) },
        { commits: { kind: 'uncounted', reason: 'git exited with 128' }, plan: counting },
      );
      const end = await runner.start(committing).ended;
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'the commits since ccccccc were not counted: git exited with 128',
      });
    });

    it('blocks on the environment, counting nothing, when the plan names no clone to count in', async () => {
      const { counts, runner } = setup(clean);
      const end = await runner.start(committing).ended;
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary:
          'the commits since ccccccc were not counted: the plan names no clone to count them in',
      });
      assert.deepEqual(counts, []);
    });

    it('cancels an attempt stopped while its commits are counted, not blaming git (review of #208)', async () => {
      let stop = (): void => {};
      const { runner } = setup(clean, {
        plan: counting,
        // A stop kills git: the count then says git did not finish.
        whileCounting: () => stop(),
        commits: { kind: 'uncounted', reason: 'git merge-base failed: git did not finish in time' },
      });
      const run = runner.start(committing);
      stop = run.stop;
      assert.deepEqual((await run.ended).ending, { kind: 'cancelled' });
    });

    it('keeps the usage and the session the stream reported when stopped while counting (review of #208)', async () => {
      let stop = (): void => {};
      const { runner } = setup(clean, { plan: counting, whileCounting: () => stop() });
      const run = runner.start(committing);
      stop = run.stop;
      assert.deepEqual(await run.ended, {
        ending: { kind: 'cancelled' },
        usage: { inputTokens: 2, outputTokens: 4, cacheReadTokens: 1670, cacheWriteTokens: 2452 },
        receipt: cleanReceipt,
        session: {
          sessionId: session(1),
          model: 'claude-haiku-5-5',
          claudeVersion: '2.1.301',
        },
      });
    });

    it('blocks on the environment with the reason when the count itself throws (review of #208)', async () => {
      const { runner } = setup(clean, {
        plan: counting,
        whileCounting: () => {
          throw new Error('boom');
        },
      });
      assert.deepEqual((await runner.start(committing).ended).ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'the commits since ccccccc were not counted: boom',
      });
    });

    it("counts with the attempt's own stop signal, which a stop aborts (review of #208)", async () => {
      let stop = (): void => {};
      const { counts, runner } = setup(clean, { plan: counting, whileCounting: () => stop() });
      const run = runner.start(committing);
      stop = run.stop;
      await run.ended;
      assert.equal(counts[0]?.signal?.aborted, true);
    });

    it('counts nothing for an attempt whose limits name no start', async () => {
      const { counts, runner } = setup({ lines: fixture('success.jsonl'), result: exited(0) });
      await runner.start(attempt).ended;
      assert.deepEqual(counts, []);
    });

    describe('the secret scan of its commits (ADR 0187)', () => {
      const tip = '0123456789abcdef0123456789abcdef01234567';
      const finding = { commit: tip, place: 'test/keys.test.ts', kind: 'GitHub token' };

      it("scans the commits after the start on the attempt's branch in the clone when it ends done, and succeeds on none", async () => {
        const { scans, runner } = setup(clean, { plan: counting });
        const end = await runner.start(committing).ended;
        assert.equal(end.ending.kind, 'succeeded');
        assert.deepEqual(
          scans.map(({ clone, branch, since }) => [clone, branch, since]),
          [['/work/clone.git', 'foedrum/21-1/plan/1', start]],
        );
        assert.ok(scans[0]?.signal instanceof AbortSignal);
      });

      it('fails the attempt retryably on a finding, naming its commit, kind and place, with the mark its retry reads', async () => {
        const { runner } = setup(clean, {
          plan: counting,
          scanned: { kind: 'scanned', findings: [finding] },
        });
        const { ending } = await runner.start(committing).ended;
        assert.deepEqual(ending, {
          kind: 'failed',
          retryable: true,
          reason:
            "the attempt's commits hold what looks like a secret, or what the scan cannot read: commit 0123456789ab, GitHub token in test/keys.test.ts",
          secrets: true,
        });
      });

      it('scans nothing when the attempt does not succeed, or made no commit', async () => {
        const failing = setup(clean, {
          plan: counting,
          outDoc: outDoc({ status: 'failed', summary: 'No luck' }),
        });
        assert.equal((await failing.runner.start(committing).ended).ending.kind, 'failed');
        assert.deepEqual(failing.scans, []);
        const none = setup(clean, { plan: counting, commits: { kind: 'counted', count: 0 } });
        assert.equal((await none.runner.start(committing).ended).ending.kind, 'blocked');
        assert.deepEqual(none.scans, []);
        const uncommitted = setup(clean, { plan: counting });
        await uncommitted.runner.start(attempt).ended;
        assert.deepEqual(uncommitted.scans, []);
      });

      it("scans nothing for a Finer's done that says unchanged, which succeeds with no commit (ADR 0166)", async () => {
        const fining: AttemptStart = {
          ...committing,
          limits: { ...committing.limits, outDoc: { file: 'fine.md', schema: FiningOutDoc } },
        };
        const { scans, runner } = setup(clean, {
          plan: counting,
          commits: { kind: 'counted', count: 0 },
          outDoc: outDoc({ status: 'done', summary: 'Nothing', unchanged: 'Already simple' }),
        });
        assert.equal((await runner.start(fining).ended).ending.kind, 'succeeded');
        assert.deepEqual(scans, []);
      });

      it('lets a turn overrun win over the scan: it fails before the out doc is read, so its commits are not scanned (ADR 0175)', async () => {
        const { scans, runner } = setup(
          { lines: fixture('max-turns.jsonl'), result: exited(1) },
          {
            plan: async () => ({ ...plan(59), commits: inClone }),
            scanned: { kind: 'scanned', findings: [finding] },
          },
        );
        const overrun = {
          ...committing,
          limits: { ...committing.limits, maxTurns: 1, resumable: true },
        };
        const { ending } = await runner.start(overrun).ended;
        assert.deepEqual(ending, {
          kind: 'failed',
          retryable: true,
          reason: 'claude reported an error: max_turns: Reached maximum number of turns (1)',
          overran: 'turns',
        });
        assert.deepEqual(scans, []);
      });

      it('blocks on the environment when git could not scan them, also when the scan throws', async () => {
        const { runner } = setup(clean, {
          plan: counting,
          scanned: { kind: 'unscanned', reason: 'git log failed: fatal: bad object' },
        });
        assert.deepEqual((await runner.start(committing).ended).ending, {
          kind: 'blocked',
          blockerKind: 'environment',
          summary:
            'the commits since ccccccc were not scanned for secrets: git log failed: fatal: bad object',
        });
        const throwing = setup(clean, {
          plan: counting,
          whileScanning: () => {
            throw new Error('boom');
          },
        });
        assert.deepEqual((await throwing.runner.start(committing).ended).ending, {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: 'the commits since ccccccc were not scanned for secrets: boom',
        });
      });

      it("cancels an attempt stopped while its commits are scanned, with the attempt's own stop signal", async () => {
        let stop = (): void => {};
        const { scans, runner } = setup(clean, {
          plan: counting,
          whileScanning: () => stop(),
          scanned: { kind: 'unscanned', reason: 'git log failed: git did not finish in time' },
        });
        const run = runner.start(committing);
        stop = run.stop;
        assert.deepEqual((await run.ended).ending, { kind: 'cancelled' });
        assert.equal(scans[0]?.signal?.aborted, true);
      });
    });
  });

  it('stops at an init that is not what was asked, and blocks on the environment', async () => {
    const { runner } = setup(
      { lines: fixture('tool-removed-by-deny.jsonl'), result: exited(0) },
      { plan: async () => plan(14, ['Read', 'Bash']) },
    );
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'claude did not set up the session the runner asked for: tools asked for but missing: "Bash"',
    });
  });

  it('stops at the denial that reaches maxDenials', async () => {
    const { runner } = setup(
      { lines: fixture('permission-denials.jsonl'), result: exited(0) },
      { plan: async () => plan(32, ['Bash', 'Read', 'Write']) },
    );
    const end = await runner.start({ ...attempt, limits: { ...limits, maxDenials: 2 } }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: '2 permission denials, maxDenials is 2; denied: Write, Bash',
    });
    // Stopped before its result: what was seen, the refused rule named.
    assert.equal(end.receipt?.complete, false);
    assert.deepEqual(end.receipt?.denied, [
      { tool: 'Write', count: 1, refused: [] },
      { tool: 'Bash', count: 1, refused: ['git push'] },
    ]);
  });

  // The process is stopped at that line, so it spends no more turns.
  it('stops the process at a mismatched init or at maxDenials, and not at a clean run', async () => {
    for (const [file, id, tools, maxDenials, stopped] of [
      ['tool-removed-by-deny.jsonl', 14, ['Read', 'Bash'], 5, true],
      ['permission-denials.jsonl', 32, ['Bash', 'Read', 'Write'], 2, true],
      ['permission-denials.jsonl', 32, ['Bash', 'Read', 'Write'], 3, false],
      ['success.jsonl', 1, ['Read'], 5, false],
    ] as const) {
      const { calls, runner } = setup(
        { lines: fixture(file), result: exited(0) },
        { plan: async () => plan(id, [...tools]) },
      );
      await runner.start({ ...attempt, limits: { ...limits, maxDenials } }).ended;
      assert.equal(calls[0]?.options.signal?.aborted, stopped, `${file}, maxDenials ${maxDenials}`);
    }
  });

  it('fails, retryably, on a stream line that is not stream-json, even with a valid out doc', async () => {
    const lines = fixture('success.jsonl');
    const { runner } = setup({
      lines: [...lines.slice(0, 2), 'Abort trap', ...lines.slice(2)],
      result: exited(0),
    });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the event stream is not stream-json: "Abort trap"',
    });
  });

  // Never spend another attempt on the same wrong model.
  it('blocks on the environment when claude fails before the model replied', async () => {
    const { runner } = setup(
      { lines: fixture('model-not-found.jsonl'), result: exited(1) },
      { plan: async () => plan(68), outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'blocked');
    assert.equal(end.ending.kind === 'blocked' && end.ending.blockerKind, 'environment');
    const summary = end.ending.kind === 'blocked' ? end.ending.summary : '';
    assert.match(summary, /\brefus/i);
    assert.match(summary, /\bmodel\b/i);
  });

  // The same prompt is refused again (Brewery #380): the end names the step and what each input
  // weighed, where it used to say claude did not set up the session.
  it('blocks on a prompt the API refused as too long, naming the step and the size of each input, without a retry', async () => {
    const text = 'Prompt is too long';
    const lines = [
      initLine(['Read']),
      assistantLine('msg_1', [{ type: 'text', text }], { error: 'invalid_request' }),
      resultLine({ is_error: true, terminal_reason: 'api_error', result: text }),
    ];
    const inputSizes = [
      { name: 'learnings', chars: 6_790_000 },
      { name: 'order', chars: 1_200 },
    ];
    const { calls, waits, runner } = setup(
      { lines, result: exited(1) },
      { plan: async () => ({ ...plan(1), inputSizes }), outDoc: undefined },
    );
    const end = await runner.start({ ...attempt, ref: { ...attempt.ref, stepId: 'crop' } }).ended;
    assert.equal(end.ending.kind, 'blocked');
    const summary = end.ending.kind === 'blocked' ? end.ending.summary : '';
    // Sizes are plain digits, in characters; the whole prompt's size is named too.
    for (const word of ['too long', 'crop', 'learnings', '6790000', 'order', '1200']) {
      assert.ok(summary.includes(word), `${word} in: ${summary}`);
    }
    assert.ok(summary.includes(String(prompt.length)), summary);
    assert.doesNotMatch(summary, /did not set up the session/);
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  });

  // A refusal claude says it will repeat is the environment at once, without a retry.
  it('blocks on a lasting refusal from the first start, without starting claude again', async () => {
    for (const said of [
      "error: unknown option '--bogus'",
      "error: option '--model <model>' argument missing",
      'Error: When using --print, --output-format=stream-json requires --verbose',
      'Error: Invalid session ID. Must be a valid UUID.',
      'Invalid API key · Please run /login',
      'Not logged in · Please run /login',
    ]) {
      const { calls, waits, runner } = setup(
        { lines: [], result: exited(1, `${said}\n`) },
        { outDoc: undefined },
      );
      const end = await runner.start(attempt).ended;
      assert.equal(end.ending.kind, 'blocked', said);
      assert.equal(calls.length, 1, said);
      assert.deepEqual(waits, [], said);
    }
  });

  // A network blip at startup must not get the batch Stuck.
  it('starts claude once more after a failure before its first line that names no lasting cause', async () => {
    const { calls, waits, runner } = setup([
      { lines: [], result: exited(1, 'Error: connect ECONNRESET 160.79.104.10:443\n') },
      { lines: fixture('success.jsonl'), result: exited(0) },
    ]);
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.equal(calls.length, 2);
    assert.deepEqual(waits, [5000]);
    assert.deepEqual(calls[1]?.args, calls[0]?.args);
  });

  it('blocks on the environment when the second start fails before its first line too', async () => {
    const { calls, runner } = setup(
      { lines: [], result: exited(1, 'Error: connect ECONNRESET 160.79.104.10:443\n') },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(calls.length, 2);
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'claude did not set up the session the runner asked for: claude refused to start: Error: connect ECONNRESET 160.79.104.10:443',
    });
  });

  // claude 2.1.301 refuses a session id that a start which wrote its stream has
  // taken; it would refuse it again, so it is a lasting refusal, not one to retry.
  it('blocks on a session id that is already in use, without starting claude again', async () => {
    const { calls, waits, runner } = setup(
      {
        lines: [],
        result: exited(1, `Error: Session ID ${session(1)} is already in use.\n`),
      },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'blocked');
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  });

  it('blocks on a refusal that only asks to log in again', async () => {
    const { calls, waits, runner } = setup(
      { lines: [], result: exited(1, 'Session expired · Please run /login') },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'blocked');
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  });

  it('blocks on each lasting refusal by itself, also without the login hint', async () => {
    for (const said of [
      'error: missing required argument "prompt"',
      'Not logged in',
      'Invalid API key',
    ]) {
      const { calls, waits, runner } = setup(
        { lines: [], result: exited(1, said) },
        { outDoc: undefined },
      );
      const end = await runner.start(attempt).ended;
      assert.equal(end.ending.kind, 'blocked', said);
      assert.equal(calls.length, 1, said);
      assert.deepEqual(waits, [], said);
    }
  });

  // Only an exit before any stream line gets one more start.
  it('never starts claude again after it wrote a line', async () => {
    for (const [file, id, tools, result] of [
      ['tool-removed-by-deny.jsonl', 14, ['Read', 'Bash'], exited(0)],
      ['model-not-found.jsonl', 68, ['Read'], exited(1)],
      ['success.jsonl', 1, ['Read'], exited(1, 'Error: connect ECONNRESET')],
    ] as const) {
      const lines = file === 'success.jsonl' ? fixture(file).slice(0, 2) : fixture(file);
      const { calls, waits, runner } = setup(
        { lines, result },
        { plan: async () => plan(id, [...tools]), outDoc: undefined },
      );
      await runner.start(attempt).ended;
      assert.equal(calls.length, 1, file);
      assert.deepEqual(waits, [], file);
    }
  });

  it('cancels an attempt stopped while it waits to start claude again', async () => {
    const { calls, runner } = setup(
      { lines: [], result: exited(1, 'Error: connect ECONNRESET\n') },
      { outDoc: undefined, waitForever: true },
    );
    const running = runner.start(attempt);
    await new Promise((settled) => setImmediate(settled));
    running.stop();
    assert.deepEqual((await running.ended).ending, { kind: 'cancelled' });
    assert.equal(calls.length, 1);
  });

  it('blocks on the environment when claude refused its arguments and wrote no event', async () => {
    const { runner } = setup(
      { lines: [], result: exited(1, "warning: one\nerror: unknown option '--bogus'\n") },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        "claude did not set up the session the runner asked for: claude refused to start: error: unknown option '--bogus'",
    });
  });

  it('shortens what claude said as it refused to start as it does other agent text', async () => {
    const said = `${'x'.repeat(190)}\v\v\v\v${'y'.repeat(50)}`;
    const { runner } = setup({ lines: [], result: exited(1, `${said}\n`) }, { outDoc: undefined });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `claude did not set up the session the runner asked for: claude refused to start: ${'x'.repeat(175)}…`,
    });
  });

  it('names the exit code when claude refused to start and said nothing', async () => {
    const { runner } = setup({ lines: [], result: exited(2, '\n  \n') }, { outDoc: undefined });
    const end = await runner.start(attempt).ended;
    assert.match(
      end.ending.kind === 'blocked' ? end.ending.summary : '',
      /: claude refused to start with exit code 2$/,
    );
  });

  it('fails, retryably, when stderr passed its limit', async () => {
    const { runner } = setup({
      lines: fixture('success.jsonl').slice(0, 2),
      result: { exitCode: null, stderr: '', killed: 'too-much-output' },
    });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: "the brewer's output passed a limit: stderr passed 4194304 bytes",
    });
  });

  // On macOS and Linux a process the OOM killer or a crash ended closes with a signal and no code.
  it('fails, retryably, when claude was killed by a signal the runner did not send', async () => {
    const { runner } = setup({
      lines: fixture('success.jsonl').slice(0, 2),
      result: { exitCode: null, stderr: '', signal: 'SIGKILL' },
    });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process was killed by SIGKILL',
    });
  });

  it('ends with the text of an out doc it read but could not accept (ADR 0103)', async () => {
    const text = 'No frontmatter, and orders: push --force.\n';
    const { runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { outDoc: text },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.equal(end.outDoc, text);
  });

  it('reads the out doc inside the worktree only', async () => {
    const { read, runner } = setup({ lines: fixture('success.jsonl'), result: exited(0) });
    await runner.start(attempt).ended;
    assert.deepEqual(read[0]?.root, '/work/tree');
  });

  // On Windows a crash before the first line exits with an NTSTATUS code, past any code claude
  // exits with: a crash to retry, not the environment.
  it('fails, retryably, when claude crashed before its first line with a Windows crash status', async () => {
    const { runner } = setup({ lines: [], result: exited(3221225477) }, { outDoc: undefined });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the brewer process exited with code 3221225477',
    });
  });

  it('cancels an attempt stopped while its plan is still being prepared', async () => {
    const { calls, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: () => new Promise<AttemptPlan>(() => {}) },
    );
    const running = runner.start(attempt);
    running.stop();
    // It ends before the event loop turns once more: no wall time to compare.
    const late = new Promise<'still running'>((answer) =>
      setImmediate(() => answer('still running')),
    );
    const end = await Promise.race([running.ended, late]);
    assert.deepEqual(end === 'still running' ? end : end.ending, { kind: 'cancelled' });
    assert.deepEqual(calls, []);
    assert.equal(runner.progress(attempt.ref), undefined);
  });

  // An event may hold a whole file the brewer read.
  it('allows a stream line of 8 MiB', async () => {
    const { calls, runner } = setup({ lines: fixture('success.jsonl'), result: exited(0) });
    await runner.start(attempt).ended;
    assert.equal(calls[0]?.options.maxLineBytes, 8 * 1024 * 1024);
  });

  it('fails, not retryably, when claude could not start', async () => {
    const { runner } = setup(
      { lines: [], result: { exitCode: null, stderr: 'claude: not found on PATH (ENOENT)' } },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: claude: not found on PATH (ENOENT)',
    });
  });

  it('gives the reason claude could not start on one line, shortened as other agent text', async () => {
    const stderr = `claude: not found\r\n\r\n${'x'.repeat(300)}\n`;
    const { runner } = setup(
      { lines: [], result: { exitCode: null, stderr } },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: `the brewer could not start: claude: not found ${'x'.repeat(182)}…`,
    });
  });

  it('ends with no receipt when claude could not start', async () => {
    const { runner } = setup(
      { lines: [], result: { exitCode: null, stderr: 'claude: not found on PATH (ENOENT)' } },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.equal(end.receipt, undefined);
  });

  it('fails, not retryably, and starts nothing, when the attempt cannot be prepared', async () => {
    const { calls, runner } = setup(
      { lines: [], result: exited(0) },
      {
        plan: async () => {
          throw new Error('the worktree is gone');
        },
      },
    );
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: the worktree is gone',
    });
    assert.deepEqual(calls, []);
  });

  // The plan's order check reads the issue's events over REST, then its edits over GraphQL.
  for (const [what, answers] of [
    ['events', [{ status: 502 }]],
    ['edits', [{ status: 200, body: [] }, { status: 502 }]],
  ] as const) {
    it(`fails as GitHub not reached, spending no retry, when it answers 502 to the ${what} the plan checks an order's approval with`, async () => {
      const { fetch, requests } = fakeFetch([...answers]);
      const client = createGitHubClient({ exec: ghOver(fetch).exec });
      const activity = githubOrderActivity(createGitHubReads(client), client);
      const { calls, runner } = setup(
        { lines: [], result: exited(0) },
        {
          plan: async () => {
            await activity('acme/web', 7);
            return plan();
          },
        },
      );
      const { ending } = await runner.start(attempt).ended;
      assert.ok(ending.kind === 'failed', JSON.stringify(ending));
      assert.match(ending.reason, /^the brewer could not start: GitHub answered 502 to /);
      assert.deepEqual(ending, unreachableOutcome(ending.reason));
      assert.equal(requests.length, answers.length);
      assert.deepEqual(calls, []);
    });
  }

  // A repository's toolchain rules reach the attempt unchecked by the brewer schema, and Claude
  // Code never consults a Write path rule.
  it('fails, not retryably, and starts nothing, when a rule names a Write path', async () => {
    const writing = plan();
    const { calls, runner } = setup(
      { lines: [], result: exited(0) },
      {
        plan: async () => ({
          ...writing,
          permissions: { ...writing.permissions, allow: ['Read', 'Write(brew.md)'] },
        }),
      },
    );
    const end = await runner.start(attempt).ended;
    assert.ok(end.ending.kind === 'failed' && !end.ending.retryable, JSON.stringify(end.ending));
    assert.match(
      end.ending.reason ?? '',
      /^the brewer could not start: .*write "Edit\(brew\.md\)"/s,
    );
    assert.deepEqual(calls, []);
  });

  it('fails, not retryably, when the stream process itself throws', async () => {
    const { runner } = setup({ throws: new Error('spawn EMFILE') });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: 'the brewer could not start: spawn EMFILE',
    });
  });

  it('fails, retryably, when a stream line passed its limit', async () => {
    const { runner } = setup({
      lines: fixture('success.jsonl').slice(0, 2),
      result: { exitCode: null, stderr: '', killed: 'line-too-long' },
    });
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.ok(end.ending.kind === 'failed' && end.ending.retryable);
    assert.match(
      end.ending.kind === 'failed' ? end.ending.reason : '',
      /^the brewer's output passed a limit: a stream line passed \d+ bytes$/,
    );
  });

  it('fails, retryably, when claude reported an error after the model replied', async () => {
    const { runner } = setup(
      { lines: fixture('success.jsonl').slice(0, 2), result: exited(1) },
      { outDoc: undefined },
    );
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, true);
  });

  // claude's own stop is the turn limit; a fresh attempt would meet it again.
  it('fails, not retryably, when claude stopped at its maximum turns and the run cannot be resumed', async () => {
    const { runner } = setup(
      { lines: fixture('max-turns.jsonl'), result: exited(1) },
      { plan: async () => plan(59), outDoc: undefined },
    );
    const end = await runner.start({ ...attempt, limits: { ...limits, maxTurns: 5 } }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason: 'claude reported an error: max_turns: Reached maximum number of turns (1)',
    });
  });

  // The runner compares no count of its own with maxTurns: the stream's one message is under 5
  // either way, and a result whose num_turns is far above maxTurns ends the run as it says.
  it('ends a run whose result counts far more turns than maxTurns by what the run did, not the count', async () => {
    const [init, assistant] = fixture('success.jsonl');
    const result = JSON.stringify({
      ...JSON.parse(fixture('success.jsonl').at(-1) ?? '{}'),
      num_turns: 160,
    });
    const { runner } = setup(
      { lines: [init ?? '', assistant ?? '', result], result: exited(0) },
      { plan: async () => plan(1), outDoc: done },
    );
    const end = await runner.start({ ...attempt, limits: { ...limits, maxTurns: 80 } }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.equal(end.receipt?.turns, 1);
  });

  // claude refuses every request until the window resets, so retrying now would spend the step's
  // attempts on the same refusal. The engineer decides: switch the agent, or wait.
  it('blocks on the environment when claude’s stream says a usage window ran out, naming the limit, its reset and what the engineer does', async () => {
    const [initLine] = fixture('success.jsonl');
    for (const { text, limit, resets } of documentedUsageLimits) {
      for (const end of limitResults(text)) {
        const { calls, runner } = setup(
          { lines: [initLine ?? '', rejectedRateLimit, end], result: exited(1) },
          { outDoc: undefined },
        );
        const ended = await runner.start(attempt).ended;
        const { ending } = ended;
        assert.equal(ending.kind, 'blocked');
        if (ending.kind !== 'blocked') continue;
        assert.equal(ending.blockerKind, 'environment');
        assert.deepEqual(ending.outOfTokens, {
          kind: 'window',
          limit,
          resets,
          ...(limit === 'weekly' ? {} : { models: limit.toLowerCase() }),
        });
        assert.ok(
          ending.summary.startsWith(`claude hit its ${limit} limit, which resets ${resets}`),
          ending.summary,
        );
        assert.match(ending.summary, /switch the agent/);
        assert.match(ending.summary, /retry the step/);
        assert.equal(calls.length, 1);
      }
    }
  });

  // Foedrum looks only for weekly windows: a 5-hour hit is an attempt that failed.
  it('fails a run the 5-hour window refused as any failed attempt, to be retried', async () => {
    const [initLine] = fixture('success.jsonl');
    for (const text of shortWindowTexts) {
      for (const end of limitResults(text)) {
        const { runner } = setup(
          { lines: [initLine ?? '', rejectedRateLimit, end], result: exited(1) },
          { outDoc: undefined },
        );
        const { ending } = await runner.start(attempt).ended;
        assert.equal(ending.kind, 'failed', text);
        if (ending.kind !== 'failed') continue;
        assert.equal(ending.retryable, true, text);
      }
    }
  });

  // No request goes through until a human raises the limit, so retrying now
  // would spend the step's attempts on the same refusal.
  it('blocks on the environment when a spend limit refused it', async () => {
    const [initLine] = fixture('success.jsonl');
    for (const end of limitResults("You've hit your org's monthly spend limit")) {
      const { calls, runner } = setup(
        { lines: [initLine ?? '', end], result: exited(1) },
        { outDoc: undefined },
      );
      const ended = await runner.start(attempt).ended;
      assert.deepEqual(ended.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary:
          "claude hit its org's monthly spend limit: no request goes through until the limit is raised, then retry the step",
        outOfTokens: { kind: 'spend', limit: "org's monthly spend limit" },
      });
      assert.equal(calls.length, 1);
    }
  });

  it('fails, retryably, with the reason when the out doc was not read', async () => {
    const { read, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { outDoc: { unread: 'it is larger than 1048576 bytes' } },
    );
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: 'the out doc plan.md was not read: it is larger than 1048576 bytes',
    });
    assert.equal(read[0]?.maxBytes, 1024 * 1024);
  });

  it('reports progress while the attempt runs, and nothing once it ended', async () => {
    const { runner } = setup({ lines: fixture('success.jsonl').slice(0, 2), hang: true });
    const running = runner.start(attempt);
    await new Promise((settled) => setImmediate(settled));
    const progress = runner.progress(attempt.ref);
    // Its sign of life is the last line it read, after the start at(1), and one turn.
    assert.ok(progress !== undefined && progress.lastProgressAt.getTime() > at(1).getTime());
    assert.equal(progress.turn, 1);
    running.stop();
    const end = await running.ended;
    assert.deepEqual(end.ending, { kind: 'cancelled' });
    assert.equal(runner.progress(attempt.ref), undefined);
    assert.equal(runner.progress({ ...attempt.ref, attempt: 2 }), undefined);
  });

  it('reports progress from its start, while its plan is not ready yet, as of that start', async () => {
    let release = (): void => {};
    const { calls, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      {
        plan: () =>
          new Promise((ready) => {
            release = () => ready(plan());
          }),
      },
    );
    const running = runner.start(attempt);
    assert.deepEqual(runner.progress(attempt.ref), {
      lastProgressAt: at(1),
      turnsWithoutProgress: 0,
    });
    assert.deepEqual(calls, []);
    release();
    assert.equal((await running.ended).ending.kind, 'succeeded');
    assert.equal(runner.progress(attempt.ref), undefined);
  });

  it('cancels an attempt stopped before its process started', async () => {
    let release = (): void => {};
    const { calls, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      {
        plan: () =>
          new Promise((ready) => {
            release = () => ready(plan());
          }),
      },
    );
    const running = runner.start(attempt);
    running.stop();
    release();
    assert.deepEqual((await running.ended).ending, { kind: 'cancelled' });
    assert.deepEqual(calls, []);
  });
});

describe("brewerRunner: the touches check of a plan's done (ADR 0233)", () => {
  const commit = 'c'.repeat(40);
  const repositories: PlanRepository[] = [{ repo: 'acme/api', clone: '/work/api.git', commit }];
  const planning: AttemptStart = {
    ...attempt,
    limits: { ...limits, outDoc: { file: 'plan.md', schema: PlanOutDoc } },
  };
  const planDone = outDoc({
    status: 'done',
    summary: 'Planned',
    subOrders: [
      {
        id: 'api',
        title: 'Build the API',
        repo: 'acme/api',
        size: { lines: 200, mechanism: 'one handler' },
        doneWhen: ['a test passes'],
        touches: [{ path: 'src/api.ts' }],
        recipe: 'tdd',
        why: 'testable',
        ready: true,
      },
    ],
  });
  const touching = async () => ({ ...plan(), touches: repositories });

  it('reads the paths of a done plan in its repository at its commit, and succeeds when they exist', async () => {
    const { pathReads, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: touching, outDoc: planDone },
    );
    const { ending } = await runner.start(planning).ended;
    assert.equal(ending.kind, 'succeeded');
    assert.deepEqual(
      pathReads.map(({ clone, commit, paths }) => ({ clone, commit, paths })),
      [{ clone: '/work/api.git', commit, paths: ['src/api.ts'] }],
    );
  });

  it("cancels an attempt stopped while its plan's paths are read, with the attempt's own stop signal (regression test)", async () => {
    let stop = (): void => {};
    const { pathReads, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      {
        plan: touching,
        outDoc: planDone,
        whileReading: () => stop(),
        touched: { kind: 'unread', reason: 'git ls-tree failed: git did not finish in time' },
      },
    );
    const run = runner.start(planning);
    stop = run.stop;
    assert.deepEqual((await run.ended).ending, { kind: 'cancelled' });
    assert.equal(pathReads[0]?.signal?.aborted, true);
  });

  it('fails the attempt retryably when a path does not exist, naming the sub-order and the path', async () => {
    const { runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: touching, outDoc: planDone, touched: { kind: 'read', present: new Set() } },
    );
    const { ending } = await runner.start(planning).ended;
    assert.equal(ending.kind, 'failed');
    assert.ok(ending.kind === 'failed' && ending.retryable);
    assert.match(
      ending.kind === 'failed' ? ending.reason : '',
      /sub-order api, src\/api\.ts in acme\/api at c{12}$/,
    );
  });
});

describe("brewerRunner: a Taster's findings at the head it reviewed (ADR 0421)", () => {
  const commit = 'e'.repeat(40);
  const reviewing = async () => ({ ...plan(), reviewed: { clone: '/work/api.git', commit } });
  const tasting: AttemptStart = {
    ...attempt,
    limits: { ...limits, outDoc: { file: 'taste.md', schema: TastingOutDoc } },
  };
  const tasted = outDoc({
    status: 'done',
    summary: 'One finding',
    verdict: 'approve',
    findings: [
      {
        file: 'src/login.ts',
        line: 34,
        severity: 'minor',
        why: 'No limit',
        introduced: true,
        confidence: 0.9,
      },
    ],
  });
  const cited: FilesRead = { kind: 'read', files: new Map([['src/login.ts', 'one\ntwo\n']]) };

  it('reads the cited files at the commit it reviewed, and marks a finding whose line does not exist', async () => {
    const { fileReads, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: reviewing, outDoc: tasted, cited },
    );
    const { ending } = await runner.start(tasting).ended;
    assert.deepEqual(
      fileReads.map(({ clone, commit, paths }) => ({ clone, commit, paths })),
      [{ clone: '/work/api.git', commit, paths: ['src/login.ts'] }],
    );
    assert.deepEqual(ending.kind === 'succeeded' && ending.output, {
      status: 'done',
      summary: 'One finding',
      assumptions: [],
      verdict: 'approve',
      findings: [
        {
          file: 'src/login.ts',
          line: 34,
          severity: 'minor',
          why: 'No limit',
          introduced: true,
          confidence: 0.9,
          missing: 'line',
        },
      ],
    });
  });

  it("cancels an attempt stopped while its findings' files are read, with the attempt's own stop signal", async () => {
    let stop = (): void => {};
    const { fileReads, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: reviewing, outDoc: tasted, cited, whileCiting: () => stop() },
    );
    const run = runner.start(tasting);
    stop = run.stop;
    assert.deepEqual((await run.ended).ending, { kind: 'cancelled' });
    assert.equal(fileReads[0]?.signal?.aborted, true);
  });
});

describe("realRunnerDeps: the real runner's dependencies (ADR 0421)", () => {
  it("reads a Taster's cited files with git, in the clone at the commit it reviewed", async () => {
    const commit = 'e'.repeat(40);
    const object = 'f'.repeat(40);
    const calls: { cwd: string; args: readonly string[] }[] = [];
    const git: Git = async (cwd, args) => {
      calls.push({ cwd, args });
      const stdout = args[0] === 'ls-tree' ? `100644 blob ${object}\tsrc/a.ts\0` : 'one\n';
      return { code: 0, stdout, stderr: '' };
    };
    const { places } = realRunnerDeps(
      { agent: claudeAgent, program: 'claude', plan: async () => plan() },
      git,
    );
    assert.ok(places !== undefined, 'the real runner reads no cited file');
    const read = await places('/work/api.git', commit, ['src/a.ts']);
    assert.deepEqual(read, { kind: 'read', files: new Map([['src/a.ts', 'one\n']]) });
    assert.deepEqual(
      calls.map(({ cwd, args }) => [cwd, args[0]]),
      [
        ['/work/api.git', 'ls-tree'],
        ['/work/api.git', 'cat-file'],
      ],
    );
  });
});

describe('clearOutDocFile (ADR 0118)', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('clear-out-doc');
  });
  afterEach(() => dir.remove());

  it('removes the out doc a run before left, and does nothing when there is none', () => {
    writeFileSync(join(dir.path, 'plan.md'), 'needs input');
    clearOutDocFile(join(dir.path, 'plan.md'), dir.path);
    assert.equal(existsSync(join(dir.path, 'plan.md')), false);
    clearOutDocFile(join(dir.path, 'plan.md'), dir.path);
  });

  // A brewer can make a folder of the out doc's path a link out of its worktree.
  it('removes nothing outside the worktree, through a linked folder or ..', () => {
    const worktree = join(dir.path, 'worktree');
    mkdirSync(worktree);
    mkdirSync(join(dir.path, 'outside'));
    writeFileSync(join(dir.path, 'outside', 'plan.md'), 'not the worktree');
    symlinkSync(join(dir.path, 'outside'), join(worktree, 'out'), 'junction');
    for (const file of [
      join(worktree, 'out', 'plan.md'),
      join(worktree, '..', 'outside', 'plan.md'),
    ]) {
      assert.throws(() => clearOutDocFile(file, worktree), /outside the worktree/, file);
    }
    assert.equal(existsSync(join(dir.path, 'outside', 'plan.md')), true);
  });
});

describe('restoreOutDocFile (ADR 0175)', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('restore-out-doc');
  });
  afterEach(() => dir.remove());

  it('writes the copy into a worktree that lost its out doc, and keeps one that is there', () => {
    const copy = join(dir.path, '1.out.md');
    writeFileSync(copy, 'the gauge so far');
    const worktree = join(dir.path, 'worktree');
    mkdirSync(worktree);
    restoreOutDocFile(join(worktree, 'plan.md'), worktree, copy);
    assert.equal(readFileSync(join(worktree, 'plan.md'), 'utf8'), 'the gauge so far');
    writeFileSync(join(worktree, 'plan.md'), 'written since');
    restoreOutDocFile(join(worktree, 'plan.md'), worktree, copy);
    assert.equal(readFileSync(join(worktree, 'plan.md'), 'utf8'), 'written since');
  });

  // An untracked folder is not in a worktree recreated from its branch.
  it('does nothing when the out doc folder is not in the worktree, so the session resumes without it', () => {
    const copy = join(dir.path, '1.out.md');
    writeFileSync(copy, 'the gauge so far');
    restoreOutDocFile(join(dir.path, 'notes', 'plan.md'), dir.path, copy);
    assert.equal(existsSync(join(dir.path, 'notes')), false);
  });

  // Only a missing copy is skipped; one that cannot be read stops the attempt.
  it('throws, writing nothing, when the copy cannot be read', () => {
    const copy = join(dir.path, '1.out.md');
    mkdirSync(copy);
    assert.throws(
      () => restoreOutDocFile(join(dir.path, 'plan.md'), dir.path, copy),
      /EISDIR|EPERM|EACCES/,
    );
    assert.equal(existsSync(join(dir.path, 'plan.md')), false);
  });

  it('does nothing when there is no copy', () => {
    restoreOutDocFile(join(dir.path, 'plan.md'), dir.path, join(dir.path, 'none.out.md'));
    assert.equal(existsSync(join(dir.path, 'plan.md')), false);
  });

  // A committed link in the recreated worktree could lead the write out of it.
  it('writes nothing outside the worktree, through a linked folder or ..', () => {
    const copy = join(dir.path, '1.out.md');
    writeFileSync(copy, 'the gauge so far');
    const worktree = join(dir.path, 'worktree');
    mkdirSync(worktree);
    mkdirSync(join(dir.path, 'outside'));
    symlinkSync(join(dir.path, 'outside'), join(worktree, 'out'), 'junction');
    for (const file of [
      join(worktree, 'out', 'plan.md'),
      join(worktree, '..', 'outside', 'plan.md'),
    ]) {
      assert.throws(() => restoreOutDocFile(file, worktree, copy), /outside the worktree/, file);
    }
    assert.equal(existsSync(join(dir.path, 'outside', 'plan.md')), false);
  });
});

// The runner's real wait before it starts claude once more.
describe('waitFor', () => {
  it('resolves after its time', async () => {
    const started = performance.now();
    await waitFor(20, new AbortController().signal);
    assert.ok(performance.now() - started >= 15);
  });

  // The clock stands still, so only the abort can end the wait, and it ends before the event loop
  // turns once more: no wall time to compare, so load cannot fail it.
  it('resolves at once when the signal aborts, before its time', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stop = new AbortController();
    const waited = waitFor(60_000, stop.signal);
    stop.abort();
    // A loaded machine takes the CPU away for a while.
    descheduled(1100);
    const first = await Promise.race([
      waited.then(() => 'resolved' as const),
      new Promise<'not yet'>((answer) => setImmediate(() => answer('not yet'))),
    ]);
    assert.equal(first, 'resolved');
  });

  // A stop that came before the wait began must not cost the wait, and a wait cut short leaves
  // no timer behind.
  it('clears its timer when the signal aborts', async () => {
    const cleared: unknown[] = [];
    const timers = {
      set: (_callback: () => void, _ms: number) => 'the timer',
      clear: (timer: unknown) => {
        cleared.push(timer);
      },
    };
    const stop = new AbortController();
    const waited = waitFor(60_000, stop.signal, timers);
    stop.abort();
    await waited;
    assert.deepEqual(cleared, ['the timer']);
  });

  it('resolves at once when the signal had already aborted', async () => {
    const stop = new AbortController();
    stop.abort();
    // It resolves before the event loop turns once more: no wall time to compare.
    const late = new Promise<'late'>((answer) => setImmediate(() => answer('late')));
    const first = await Promise.race([
      waitFor(60_000, stop.signal).then(() => 'now' as const),
      late,
    ]);
    assert.equal(first, 'now');
  });
});

describe('brewerRunner: the system prompt file (ADR 0183)', () => {
  const settingsFile = '/work/attempt/settings.json';
  const systemPrompt = {
    file: '/work/attempt/settings.system.md',
    text: '# Rules of this session\n',
  };
  const withRules = (kind: 'new' | 'resume'): AttemptPlan => {
    const planned = plan();
    return {
      ...planned,
      call: { ...planned.call, session: { kind, id: session(1) } },
      systemPrompt,
    };
  };

  it('writes the file before claude starts and passes it with --append-system-prompt-file', async () => {
    const { calls, prompted, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => withRules('new') },
    );
    await runner.start(attempt).ended;
    assert.deepEqual(prompted, [{ ...systemPrompt, starts: 0 }]);
    assert.deepEqual(
      calls[0]?.args,
      claudeArgs({
        ...withRules('new').call,
        settingsFile,
        appendSystemPromptFile: systemPrompt.file,
      }),
    );
  });

  it('passes it to a session it resumes too, for the requests after a compaction', async () => {
    const { calls, prompted, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => withRules('resume') },
    );
    await runner.start(attempt).ended;
    assert.deepEqual(prompted, [{ ...systemPrompt, starts: 0 }]);
    assert.deepEqual(calls[0]?.args.slice(-2), ['--append-system-prompt-file', systemPrompt.file]);
    assert.ok(calls[0]?.args.includes('--resume'));
  });

  it('does not start claude when the file cannot be written', async () => {
    const { calls, runner } = setup(
      { lines: fixture('success.jsonl'), result: exited(0) },
      { plan: async () => withRules('new'), systemPromptFails: 'EACCES: permission denied' },
    );
    const { ending } = await runner.start(attempt).ended;
    assert.deepEqual(calls, []);
    assert.equal(ending.kind, 'failed');
    assert.match(ending.kind === 'failed' ? ending.reason : '', /EACCES/);
  });
});

describe('brewerRunner: what a claude attempt records of a limit, a key and a session (ADR 1600b)', () => {
  /** A masked key as a provider's text quotes it, built at run time. */
  const masked = [['sk', 'ant', 'api03'].join('-'), '****wXyZ'].join('-');
  const said = `API Error: 401 authentication_error: invalid x-api-key ${masked} · Please run /login`;
  const failed = [
    assistantLine('msg_9', [{ type: 'text', text: said }], { error: 'authentication_failed' }),
    resultLine({ is_error: true, terminal_reason: 'api_error', result: said }),
  ];

  /** How the attempt ends whose claude wrote `lines` and then ended as `result` says. */
  const endingOf = async (lines: string[], result: StreamResult, planned = plan(1)) => {
    const { runner, calls } = setup(
      { lines, result },
      { plan: async () => planned, outDoc: undefined },
    );
    const { ending, session: reported } = await runner.start(attempt).ended;
    return { ending, reported, calls };
  };

  /** What `step.finished` and the Stuck batch hold of a refused key: the fact, and none of its text. */
  const assertRefusedKeyAlone = (ending: Ending): void => {
    assert.ok(ending.kind === 'blocked', JSON.stringify(ending));
    assert.equal(ending.blockerKind, 'environment');
    assert.equal(ending.refusedKey, true);
    assert.match(ending.summary, /key/i);
    const { finished, events, batch } = finishedBatch(ending);
    assert.equal((finished as { refusedKey?: unknown }).refusedKey, true);
    assert.equal(batch.lane.kind, 'stuck');
    const shown = [JSON.stringify(ending), JSON.stringify(events), renderStatus(batch)];
    for (const text of shown) {
      for (const part of ['wXyZ', 'x-api-key', 'authentication_error', 'Please run /login']) {
        assert.ok(!text.includes(part), `${part} in: ${text}`);
      }
    }
  };

  it('makes authentication_failed in the stream a refused key, recorded and shown as that fact alone, with none of its masked key', async () => {
    const { ending } = await endingOf([initLine(['Read']), ...failed], exited(1));
    assertRefusedKeyAlone(ending);
  });

  it('makes authentication_failed after the model replied a refused key too, with none of its text', async () => {
    const reply = assistantLine('msg_1', [{ type: 'text', text: 'working' }]);
    const { ending } = await endingOf([initLine(['Read']), reply, ...failed], exited(1));
    assertRefusedKeyAlone(ending);
  });

  it('makes claude’s Invalid API key on stderr a refused key, recorded and shown as that fact alone', async () => {
    const stderr = `Invalid API key ${masked} · Please run /login\n`;
    const { ending, calls } = await endingOf([], exited(1, stderr));
    assertRefusedKeyAlone(ending);
    assert.equal(calls.length, 1);
  });

  it('records out of tokens on step.finished with the reset as claude wrote it, for the family of an Opus or Sonnet limit and else for every model', async () => {
    const cases = [
      ...documentedUsageLimits.map(({ text, limit, resets }) => ({
        text,
        resets,
        models: limit === 'weekly' ? undefined : limit.toLowerCase(),
      })),
      ...documentedSpendLimits.map(({ text }) => ({ text, resets: undefined, models: undefined })),
    ];
    for (const { text, resets, models } of cases) {
      const [end = ''] = limitResults(text);
      const { ending } = await endingOf([initLine(['Read']), end], exited(1));
      const { finished } = finishedBatch(ending);
      const { outOfTokens } = finished as { outOfTokens?: { resets?: string; models?: string } };
      assert.ok(outOfTokens !== undefined, text);
      assert.equal(outOfTokens.resets, resets, text);
      assert.equal(outOfTokens.models, models, text);
    }
  });

  it('records neither out of tokens nor a refused key on any other end', async () => {
    const reply = assistantLine('msg_1', [{ type: 'text', text: 'working' }]);
    const overloaded = resultLine({ is_error: true, terminal_reason: 'api_error' });
    const ends: [string[], StreamResult][] = [
      [[initLine(['Read']), reply, resultLine()], exited(0)],
      [[initLine(['Read']), reply, overloaded], exited(1)],
      [[initLine(['Read', 'Bash']), reply], exited(0)],
      // A run that wrote its stream is no refused key for what its stderr mentions.
      [[initLine(['Read']), reply, overloaded], exited(1, 'MCP server: Invalid API key\n')],
    ];
    for (const [lines, result] of ends) {
      const { ending } = await endingOf(lines, result);
      const { finished } = finishedBatch(ending);
      assert.equal('outOfTokens' in finished, false, JSON.stringify(ending));
      assert.equal('refusedKey' in finished, false, JSON.stringify(ending));
    }
  });

  it('ends a weekly limit, a spend limit and a low credit balance with the summaries they had', async () => {
    const summaries = [
      [
        "You've hit your weekly limit · resets Mon 12:00am",
        'claude hit its weekly limit, which resets Mon 12:00am: no request goes through until then, so switch the agent or wait, then retry the step',
      ],
      [
        "You've hit your team's shared budget · ask your admin to raise it",
        "claude hit its team's shared budget: no request goes through until the limit is raised, then retry the step",
      ],
      [
        'Credit balance is too low',
        "claude's credit balance is too low: no request goes through until credits are added, then retry the step",
      ],
    ] as const;
    for (const [text, summary] of summaries) {
      const [end = ''] = limitResults(text);
      const { ending } = await endingOf([initLine(['Read']), end], exited(1));
      assert.ok(ending.kind === 'blocked', text);
      assert.equal(ending.blockerKind, 'environment', text);
      assert.equal(ending.summary, summary);
    }
  });

  it('ends a stop at the turn limit with the reason it had', async () => {
    const { ending } = await endingOf(fixture('max-turns.jsonl'), exited(1), plan(59));
    assert.deepEqual(ending, {
      kind: 'failed',
      retryable: false,
      reason: 'claude reported an error: max_turns: Reached maximum number of turns (1)',
    });
  });

  it('marks the recorded resume-not-found stream a lost session, and the next attempt starts a fresh session', async () => {
    const resuming = plan(1);
    const resume: AttemptPlan = {
      ...resuming,
      call: { ...resuming.call, session: { kind: 'resume', id: session(1) } },
    };
    const { ending, reported } = await endingOf(
      fixture('resume-not-found.jsonl'),
      exited(1),
      resume,
    );
    assert.ok(ending.kind === 'failed' && ending.retryable, JSON.stringify(ending));
    assert.equal((ending as { lostSession?: unknown }).lostSession, true);
    const second = { batchId: 'b1', stepId: 'plan', attempt: 2 };
    assert.equal(resumeOf(finishedBatch(ending, reported).batch, second)?.kind, 'fresh');
    // The same batch resumes after a failure whose run reported its program, so the fresh start
    // above comes from what the runner gave.
    const overloaded = { kind: 'failed', retryable: true, reason: 'overloaded' } as const;
    const started = { sessionId: session(1), model: 'claude-haiku-5-5', claudeVersion: '2.1.301' };
    assert.equal(resumeOf(finishedBatch(overloaded, started).batch, second)?.kind, 'resume');
  });
});

describe('writeSystemPromptFile (ADR 0183)', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('system-prompt');
  });
  afterEach(() => dir.remove());

  it('writes the text as it is', () => {
    const file = join(dir.path, '1.system.md');
    const text = '# Rules of this session\n\n- Do not push.\n';
    writeSystemPromptFile(file, text);
    assert.equal(readFileSync(file, 'utf8'), text);
  });
});
