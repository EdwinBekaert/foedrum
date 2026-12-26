// An agent program as the headless runner drives it: the object each kind of agent has. It builds
// what a run is started with and reads what the program writes; the runner does the rest. The rules
// are docs/design/recipes/how-a-brewer-runs.md's.

import type { ClaudeAttemptPlan } from './claude-runner.ts';
import type { StreamAsk, StreamReader } from './claude-stream.ts';
import type { BrewerPrompt } from './prompt.ts';

/** Everything one attempt needs, prepared by the engine (its worktree, prompt and session). */
export type AttemptPlan = ClaudeAttemptPlan;

/** What the runner asks of one run's output, and when its reader stops the run. */
export type OutputAsk = StreamAsk;

/** Reads one run's output into Foedrum's facts, receipt and progress. */
export type OutputReader = StreamReader;

/** What one run of the program is started with, and the files written for it first. */
export interface AgentRun {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  stdin: BrewerPrompt;
  /** The run's settings, in the program's own shape. */
  settings: { file: string; content: object };
  systemPrompt?: { file: string; text: string } | undefined;
}

export interface AgentProgram {
  /** The program's name, as a refusal to start names it. */
  readonly name: string;
  /** The variables the program's login needs: by name, and by the start of a name. */
  readonly login: { names: readonly string[]; prefixes: readonly string[] };
  /** Whether what the program said on stderr is a refusal its next start would meet again. */
  lastingRefusal(stderr: string): boolean;
  /** A run that starts the plan's session. */
  runTask(plan: AttemptPlan): AgentRun;
  /** A run that resumes the plan's session with `message`. */
  continueTask(plan: AttemptPlan, message: BrewerPrompt): AgentRun;
  /** A reader of one run's output, which started at `startedAt`. */
  read(asked: OutputAsk, startedAt: Date): OutputReader;
}
