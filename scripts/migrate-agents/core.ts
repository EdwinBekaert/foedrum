// Decides what the one-off migration migrate-agents rewrites in the state branch's event logs: each
// brewer step.started session gets its agent, from a named fact, and each claude report loses its
// apiKeySource. It works on the logs' raw JSON, never on the event schema, whose sessions have no
// agent yet. No I/O: scripts/migrate-agents.ts gathers the logs and the settings facts and acts.

/** The command line of the script: dry run unless `--write`, or the refusal that stops it. */
export type MigrateCommand = { ok: true; write: boolean } | { ok: false; message: string };

export const readCommand = (_argv: string[]): MigrateCommand => {
  throw new Error('not implemented');
};

/** What is known of one brewer attempt when its agent is decided. */
export interface AttemptFacts {
  /** The `apiKeySource` of the attempt's claude report; none when it has no report or no login. */
  apiKeySource?: string;
  /** Whether the attempt's settings file sets `apiKeyHelper`; none when the file is gone. */
  apiKeyHelperSet?: boolean;
  /** The `at` of the attempt's step.started. */
  startedAt: string;
}

/** The agent an attempt ran on and the fact that says so, as the output names it. */
export interface AgentDecision {
  agent: string;
  fact: string;
}

export const agentOfFacts = (_facts: AttemptFacts): AgentDecision | undefined => {
  throw new Error('not implemented');
};

/** A log file of the state branch, by its path below the state worktree, and its text. */
export interface LogFile {
  path: string;
  text: string;
}

/** The attempt a settings fact is asked for. */
export interface AttemptRef {
  batchId: string;
  stepId: string;
  attempt: number;
}

export interface MigrationInput {
  files: LogFile[];
  /** Whether the settings file of `attempt` sets `apiKeyHelper`; undefined when it has none. */
  apiKeyHelperSet: (attempt: AttemptRef) => boolean | undefined;
}

/** `files`: only the logs that change, whole; `lines`: what the run prints, in order of event id. */
export type MigrationPlan =
  | { ok: true; files: LogFile[]; lines: string[] }
  | { ok: false; reason: string };

export const planMigration = (_input: MigrationInput): MigrationPlan => {
  throw new Error('not implemented');
};
