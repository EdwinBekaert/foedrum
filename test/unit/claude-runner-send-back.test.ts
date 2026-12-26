// The checks before a brewer's end in the real brewer runner's shell, with a fake stream process
// that plays the captured streams in test/fixtures/claude-stream and a fake check process: a failure goes back to
// the same session once, with `--resume`, and the second end is the attempt's.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { claudeArgs } from '../../src/brewers/claude-command.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, type RunnerDeps } from '../../src/brewers/runner.ts';
import type { SendBackPlan } from '../../src/brewers/send-back.ts';
import type { AttemptLimits, AttemptStart, CommitsSeen } from '../../src/engine/brewer-runner.ts';
import type {
  ExecOptions,
  ExecResult,
  StreamOptions,
  StreamResult,
} from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import type { PathsChanged } from '../../src/workspace/attempt-commits-git.ts';
import {
  scheduledAttempt,
  startedAttempt,
  succeededAttempt,
} from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import { stepLimits } from '../helpers/step-limits.ts';

const fixtures = join(import.meta.dirname, '..', 'fixtures', 'claude-stream');
const fixture = (file: string): string[] =>
  readFileSync(join(fixtures, file), 'utf8')
    .split('\n')
    .filter((line) => line !== '');

// resumed.jsonl resumes the session of success.jsonl (the fixtures' manifest).
const sessionId = '00000000-0000-4000-8000-000000000001';
const start = 'c'.repeat(40);

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');

const limits: AttemptLimits = {
  outDoc: { file: 'brew.md', schema: OutDocFrontmatter },
  maxTurns: 3,
  commitsSince: start,
};
const attempt: AttemptStart = {
  ref: { batchId: '21-1', stepId: 'implement', attempt: 1 },
  limits,
};

const sendBack: SendBackPlan = {
  checks: [
    { check: 'typecheck', command: 'tsc', files: false },
    { check: 'lint', command: 'biome lint', files: true },
    { check: 'test', command: 'node --test', files: true },
  ],
  redTests: ['test/a.test.ts'],
  deadlineAt: '2026-10-16T13:00:00.000Z',
  env: { PATH: '/usr/bin' },
  unsandboxed: false,
};

const plan = (more: Partial<AttemptPlan> = {}): AttemptPlan => ({
  cwd: '/work/tree',
  env: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-test' },
  prompt: assembled.prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    maxTurns: 3,
    tools: ['Read'],
    session: { kind: 'new', id: sessionId },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: '/work/attempt/settings.json',
  commits: { clone: '/work/clone.git', branch: 'foedrum/21-1/implement/1', baseMerges: [] },
  sendBack,
  ...more,
});

const clean: StreamResult = { exitCode: 0, stderr: '' };
const plays = [fixture('success.jsonl'), fixture('resumed.jsonl')];

