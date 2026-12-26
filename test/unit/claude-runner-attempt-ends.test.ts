// How an attempt of the real brewer runner ends at a stall and at a deadline, what its stall clock
// reads around the checks and the lockfile refresh, and the order of a send-back and a refresh. The
// stream process, the process runners and the scratch tree are fakes; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AttemptPlan } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { assembleBrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, type RunnerDeps } from '../../src/brewers/runner.ts';
import type { AttemptLimits, AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { AttemptProgress } from '../../src/engine/supervisor.ts';
import type { ExecResult, StreamResult } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';

const fixture = (file: string): string[] =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'claude-stream', file), 'utf8')
    .split('\n')
    .filter((line) => line !== '');
const success = fixture('success.jsonl');
const resumed = fixture('resumed.jsonl');

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');

const limits: AttemptLimits = {
  outDoc: { file: 'brew.md', schema: OutDocFrontmatter },
  maxTurns: 3,
  commitsSince: 'c'.repeat(40),
};
const attempt: AttemptStart = { ref: { batchId: '21-1', stepId: 'implement', attempt: 1 }, limits };
const deadlineAt = '2026-10-16T13:00:00.000Z';

const plan = (more: Partial<AttemptPlan> = {}): AttemptPlan => ({
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt: assembled.prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    maxTurns: 3,
    tools: ['Read'],
    // The fixtures' session id.
    session: { kind: 'new', id: '00000000-0000-4000-8000-000000000001' },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: '/work/attempt/settings.json',
  commits: { clone: '/work/clone.git', branch: 'foedrum/21-1/implement/1', baseMerges: [] },
  ...more,
});

const sendBack = {
  checks: [{ check: 'typecheck' as const, command: 'tsc', files: false }],
  redTests: [],
  deadlineAt,
  env: {},
  unsandboxed: false,
};
const refresh = {
  own: { url: 'https://github.com/acme/web.git', root: '/work/git-dirs' },
  deadlineAt,
  env: {},
  unsandboxed: false,
};

const exec = (exitCode: number | null, more: Partial<ExecResult> = {}): ExecResult => ({
  exitCode,
  stdout: '',
  stderr: '',
  output: '',
  ...more,
});

interface Fakes {
  plan?: AttemptPlan;
  /** claude's first start writes two lines and runs until it is stopped. */
  hang?: boolean;
  /** Whether the first check before the end fails. */
  failingCheck?: boolean;
  setup?: ExecResult;
  /** Runs while a check runs, while git commits a refresh, and as claude starts. */
  whileChecking?: () => void;
  whileRefreshing?: () => void;
  onStart?: (start: number) => void;
  whileWritingSettings?: () => void;
  /** Runs while git lists the changed paths. */
  whileListing?: () => void;
  /** A runner with no read of the changed paths. */
  noChanged?: boolean;
}

const runnerWith = (fakes: Fakes = {}) => {
  const order: string[] = [];
  const clock = { now: new Date('2026-10-16T12:00:00.000Z') };
  let starts = 0;
  let checks = 0;
  const deps: RunnerDeps = {
    agent: claudeAgent,
    program: '/opt/claude/bin/claude',
    plan: async () => fakes.plan ?? plan(),
    stream: async (_file, _args, options): Promise<StreamResult> => {
      starts += 1;
      order.push('claude');
      fakes.onStart?.(starts);
      const lines = starts === 1 ? success : resumed;
      for (const line of fakes.hang ? lines.slice(0, 2) : lines) options.onLine(line);
      if (!fakes.hang) return { exitCode: 0, stderr: '' };
      return new Promise((done) =>
        options.signal?.addEventListener('abort', () =>
          done({ exitCode: null, stderr: '', killed: 'stopped' }),
        ),
      );
    },
    setup: async () => {
      order.push('setup');
      return fakes.setup ?? exec(0);
    },
    checks: async () => {
      order.push('check');
      fakes.whileChecking?.();
      checks += 1;
      return exec(fakes.failingCheck === true && checks === 1 ? 1 : 0);
    },
    ...(fakes.noChanged === true
      ? {}
      : {
          changed: async () => {
            fakes.whileListing?.();
            return { kind: 'listed' as const, paths: ['web/package.json'] };
          },
        }),
    branchCommit: () => async () => {
      order.push('refresh');
      fakes.whileRefreshing?.();
      return { value: { readings: [], files: [] } } as never;
    },
    files: {
      writeSettings: () => fakes.whileWritingSettings?.(),
      writeSystemPrompt: () => {},
      readOutDoc: () => ({ kind: 'text', text: outDoc({ status: 'done', summary: 'Done' }) }),
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
      copyOutDoc: () => {
        order.push('copy');
      },
    },
    now: () => clock.now,
    wait: async () => {},
    commits: async () => ({ kind: 'counted', count: 1 }),
    scan: async () => ({ kind: 'scanned', findings: [] }),
    touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
  };
  return { order, clock, runner: brewerRunnerWith(deps) };
};

