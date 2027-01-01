// The real brewer runner over fakes, for any agent: each start of the program plays the next of the
// lines and results a test gives it. No process starts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentProgram, AttemptPlan } from '../../src/brewers/agent.ts';
import { assembleBrewerPrompt, type BrewerPrompt } from '../../src/brewers/prompt.ts';
import { brewerRunnerWith, type RunnerDeps } from '../../src/brewers/runner.ts';
import type { SendBackPlan } from '../../src/brewers/send-back.ts';
import type { AttemptLimits, AttemptStart } from '../../src/engine/brewer-runner.ts';
import type { StreamOptions, StreamResult } from '../../src/platform/processes.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import { outDoc } from './fake-brewer-runner.ts';

/**
 * What a runner or a shell finds a kind's program with: the file of the program `name`, an agent
 * object's, or undefined where it is not installed. A plan of another object than the one in use
 * starts it.
 */
export interface ProgramPaths {
  programPath?: (name: string) => string | undefined;
}

export const SESSION = '00000000-0000-4000-8000-000000000001';
export const SETTINGS = '/work/attempt/settings.json';
const START = 'c'.repeat(40);

const assembled = assembleBrewerPrompt('Make the tests pass.', []);
if (assembled.kind !== 'assembled') throw new Error('the test prompt was refused');
export const prompt: BrewerPrompt = assembled.prompt;

export const limits: AttemptLimits = {
  outDoc: { file: 'brew.md', schema: OutDocFrontmatter },
  maxTurns: 3,
  commitsSince: START,
};
export const attempt: AttemptStart = {
  ref: { batchId: '21-1', stepId: 'implement', attempt: 1 },
  limits,
};

export const plan = (more: Partial<AttemptPlan> = {}): AttemptPlan => ({
  cwd: '/work/tree',
  env: { PATH: '/usr/bin' },
  prompt,
  call: {
    model: 'claude-haiku-5-5',
    effort: 'low',
    maxTurns: 3,
    tools: ['Read'],
    session: { kind: 'new', id: SESSION },
  },
  permissions: { allow: ['Read'], deny: [], sandbox: false },
  settingsFile: SETTINGS,
  commits: { clone: '/work/clone.git', branch: 'foedrum/21-1/implement/1', baseMerges: [] },
  ...more,
});

export const sendBack = (command: string, check: 'typecheck' | 'lint'): SendBackPlan => ({
  checks: [{ check, command, files: false }],
  redTests: [],
  deadlineAt: '2026-10-16T13:00:00.000Z',
  env: { PATH: '/usr/bin' },
  unsandboxed: false,
});

export const report = outDoc({ status: 'done', summary: 'Implemented' });

export interface Play {
  lines: string[];
  result: StreamResult;
}
export const clean: StreamResult = { exitCode: 0, stderr: '' };

/** A captured stream of claude's, with a clean exit. */
export const fixture = (file: string): Play => ({
  lines: readFileSync(join(import.meta.dirname, '..', 'fixtures', 'claude-stream', file), 'utf8')
    .split('\n')
    .filter((line) => line !== ''),
  result: clean,
});

/** A runner for `agent` over fakes: each start plays the next of `plays`, the last one again. */
export const runnerOf = (
  agent: AgentProgram,
  planned: AttemptPlan,
  plays: readonly Play[],
  options: {
    failingCheck?: boolean;
    programOf?: RunnerDeps['programOf'];
    programPath?: ProgramPaths['programPath'];
  } = {},
) => {
  const log: string[] = [];
  const starts: { file: string; args: readonly string[]; options: StreamOptions }[] = [];
  const written: { file: string; settings: object; starts: number }[] = [];
  const prompted: { file: string; text: string; starts: number }[] = [];
  const waits: number[] = [];
  /** The lines handed to each start's reader before the runner stopped the process. */
  const delivered: number[] = [];
  const answer = (failed: boolean) => ({
    exitCode: failed ? 1 : 0,
    stdout: '',
    stderr: '',
    output: failed ? 'src/a.ts:3 a problem\n' : '',
  });
  const deps: RunnerDeps & ProgramPaths = {
    agent,
    programOf: options.programOf,
    ...(options.programPath === undefined ? {} : { programPath: options.programPath }),
    program: '/opt/agent/bin/agent',
    plan: async () => planned,
    stream: async (file, args, streamOptions) => {
      starts.push({ file, args, options: streamOptions });
      log.push(`start ${args.join(' ').includes('resume') ? 'resumed' : 'new'}`);
      const play = plays[Math.min(starts.length, plays.length) - 1];
      let lines = 0;
      // As the real stream process: nothing more is read once it was stopped.
      for (const line of play?.lines ?? []) {
        if (streamOptions.signal?.aborted) break;
        lines += 1;
        streamOptions.onLine(line);
      }
      delivered.push(lines);
      if (streamOptions.signal?.aborted) return { exitCode: null, stderr: '', killed: 'stopped' };
      return play?.result ?? clean;
    },
    setup: async (command) => {
      log.push(`setup ${command}`);
      return answer(false);
    },
    checks: async (command) => {
      log.push(`check ${command}`);
      return answer(options.failingCheck === true);
    },
    changed: async () => ({ kind: 'listed', paths: ['src/a.ts'] }),
    files: {
      writeSettings: (file, settings) => {
        written.push({ file, settings, starts: starts.length });
      },
      writeSystemPrompt: (file, text) => {
        prompted.push({ file, text, starts: starts.length });
      },
      readOutDoc: () => ({ kind: 'text', text: report }),
      clearOutDoc: () => {},
      restoreOutDoc: () => {},
      copyOutDoc: () => {},
    },
    now: () => new Date('2026-10-16T12:00:00.000Z'),
    wait: async (ms) => {
      waits.push(ms);
    },
    commits: async () => {
      log.push('count');
      return { kind: 'counted', count: 1 };
    },
    scan: async () => {
      log.push('scan');
      return { kind: 'scanned', findings: [] };
    },
    touches: async (_clone, _commit, paths) => ({ kind: 'read', present: new Set(paths) }),
  };
  return { log, starts, written, prompted, waits, delivered, runner: brewerRunnerWith(deps) };
};
