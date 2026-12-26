// The real brewer runner for any agent: runs an attempt as the processes its agent object builds,
// and settles what that object read. The rules are docs/design/recipes/how-a-brewer-runs.md's.

import type { BrewerRunner } from '../engine/brewer-runner.ts';
import type { BoundedRead } from '../platform/bounded-read.ts';
import type { Timers } from '../platform/processes.ts';
import type { ReplaceFileSyncOptions } from '../platform/replace-file.ts';
import type { Git } from '../workspace/git.ts';
import type { AgentProgram } from './agent.ts';
import type { ClaudeRunnerDeps } from './claude-runner.ts';

/** An out doc as the runner found it. */
export type OutDocRead = BoundedRead;

export interface RunnerDeps extends Omit<ClaudeRunnerDeps, 'claude' | 'files'> {
  /** The object of the agent whose program the runner starts. */
  agent: AgentProgram;
  /** The program to start. */
  program: string;
  files: Omit<ClaudeRunnerDeps['files'], 'writeSettings'> & {
    /** Writes a run's settings, in the shape its agent built them. */
    writeSettings: (file: string, settings: object) => void;
  };
}

export function writeSystemPromptFile(_file: string, _text: string): void {
  throw new Error('not implemented');
}

export function clearOutDocFile(_file: string, _root: string): void {
  throw new Error('not implemented');
}

export function setAsideOutDocFile(
  _file: string,
  _root: string,
  _attempt: number,
  _options?: ReplaceFileSyncOptions,
): string {
  throw new Error('not implemented');
}

export function restoreOutDocFile(_file: string, _root: string, _copy: string): void {
  throw new Error('not implemented');
}

export function waitFor(_ms: number, _signal: AbortSignal, _timers?: Timers): Promise<void> {
  throw new Error('not implemented');
}

export function brewerRunnerWith(_deps: RunnerDeps): BrewerRunner {
  throw new Error('not implemented');
}

export function realRunnerDeps(
  _options: Pick<RunnerDeps, 'agent' | 'program' | 'plan' | 'setup' | 'checks'>,
  _git?: Git,
): RunnerDeps {
  throw new Error('not implemented');
}
