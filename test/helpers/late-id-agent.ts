// An agent that picks its own session ids, unlike claude: a headless run says its id in its output,
// and a session opened with the engineer is found by the object's sessionId in the records the agent
// keeps. No process starts.

import type { AgentProgram, AttemptPlan, SessionOpening } from '../../src/brewers/agent.ts';
import { claudeAgent } from '../../src/brewers/claude/agent.ts';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

/** A session id the agent takes, which claude, whose ids are UUIDs, does not. */
export const LATE_ID = 'other-7';
export const SECOND_ID = 'other-8';
/** An id the agent does not take but the event log would, so only the agent's own check stops it. */
export const REFUSED_ID = 'wrong-7';

/** The session on the start of an attempt whose agent picks its own id: it has none yet. */
export const lateSession = (worktree: string): { id: string; agent: string; worktree: string } =>
  ({ agent: 'other_sub', worktree }) as { id: string; agent: string; worktree: string };

/**
 * Whether the log takes such a start: the harnesses that make some start as before until it does,
 * and a test of theirs requires that an id is recorded for one.
 */
export const takesLateStart = (): boolean =>
  Event.safeParse(eventBuilders['step.started']({ session: lateSession('work') })).success;

/** The line of a headless run's output that gives its session's id. */
export const sessionLine = (id: string): string => `session ${id}`;
/** The line of a headless run's output that says it ran out of turns. */
export const OUT_OF_TURNS_LINE = 'out-of-turns';

/** A session as the agent's own records keep it. */
export interface KeptSession {
  id: string;
  cwd: string;
  startedAt: Date;
}

/** What sessionId is asked about: the folder a session was opened in, and when. */
export interface OpenedSession {
  cwd: string;
  startedAt: Date;
}

export type LateIdAgent = AgentProgram & {
  sessionId: (opened: OpenedSession) => string | undefined;
};

/** One headless run the agent was asked to build: a new session, or one that goes on. */
export interface BuiltRun {
  kind: 'run' | 'continue';
  id: string | undefined;
}

export const lateIdAgent = () => {
  /** The sessions it keeps, which a test adds as the agent would write them. */
  const records: KeptSession[] = [];
  /** What sessionId was asked, in order. */
  const asked: OpenedSession[] = [];
  /** What it was asked to open, in order. */
  const opened: SessionOpening[] = [];
  const runs: BuiltRun[] = [];
  /** The session ids it was asked whether it keeps. */
  const looked: string[] = [];

  const runOf = (plan: AttemptPlan, run: BuiltRun) => {
    runs.push(run);
    return {
      args: [run.kind, ...(run.id === undefined ? [] : [run.id])],
      env: plan.env,
      stdin: plan.prompt,
      settings: { file: `${plan.settingsFile}.other`, content: {} },
    };
  };

  const agent: LateIdAgent = {
    name: 'other',
    permissions: ({ allow, deny }) => ({ allow, deny, tools: ['other-shell'] }),
    login: { names: ['OTHER_HOME'], prefixes: ['OTHER_KEY_'] },
    lastingRefusal: () => false,
    runTask: (plan) => runOf(plan, { kind: 'run', id: undefined }),
    continueTask: (plan) => runOf(plan, { kind: 'continue', id: plan.call.session.id }),
    // Reports the last id its output said, so keeping the first one is the engine's to do.
    read: (ask, startedAt) => {
      const none = claudeAgent.read(ask, startedAt);
      let id: string | undefined;
      let lines = 0;
      let outOfTurns = false;
      return {
        read: (line) => {
          lines += 1;
          const [word, value] = line.split(' ');
          if (word === 'session') id = value;
          if (word === OUT_OF_TURNS_LINE) outOfTurns = true;
          return 'go';
        },
        facts: () => ({
          ...none.facts(),
          lines,
          ...(id === undefined
            ? {}
            : { session: { sessionId: id, model: ask.model ?? '', claudeVersion: '1.0.0' } }),
          ...(outOfTurns ? { outOfTurns: true as const, streamError: 'out of turns' } : {}),
        }),
        receipt: () => none.receipt(),
        progress: () => none.progress(),
      };
    },
    openSession: (opening) => {
      opened.push(opening);
      const { session, firstMessage, settingsFile, env } = opening;
      return {
        args: [
          'talk',
          session.kind,
          ...(session.kind === 'resume' ? [session.id] : []),
          ...(firstMessage === undefined ? [] : [firstMessage]),
        ],
        env,
        settings: { file: `${settingsFile}.other`, content: {} },
      };
    },
    takesSessionId: (id) => /^other-[0-9]+$/.test(id),
    hasSession: (id) => {
      looked.push(id);
      return records.some((each) => each.id === id);
    },
    insideSession: () => ({ keepsTerminal: false }),
    sessionVariables: [],
    canServe: () => ({ serves: true }),
    cannot: () => [],
    // The newest session it keeps in that folder that started no earlier.
    sessionId: ({ cwd, startedAt }) => {
      asked.push({ cwd, startedAt });
      return records
        .filter((each) => each.cwd === cwd && each.startedAt >= startedAt)
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]?.id;
    },
  };
  return { agent, records, asked, opened, runs, looked };
};