/** A runner whose claude plays success.jsonl, then resumed.jsonl, and whose checks answer `failing`. */
const setup = (
  options: {
    plan?: AttemptPlan;
    /** The check commands that fail, by their first word or two; default none. */
    failing?: (command: string) => boolean;
    changed?: PathsChanged;
    /** The out docs claude leaves, one per start. */
    outDocs?: string[];
    withChecks?: boolean;
    /** What the first start of claude plays; default success.jsonl. */
    first?: string[];
    /** What the second start of claude plays; default resumed.jsonl. */
    resumed?: string[];
    /** Runs while a check runs, before it answers. */
    whileChecking?: () => void;
    /** The clock the runner reads; default a fixed time. */
    clock?: { now: Date };
    /** Runs as claude starts, before it writes a line, with how many starts there were. */
    onStart?: (starts: number) => void;
    /** Why the second start of claude throws, if it does. */
    resumeThrows?: string;
    /** Why the settings of the run that sends it back cannot be written, if they cannot. */
    resumeUnwritten?: string;
    /** What git says of the commits after the start; default one. */
    commits?: CommitsSeen;
  } = {},
) => {
  const starts: { args: readonly string[]; options: StreamOptions }[] = [];
  const checked: { command: string; options: ExecOptions | undefined }[] = [];
  const failing = options.failing ?? (() => false);
  const docs = options.outDocs ?? [outDoc({ status: 'done', summary: 'Implemented' })];
  const deps: RunnerDeps = {
    agent: claudeAgent,
    program: '/opt/claude/bin/claude',
    plan: async () => options.plan ?? plan(),
    stream: async (_file, args, streamOptions) => {
      starts.push({ args, options: streamOptions });
      options.onStart?.(starts.length);
      if (starts.length === 2 && options.resumeThrows !== undefined) {
        throw new Error(options.resumeThrows);
      }
      const played = [options.first ?? plays[0], options.resumed ?? plays[1]];
      for (const line of played[Math.min(starts.length, played.length) - 1] ?? []) {
        streamOptions.onLine(line);
      }
      // As the real stream process answers a stop.
      if (streamOptions.signal?.aborted === true) {
        return { exitCode: null, stderr: '', killed: 'stopped' };
      }
      return clean;
    },
    files: {
      writeSettings: () => {
        // The first run's settings are written before claude starts.
        if (starts.length === 1 && options.resumeUnwritten !== undefined) {
          throw new Error(options.resumeUnwritten);
        }
      },
      writeSystemPrompt: () => {},
      readOutDoc: () => ({
        kind: 'text',
        text: docs[Math.min(starts.length, docs.length) - 1] ?? '',
      }),
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
      copyOutDoc: () => {},
    },
    now: () => options.clock?.now ?? new Date('2026-10-16T12:00:00.000Z'),
    wait: async () => {},
    commits: async () => options.commits ?? { kind: 'counted', count: 1 },
    scan: async () => ({ kind: 'scanned', findings: [] }),
    touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
    ...(options.withChecks === false
      ? {}
      : {
          checks: async (command: string, _args: readonly string[], execOptions?: ExecOptions) => {
            checked.push({ command, options: execOptions });
            options.whileChecking?.();
            if (execOptions?.signal?.aborted === true) {
              const stopped: ExecResult = {
                exitCode: null,
                stdout: '',
                stderr: '',
                output: '',
                killed: 'stopped',
              };
              return stopped;
            }
            const fails = failing(command);
            const output = fails ? `src/a.ts:3 ${command} found a problem\n` : '';
            const result: ExecResult = {
              exitCode: fails ? 1 : 0,
              stdout: output,
              stderr: '',
              output,
            };
            return result;
          },
        }),
    changed: async () => options.changed ?? { kind: 'listed', paths: ['src/a.ts'] },
  };
  return { starts, checked, runner: brewerRunnerWith(deps) };
};

