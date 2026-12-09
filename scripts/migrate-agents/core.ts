// Decides what the one-off migration migrate-agents rewrites in the state branch's event logs: each
// brewer step.started session gets its agent, from a named fact, and each claude report loses its
// apiKeySource. It works on the logs' raw JSON, never on the event schema, whose sessions have no
// agent yet. No I/O: scripts/migrate-agents.ts gathers the logs and the settings facts and acts.

import { isObject } from '../../src/checks/citations.ts';
import { type AttemptRef, attemptFolder } from '../../src/workspace/attempt-worktrees.ts';

export type { AttemptRef };

/** The command line of the script: dry run unless `--write`, or the refusal that stops it. */
export type MigrateCommand = { ok: true; write: boolean } | { ok: false; message: string };

export const readCommand = (argv: string[]): MigrateCommand => {
  for (const arg of argv) {
    if (arg === '--write') continue;
    const what = arg.startsWith('-') ? 'option' : 'argument';
    return { ok: false, message: `unknown ${what} ${JSON.stringify(arg)}` };
  }
  return { ok: true, write: argv.length > 0 };
};

/** What is known of one brewer attempt when its agent is decided. */
export interface AttemptFacts {
  /** The `apiKeySource` of the attempt's claude report; none when it has no report or no login. */
  apiKeySource?: string | undefined;
  /** Whether the attempt's settings file sets `apiKeyHelper`; none when the file is gone. */
  apiKeyHelperSet?: boolean | undefined;
  /** The `at` of the attempt's step.started. */
  startedAt: string;
}

/** The agent an attempt ran on and the fact that says so, as the output names it. */
export interface AgentDecision {
  agent: string;
  fact: string;
}

// The Brewery's brewers all ran on claude_sub before agents were named, up to this time.
const CUT_OFF = '2026-12-07T00:00Z';

/** The agent the first fact that names one gives, in the order login, settings file, start time. */
export const agentOfFacts = (facts: AttemptFacts): AgentDecision | undefined => {
  if (facts.apiKeySource === 'apiKeyHelper') {
    return { agent: 'claude_api', fact: 'apiKeySource apiKeyHelper' };
  }
  if (facts.apiKeySource === 'none') return { agent: 'claude_sub', fact: 'apiKeySource none' };
  if (facts.apiKeyHelperSet !== undefined) {
    return facts.apiKeyHelperSet
      ? { agent: 'claude_api', fact: 'settings apiKeyHelper set' }
      : { agent: 'claude_sub', fact: 'settings apiKeyHelper not set' };
  }
  if (Date.parse(facts.startedAt) < Date.parse(CUT_OFF)) {
    return { agent: 'claude_sub', fact: `step.started before ${CUT_OFF}` };
  }
  return undefined;
};

/** A log file of the state branch, by its path below the state worktree, and its text. */
export interface LogFile {
  path: string;
  text: string;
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

type Json = Record<string, unknown>;

type LogRecord = Json & { id: number; event: Json };

/** A log's lines, which a rewrite replaces one by one. */
interface Log {
  path: string;
  lines: string[];
}

interface Entry {
  log: Log;
  line: number;
  record: LogRecord;
}

const parseRecord = (text: string): LogRecord | undefined => {
  try {
    const record: unknown = JSON.parse(text);
    return isObject(record) && typeof record.id === 'number' && isObject(record.event)
      ? (record as LogRecord)
      : undefined;
  } catch {
    return undefined;
  }
};

const attemptKey = (event: Json): string =>
  JSON.stringify([event.batchId, event.stepId, event.attempt]);

/**
 * Gives each brewer `step.started` session without an agent the one its attempt's facts name, and
 * drops `apiKeySource` from each claude report. Ids that would build a settings path are checked
 * before any settings fact is asked for; the first attempt no fact covers refuses the whole run.
 */
export const planMigration = (input: MigrationInput): MigrationPlan => {
  const logs: Log[] = input.files.map(({ path, text }) => ({ path, lines: text.split('\n') }));
  const entries: Entry[] = [];
  for (const log of logs) {
    for (const [line, text] of log.lines.entries()) {
      if (text === '') continue;
      const record = parseRecord(text);
      if (record === undefined) {
        const reason = `${log.path} line ${line + 1} is not a JSON record with id and event`;
        return { ok: false, reason };
      }
      entries.push({ log, line, record });
    }
  }
  entries.sort((a, b) => a.record.id - b.record.id);

  const logins = new Map<string, string>();
  for (const { record } of entries) {
    const { event } = record;
    if (
      event.type === 'step.finished' &&
      isObject(event.claude) &&
      typeof event.claude.apiKeySource === 'string'
    ) {
      logins.set(attemptKey(event), event.claude.apiKeySource);
    }
  }

  const changed = new Set<Log>();
  const decided: { id: number; decision: AgentDecision }[] = [];
  for (const { log, line, record } of entries) {
    const { id, event } = record;
    if (
      event.type === 'step.started' &&
      isObject(event.session) &&
      event.session.agent === undefined
    ) {
      const ref = {
        batchId: event.batchId as string,
        stepId: event.stepId as string,
        attempt: event.attempt as number,
      };
      try {
        attemptFolder(ref);
      } catch {
        return { ok: false, reason: `id ${id}: its batch, step or attempt is no path segment` };
      }
      const apiKeySource = logins.get(attemptKey(event));
      const startedAt = String(event.at);
      // The settings file is read only when the login names no agent: it may be broken or hold a key.
      // A start time at the cut-off is no fact, so the first call decides by the login alone.
      const decision =
        agentOfFacts({ apiKeySource, startedAt: CUT_OFF }) ??
        agentOfFacts({ apiKeySource, apiKeyHelperSet: input.apiKeyHelperSet(ref), startedAt });
      if (decision === undefined) {
        return { ok: false, reason: `id ${id}: no fact gives the agent of its attempt` };
      }
      event.session = { ...event.session, agent: decision.agent };
      decided.push({ id, decision });
      changed.add(log);
      log.lines[line] = JSON.stringify(record);
    }
    if (
      event.type === 'step.finished' &&
      isObject(event.claude) &&
      'apiKeySource' in event.claude
    ) {
      event.claude = Object.fromEntries(
        Object.entries(event.claude).filter(([key]) => key !== 'apiKeySource'),
      );
      changed.add(log);
      log.lines[line] = JSON.stringify(record);
    }
  }

  const lines: string[] = [];
  let run: { first: number; last: number; decision: AgentDecision } | undefined;
  const flush = (): void => {
    if (run === undefined) return;
    const ids = run.first === run.last ? `id ${run.first}` : `ids ${run.first}-${run.last}`;
    lines.push(`${ids}: ${run.decision.agent} (${run.decision.fact})`);
  };
  for (const { id, decision } of decided) {
    if (run?.decision.agent === decision.agent && run.decision.fact === decision.fact) {
      run.last = id;
    } else {
      flush();
      run = { first: id, last: id, decision };
    }
  }
  flush();

  const files = logs
    .filter((log) => changed.has(log))
    .map((log) => ({ path: log.path, text: log.lines.join('\n') }));
  return { ok: true, files, lines };
};