const later = new Date('2026-10-16T12:45:00.000Z');

describe('claudeBrewerRunner: how an attempt ends at a stall and at a deadline', () => {
  it('a silent claude ages on the stall clock, and the stop that follows cancels the attempt (regression test)', async () => {
    const { order, clock, runner } = runnerWith({ hang: true });
    const running = runner.start(attempt);
    await new Promise((settled) => setImmediate(settled));
    const spoke = clock.now;
    clock.now = later;
    assert.deepEqual(runner.progress(attempt.ref)?.lastProgressAt, spoke);
    running.stop();
    const end = await running.ended;
    assert.deepEqual(end.ending, { kind: 'cancelled' });
    assert.equal(end.receipt?.complete, false);
    assert.deepEqual(order, ['claude', 'copy']);
  });

  it("a setup killed at the step's deadline ends the attempt, and claude never starts (regression test)", async () => {
    const run = { command: 'npm ci', timeoutMs: 600_000, unsandboxed: false };
    const { order, runner } = runnerWith({
      plan: plan({ setup: { run, deadlineAt, env: {} } }),
      setup: exec(null, { killed: 'timed-out' }),
    });
    const end = await runner.start(attempt).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the setup "npm ci" did not finish within its timeout or the step's deadline`,
    });
    assert.deepEqual(order, ['setup']);
  });
});

describe('claudeBrewerRunner: a stop between its steps, and a run that lacks a part', () => {
  it('starts no claude when stopped while its settings are written (regression test)', async () => {
    let stop = () => {};
    const { order, runner } = runnerWith({ whileWritingSettings: () => stop() });
    const running = runner.start(attempt);
    stop = running.stop;
    assert.deepEqual((await running.ended).ending, { kind: 'cancelled' });
    assert.deepEqual(order, []);
  });

  it('cancels when stopped while git lists the paths for checks it then has none of (regression test)', async () => {
    let stop = () => {};
    const { order, runner } = runnerWith({
      plan: plan({ sendBack: { ...sendBack, checks: [] } }),
      whileListing: () => stop(),
    });
    const running = runner.start(attempt);
    stop = running.stop;
    assert.deepEqual((await running.ended).ending, { kind: 'cancelled' });
    assert.deepEqual(order, ['claude']);
  });

  it('cancels when stopped while a resume that sets up no session runs (regression test)', async () => {
    let stop = () => {};
    const { order, runner } = runnerWith({
      plan: plan({ sendBack }),
      failingCheck: true,
      onStart: (start) => {
        if (start !== 2) return;
        stop();
        throw new Error('spawn EAGAIN');
      },
    });
    const running = runner.start(attempt);
    stop = running.stop;
    assert.deepEqual((await running.ended).ending, { kind: 'cancelled' });
    assert.deepEqual(order, ['claude', 'check', 'claude']);
  });

  it('refreshes nothing when it cannot read the changed paths at all (regression test)', async () => {
    const { order, runner } = runnerWith({ plan: plan({ refresh }), noChanged: true });
    assert.equal((await runner.start(attempt).ended).ending.kind, 'succeeded');
    assert.deepEqual(order, ['claude']);
  });
});

describe('claudeBrewerRunner: around the checks and the lockfile refresh', () => {
  it('reports progress while git commits a refreshed lockfile (regression test)', async () => {
    let seen: AttemptProgress | undefined;
    const made = runnerWith({
      plan: plan({ refresh }),
      whileRefreshing: () => {
        made.clock.now = later;
        seen = made.runner.progress(attempt.ref);
      },
    });
    await made.runner.start(attempt).ended;
    assert.deepEqual(seen, { lastProgressAt: later, turnsWithoutProgress: 0 });
  });

  it("goes back to the resumed claude's own stall clock once the checks ended (regression test)", async () => {
    let seen: AttemptProgress | undefined;
    const made = runnerWith({
      plan: plan({ sendBack }),
      failingCheck: true,
      onStart: (start) => {
        if (start !== 2) return;
        const resumedAt = made.clock.now;
        made.clock.now = later;
        seen = made.runner.progress(attempt.ref);
        made.clock.now = resumedAt;
      },
    });
    const resumedAt = made.clock.now;
    await made.runner.start(attempt).ended;
    assert.deepEqual(seen?.lastProgressAt, resumedAt);
  });

  it('refreshes the lockfiles once, after the session it sent back ended (regression test)', async () => {
    const { order, runner } = runnerWith({ plan: plan({ sendBack, refresh }), failingCheck: true });
    const end = await runner.start(attempt).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(order, ['claude', 'check', 'claude', 'refresh']);
  });
});