describe('brewerRunner: the checks before the end (ADR 0381)', () => {
  it('a failing check sends the brewer back once in the same session', async () => {
    const fixed = outDoc({ status: 'done', summary: 'Fixed the lint' });
    const { starts, checked, runner } = setup({
      failing: (command) => command.startsWith('biome lint'),
      outDocs: [outDoc({ status: 'done', summary: 'Implemented' }), fixed],
    });
    const end = await runner.start(attempt).ended;
    assert.equal(starts.length, 2);
    // The same session, resumed, with the failure as its message.
    assert.deepEqual(
      starts[1]?.args,
      claudeArgs({
        ...plan().call,
        session: { kind: 'resume', id: sessionId },
        settingsFile: '/work/attempt/settings.json',
      }),
    );
    const message = String(starts[1]?.options.stdin);
    assert.match(message, /lint exited with 1/);
    assert.match(message, /biome lint "src\/a\.ts"/);
    assert.match(message, /found a problem/);
    // It stopped at the first failure: typecheck, then lint, and not the test line.
    assert.deepEqual(
      checked.map(({ command }) => command),
      ['tsc', 'biome lint "src/a.ts"'],
    );
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Fixed the lint', assumptions: [] },
    });
  });

  it("starts the resumed run's stall clock when the resume starts, not when the first run did", async () => {
    const clock = { now: new Date('2026-10-16T12:00:00.000Z') };
    const resumedAt = new Date('2026-10-16T12:40:00.000Z');
    let atResume: Date | undefined;
    const made = setup({
      failing: () => true,
      clock,
      // The first session and its checks took 40 minutes, past any brewer's stall minutes.
      whileChecking: () => {
        clock.now = resumedAt;
      },
      onStart: (count) => {
        if (count === 2) atResume = made.runner.progress(attempt.ref)?.lastProgressAt;
      },
    });
    await made.runner.start(attempt).ended;
    assert.equal(made.starts.length, 2);
    assert.equal(atResume?.getTime(), resumedAt.getTime());
  });

  it('lets a resumed run that ends within its own maxTurns succeed, whatever the first run took', async () => {
    // Each start of claude gets --max-turns of its own: here one turn each, two in all.
    const oneTurn: AttemptStart = { ...attempt, limits: { ...limits, maxTurns: 1 } };
    const { starts, runner } = setup({ failing: () => true });
    const end = await runner.start(oneTurn).ended;
    assert.equal(starts.length, 2);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.equal(end.receipt?.turns, 2);
  });

  it('a second failure lets the session end', async () => {
    const { starts, checked, runner } = setup({ failing: () => true });
    const end = await runner.start(attempt).ended;
    // Sent back once: claude started twice, and the checks ran once, before the send-back.
    assert.equal(starts.length, 2);
    assert.deepEqual(
      checked.map(({ command }) => command),
      ['tsc'],
    );
    // The recipe's green is the gate: the attempt ends as the session did.
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('runs the checks in the worktree, in their environment, in a Job Object through the shell, before the deadline', async () => {
    const { starts, checked, runner } = setup();
    const end = await runner.start(attempt).ended;
    assert.equal(starts.length, 1);
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(
      checked.map(({ command }) => command),
      ['tsc', 'biome lint "src/a.ts"', 'node --test "test/a.test.ts"'],
    );
    for (const { options } of checked) {
      assert.equal(options?.cwd, '/work/tree');
      assert.deepEqual(options?.env, { PATH: '/usr/bin' });
      assert.equal(options?.shell, true);
      assert.equal(options?.jobObject, true);
      assert.ok((options?.timeoutMs ?? 0) > 0);
      assert.ok((options?.timeoutMs ?? Infinity) < 60 * 60 * 1000);
    }
  });

  it('adds the usage of both runs and keeps the resumed session', async () => {
    const once = await setup().runner.start(attempt).ended;
    const twice = await setup({ failing: () => true }).runner.start(attempt).ended;
    // success.jsonl's modelUsage is the first run: 2 / 4 / 1670 / 2452. resumed.jsonl's modelUsage,
    // 4 / 8 / 5399 / 2898, holds that session so far, so the resumed run added 2 / 4 / 3729 / 446
    // (the fixture's own usage). Both runs count once: their sum is the resumed run's modelUsage.
    assert.deepEqual(once.usage, {
      inputTokens: 2,
      outputTokens: 4,
      cacheReadTokens: 1670,
      cacheWriteTokens: 2452,
    });
    assert.deepEqual(twice.usage, {
      inputTokens: 2 + 2,
      outputTokens: 4 + 4,
      cacheReadTokens: 1670 + 3729,
      cacheWriteTokens: 2452 + 446,
    });
    assert.equal(twice.session?.sessionId, sessionId);
    assert.equal(twice.receipt?.resumed, true);
    // Each fixture's result reports one turn.
    assert.equal(once.receipt?.turns, 1);
    assert.equal(twice.receipt?.turns, 2);
  });

  // The captured streams: resumed.jsonl's modelUsage is success.jsonl's plus the resumed run's own
  // usage, so the session's tokens are the resumed result's modelUsage.
  it("counts the session's tokens once when the resumed run's modelUsage covers the first run: regression test", async () => {
    const twice = await setup({ failing: () => true }).runner.start(attempt).ended;
    assert.deepEqual(twice.usage, {
      inputTokens: 4,
      outputTokens: 8,
      cacheReadTokens: 5399,
      cacheWriteTokens: 2898,
    });
  });

  describe("a subagent's tokens (#1946)", () => {
    /** The model entry of a result's modelUsage. */
    const spent = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: cacheWrite,
    });
    /** A captured stream with its result's modelUsage replaced: its usage stays the main session's. */
    const withModels = (
      lines: string[],
      modelUsage: Record<string, ReturnType<typeof spent>>,
    ): string[] =>
      lines.map((line) => {
        const event: { type?: string } = JSON.parse(line);
        return event.type === 'result' ? JSON.stringify({ ...event, modelUsage }) : line;
      });
    const tokens = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    });
    // The first run: the main model of success.jsonl and a subagent.
    const firstRun = withModels(plays[0] ?? [], {
      'claude-haiku-5-5': spent(2, 4, 1670, 2452),
      'claude-sonnet-5-5': spent(10, 20, 30, 40),
    });
    // The resumed run: its modelUsage holds the session so far, the first run's tokens and its own.
    const resumedRun = withModels(plays[1] ?? [], {
      'claude-haiku-5-5': spent(4, 8, 5399, 2898),
      'claude-sonnet-5-5': spent(15, 26, 37, 48),
    });

    it('records a run with the tokens of its subagent', async () => {
      const end = await setup({ first: firstRun }).runner.start(attempt).ended;
      assert.deepEqual(end.usage, tokens(12, 24, 1700, 2492));
    });

    it('counts the first run and the send-back once each, the earlier part of the session not again', async () => {
      const end = await setup({
        failing: () => true,
        first: firstRun,
        resumed: resumedRun,
      }).runner.start(attempt).ended;
      // The session at the end of the resumed run: 19 / 34 / 5436 / 2946.
      assert.deepEqual(end.usage, tokens(19, 34, 5436, 2946));
    });

    it('counts only what an attempt added to the session it resumes, the attempts before it left out', async () => {
      // An earlier attempt of this session recorded 12 / 24 / 1700 / 2492; this attempt's first run
      // ends the session at 19 / 34 / 5436 / 2946.
      const resuming = plan({
        call: { ...plan().call, session: { kind: 'resume', id: sessionId } },
        earlier: tokens(12, 24, 1700, 2492),
      });
      const end = await setup({ plan: resuming, first: resumedRun }).runner.start(attempt).ended;
      assert.deepEqual(end.usage, tokens(7, 10, 3736, 454));
    });

    it('takes the send-back of a resumed attempt from the session after its first run, not from the attempts before', async () => {
      const resuming = plan({
        call: { ...plan().call, session: { kind: 'resume', id: sessionId } },
        earlier: tokens(12, 24, 1700, 2492),
      });
      // The send-back's modelUsage: the session at its end, 26 / 42 / 9100 / 3620.
      const sentBack = withModels(plays[1] ?? [], {
        'claude-haiku-5-5': spent(6, 12, 9000, 3500),
        'claude-sonnet-5-5': spent(20, 30, 100, 120),
      });
      const end = await setup({
        plan: resuming,
        failing: () => true,
        first: resumedRun,
        resumed: sentBack,
      }).runner.start(attempt).ended;
      // What both runs added to the session of the attempts before: 26 / 42 / 9100 / 3620 less 12 / 24 / 1700 / 2492.
      assert.deepEqual(end.usage, tokens(14, 18, 7400, 1128));
    });
  });
  it('runs no checks for a plan without them, nor without a process runner for them', async () => {
    const { sendBack: _, ...withoutChecks } = plan();
    const without = setup({ plan: withoutChecks, failing: () => true });
    await without.runner.start(attempt).ended;
    assert.equal(without.starts.length, 1);
    assert.deepEqual(without.checked, []);
    const unwired = setup({ withChecks: false });
    assert.equal((await unwired.runner.start(attempt).ended).ending.kind, 'succeeded');
    assert.equal(unwired.starts.length, 1);
  });

  it('runs no checks when the session did not end done', async () => {
    const question = { q: 'Which flag?', options: ['a', 'b'], recommended: 'a', whyBlocking: 'x' };
    const asked = outDoc({ status: 'needs_input', summary: 'Which flag?', questions: [question] });
    const { starts, checked, runner } = setup({ failing: () => true, outDocs: [asked] });
    await runner.start(attempt).ended;
    assert.equal(starts.length, 1);
    assert.deepEqual(checked, []);
  });

  it('cancels an attempt stopped while its checks run, and starts claude no more', async () => {
    let stop = (): void => {};
    const { starts, runner } = setup({ failing: () => true, whileChecking: () => stop() });
    const running = runner.start(attempt);
    stop = running.stop;
    const end = await running.ended;
    assert.equal(end.ending.kind, 'cancelled');
    assert.equal(starts.length, 1);
  });

  it('keeps the first end when the session it sends back to does not resume', async () => {
    const { starts, runner } = setup({
      failing: () => true,
      resumed: fixture('resume-not-found.jsonl'),
    });
    const end = await runner.start(attempt).ended;
    assert.equal(starts.length, 2);
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Implemented', assumptions: [] },
    });
    assert.equal(end.receipt?.resumed, undefined);
  });

  it('runs lint whole when git could not list the changed files', async () => {
    const { checked, runner } = setup({ changed: { kind: 'unlisted', reason: 'git failed' } });
    await runner.start(attempt).ended;
    assert.deepEqual(
      checked.map(({ command }) => command),
      ['tsc', 'biome lint', 'node --test "test/a.test.ts"'],
    );
  });
  it('cancels an attempt stopped while its resumed session runs', async () => {
    let stop = (): void => {};
    const made = setup({
      failing: () => true,
      onStart: (count) => {
        if (count === 2) stop();
      },
    });
    const running = made.runner.start(attempt);
    stop = running.stop;
    const end = await running.ended;
    assert.equal(made.starts.length, 2);
    assert.equal(end.ending.kind, 'cancelled');
  });

  it('reports progress while its checks run, whatever the stream said last', async () => {
    const clock = { now: new Date('2026-10-16T12:00:00.000Z') };
    const seen: ReturnType<ReturnType<typeof setup>['runner']['progress']>[] = [];
    const made = setup({
      clock,
      whileChecking: () => {
        clock.now = new Date('2026-10-16T12:45:00.000Z');
        seen.push(made.runner.progress(attempt.ref));
      },
    });
    await made.runner.start(attempt).ended;
    assert.ok(seen.length > 0);
    for (const progress of seen) {
      assert.equal(progress?.lastProgressAt.getTime(), clock.now.getTime());
      assert.equal(progress?.turnsWithoutProgress, 0);
    }
  });

  it('runs no checks when the session made no commit, or the attempt has no start to count from', async () => {
    const none = setup({ failing: () => true, commits: { kind: 'counted', count: 0 } });
    await none.runner.start(attempt).ended;
    assert.deepEqual(none.checked, []);
    const { commitsSince: _, ...unstarted } = limits;
    const fresh = setup({ failing: () => true });
    await fresh.runner.start({ ...attempt, limits: unstarted }).ended;
    assert.deepEqual(fresh.checked, []);
    assert.equal(fresh.starts.length, 1);
  });

  it("resumes with the attempt's system prompt file too", async () => {
    const systemPrompt = { file: '/work/attempt/system.md', text: 'The rules.' };
    const { starts, runner } = setup({ plan: plan({ systemPrompt }), failing: () => true });
    await runner.start(attempt).ended;
    assert.deepEqual(
      starts[1]?.args,
      claudeArgs({
        ...plan().call,
        session: { kind: 'resume', id: sessionId },
        settingsFile: '/work/attempt/settings.json',
        appendSystemPromptFile: '/work/attempt/system.md',
      }),
    );
  });
  it('runs no checks for a plan that names no clone to count its commits in', async () => {
    const { commits: _, ...uncounted } = plan();
    const { checked, runner } = setup({ plan: uncounted, failing: () => true });
    await runner.start(attempt).ended;
    assert.deepEqual(checked, []);
  });

  it("keeps the first end when the send-back's settings cannot be written", async () => {
    const { starts, runner } = setup({ failing: () => true, resumeUnwritten: 'ENOSPC' });
    const end = await runner.start(attempt).ended;
    assert.equal(starts.length, 1);
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Implemented', assumptions: [] },
    });
  });

  it('keeps the first end when the resume cannot start', async () => {
    const { starts, runner } = setup({ failing: () => true, resumeThrows: 'spawn EAGAIN' });
    const end = await runner.start(attempt).ended;
    assert.equal(starts.length, 2);
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Implemented', assumptions: [] },
    });
    assert.equal(end.receipt?.resumed, undefined);
  });
});

// A Cellarman's round that commits nothing runs his quick checks on the tip of his branch, and a
// failure there is left to the batch's check step on that tree to judge; the limits are the real
// ones the plan gives a round of the default deep-brew recipe.
describe('brewerRunner: a Cellarman round that made no commit', () => {
  const BASE = 'a'.repeat(40);
  const TESTS = 'b'.repeat(40);
  const FIRST = 'c'.repeat(40);
  const head: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'deep-brew', reason: 'a shared path' }),
    scheduledAttempt('gauge', 1),
    startedAttempt('gauge', 1, BASE),
    succeededAttempt('gauge', 1, TESTS),
    scheduledAttempt('red', 1),
    startedAttempt('red', 1, TESTS),
    succeededAttempt('red', 1, undefined, true),
    scheduledAttempt('taste-tests', 1),
    startedAttempt('taste-tests', 1, TESTS),
    succeededAttempt('taste-tests', 1),
  ];
  const cellarmanLimits = stepLimits(
    [...head, scheduledAttempt('implement', 1), startedAttempt('implement', 1, TESTS)],
    'implement',
    1,
  );
  const cellarman: AttemptStart = {
    ref: { batchId: '21-1', stepId: 'implement', attempt: 1 },
    limits: cellarmanLimits,
  };
  const nothing: CommitsSeen = { kind: 'counted', count: 0 };
  const said = outDoc({ status: 'done', summary: 'Nothing to change' });

  it('runs the quick checks on his tip, and ends done when they pass', async () => {
    // Git lists no changed file for a round with no commit: lint and format have no file to read.
    const { starts, checked, runner } = setup({
      commits: nothing,
      changed: { kind: 'listed', paths: [] },
      outDocs: [said],
    });
    const end = await runner.start(cellarman).ended;
    assert.equal(starts.length, 1);
    assert.deepEqual(
      checked.map(({ command }) => command.split(' ')[0]),
      ['tsc', 'node'],
    );
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('a round that may commit nothing goes on to the check step when a check before its end fails', async () => {
    const { checked, runner } = setup({
      commits: nothing,
      changed: { kind: 'listed', paths: [] },
      outDocs: [said],
      failing: (command) => command.startsWith('node'),
    });
    const end = await runner.start(cellarman).ended;
    assert.deepEqual(
      checked.map(({ command }) => command.split(' ')[0]),
      ['tsc', 'node'],
    );
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { status: 'done', summary: 'Nothing to change', assumptions: [], beforeAfter: [] },
    });
  });

  it('hands the failed check on his tip to the end as its one reading, and sends him back no more', async () => {
    const { starts, runner } = setup({
      commits: nothing,
      changed: { kind: 'listed', paths: [] },
      outDocs: [said],
      failing: (command) => command.startsWith('node'),
    });
    const end = await runner.start(cellarman).ended;
    assert.equal(starts.length, 1);
    assert.equal(end.readings?.length, 1, JSON.stringify(end.readings));
    const [reading] = end.readings ?? [];
    assert.ok(reading?.result === 'exited', JSON.stringify(reading));
    assert.equal(reading.check, 'test');
    assert.equal(reading.exitCode, 1);
    assert.match(reading.command, /^node /);
    assert.match(reading.tail, /found a problem/);
  });

  it('runs no check after the first that fails on the tip of a round with no commit', async () => {
    const { checked, runner } = setup({
      commits: nothing,
      changed: { kind: 'listed', paths: [] },
      outDocs: [said],
      failing: (command) => command === 'tsc',
    });
    await runner.start(cellarman).ended;
    assert.deepEqual(
      checked.map(({ command }) => command),
      ['tsc'],
    );
  });

  it('regression test: sends him back once on a failing check when he made a commit', async () => {
    const { starts, runner } = setup({
      failing: (command) => command.startsWith('biome lint'),
      outDocs: [said, outDoc({ status: 'done', summary: 'Fixed the lint' })],
    });
    const end = await runner.start(cellarman).ended;
    assert.equal(starts.length, 2);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });

  it('regression test: runs no checks for a Finer that says nothing is to simplify and made no commit', async () => {
    const fining = stepLimits(
      [
        ...head,
        scheduledAttempt('implement', 1),
        startedAttempt('implement', 1, TESTS),
        succeededAttempt('implement', 1, FIRST),
        scheduledAttempt('fine', 1),
        startedAttempt('fine', 1, FIRST),
      ],
      'fine',
      1,
    );
    const unchanged = outDoc({
      status: 'done',
      summary: 'Fined',
      unchanged: 'The change is already as small as it does',
    });
    const { checked, runner } = setup({
      commits: nothing,
      outDocs: [unchanged],
      failing: () => true,
    });
    const end = await runner.start({
      ref: { batchId: '21-1', stepId: 'fine', attempt: 1 },
      limits: fining,
    }).ended;
    assert.deepEqual(checked, []);
    assert.equal(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });
});
