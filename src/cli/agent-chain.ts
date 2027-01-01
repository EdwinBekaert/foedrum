// Which agent of a backup chain an attempt starts on: the first that can serve, asked before each
// start by its version, its login and what the event log still holds against it. The rules are
// docs/design/engine/usage-window.md's.

import type { AgentProgram, Remembered, ServeFacts } from '../brewers/agent.ts';
import { type ProgramFiles, programFor, programOf, tooOld } from '../brewers/agents.ts';
import { claudeAgent } from '../brewers/claude/agent.ts';
import { hasOwnLogin } from '../brewers/claude/kind.ts';
import { createChainMemory, heldUntil, RETRY_MS } from '../engine/agent-memory.ts';
import type { AttemptRef } from '../engine/attempt-key.ts';
import { buildBrewerEnv } from '../engine/brewer-env.ts';
import type { Backups } from '../engine/driver.ts';
import type { Step } from '../engine/fold.ts';
import { agentsJustMet } from '../engine/session-resume.ts';
import { utcMinute } from '../engine/wall-clock.ts';
import { resolveExecutable } from '../platform/executables.ts';
import type { ExecProcess, ExecResult } from '../platform/processes.ts';
import { printedVersion } from '../platform/tool-versions.ts';
import type { Event } from '../schemas/events.ts';
import { type Agent, type Agents, agentOf, chainOf, type ModelLevel } from '../schemas/models.ts';
import type { ServeSetup } from './serve-config.ts';

/** How long what the program answered about its version and its login is kept. */
export const ASK_KEPT_MS = 60_000;

const ASK_TIMEOUT_MS = 10_000;

/** A version answer that says nothing of the agent, for when the real one is not what is asked. */
const ANY_VERSION = { exitCode: 0, output: '0.0' };

/** An agent of a chain that an attempt does not start on, why, and when it is tried again. */
interface Passed {
  name: string;
  why: string;
  until?: number;
}

/** The agent to start on, none when no agent of the chain can serve, and those passed over. */
interface Choice {
  agent: string | undefined;
  passed: readonly Passed[];
}

interface Asked {
  /** The agent the attempt asks for. */
  asked: string;
  agents: Agents;
  /** The model an agent would run the work on; undefined when it has none for it. */
  model: (agent: Agent) => string | undefined;
  /** What else of the work an agent with a model for it lacks, as the reason to pass it over. */
  lacks?: (agent: Agent) => string | undefined;
  /** The batch the work is for: a person's retry of it tries refused keys again. */
  batchId?: string;
  /** The agents this step just met a limit or a refused key on. */
  met?: ReadonlySet<string>;
}

export type Choose = (asked: Asked) => Promise<Choice>;

export type AgentChain = Choose & {
  /** The version claude reports, kept as the chain's other answers are. */
  claudeVersion: () => Promise<string | undefined>;
  /**
   * Why a person must put `agent` right: no program or no login, or else a key among `remembered`
   * that was refused; undefined when neither.
   */
  needsPerson: (
    agent: Agent,
    remembered: readonly Remembered[],
  ) => Promise<{ why: string; fix: string } | undefined>;
};

interface AgentChainDeps {
  /** `claude` is absent where none is on the PATH. */
  setup: Pick<ServeSetup, 'brewerEnv' | 'workRoot'> & { claude: string | undefined };
  /** Runs an agent's version and login asks, outside any sandbox: one would hide the login. */
  exec: ExecProcess;
  /** Finds the program of another kind of agent than claude; default this machine's PATH. */
  programPath?: ProgramFiles['programPath'];
  clock: () => Date;
  /** The events of the log after an id; none for what runs without a log. */
  events: (after: number) => readonly { id: number; event: Event }[];
}

export const createAgentChain = ({
  setup,
  exec,
  clock,
  events,
  programPath = resolveExecutable,
}: AgentChainDeps): AgentChain => {
  const memory = createChainMemory(events);
  const kept = new Map<string, { at: number; answer: Promise<ExecResult> }>();
  const ask = (file: string, args: readonly string[]): Promise<ExecResult> => {
    const key = [file, ...args].join(' ');
    const at = clock().getTime();
    const known = kept.get(key);
    if (known !== undefined && at - known.at < ASK_KEPT_MS) return known.answer;
    const answer = exec(file, args, {
      cwd: setup.workRoot,
      env: buildBrewerEnv({ ...setup.brewerEnv, brewer: {}, platform: process.platform }),
      timeoutMs: ASK_TIMEOUT_MS,
    });
    kept.set(key, { at, answer });
    return answer;
  };
  /** What `program` answers, and the no of one too old; no version when it is not installed. */
  const factsOf = async (
    program: AgentProgram,
    agent: Agent,
  ): Promise<{ facts: Omit<ServeFacts, 'remembered'>; old: ReturnType<typeof tooOld> }> => {
    const file = program === claudeAgent ? setup.claude : programPath(program.name);
    if (file === undefined) {
      return { facts: { version: undefined, login: undefined }, old: undefined };
    }
    const version = await ask(file, ['--version']);
    const args = hasOwnLogin(agent.settings) ? undefined : program.loginCheckArgs;
    const login = args === undefined ? undefined : await ask(file, args);
    // An ask cut off at its deadline says nothing of the agent, so it holds nothing against it.
    return version.killed === undefined
      ? { facts: { version, login }, old: tooOld(program, version) }
      : { facts: { version: ANY_VERSION, login }, old: undefined };
  };
  const programOfAgent = (agent: Agent) =>
    programFor(agent.kind, { agent: claudeAgent, programOf });
  const needsPerson: AgentChain['needsPerson'] = async (agent, remembered) => {
    const program = programOfAgent(agent);
    const { facts, old } = await factsOf(program, agent);
    const ready = old ?? program.canServe('', { ...facts, remembered: [] });
    if (!ready.serves && ready.fix !== undefined) return { why: ready.why, fix: ready.fix };
    // A refused key waits on a person until a reply, however long ago it was refused: asked of the
    // memory alone, so that nothing else answers for it.
    const key = program.canServe('', {
      version: ANY_VERSION,
      login: undefined,
      remembered: remembered.filter((each) => 'refusedKey' in each),
    });
    return key.serves ? undefined : { why: key.why, fix: 'put the key of its login right' };
  };

  const choose: Choose = async ({ asked, agents, model, lacks, batchId, met }) => {
    const chain = chainOf(agents, asked);
    // No backup, no chain: the attempt starts and says itself what is wrong.
    if (chain.length === 1) return { agent: asked, passed: [] };
    const passed: Passed[] = [];
    for (const name of chain) {
      // A chain holds defined agents only.
      const agent = agentOf(agents, name) as Agent;
      const on = model(agent);
      if (on === undefined) {
        passed.push({ name, why: 'it has no model for this work' });
        continue;
      }
      const lacking = lacks?.(agent);
      if (lacking !== undefined) {
        passed.push({ name, why: lacking });
        continue;
      }
      const program = programOfAgent(agent);
      const { facts, old } = await factsOf(program, agent);
      const remembered = memory(clock(), batchId)(name);
      const answer = old ?? program.canServe(on, { ...facts, remembered });
      if (answer.serves) {
        if (met?.has(name) !== true) return { agent: name, passed };
        passed.push({ name, why: 'it met a limit or a refused key on this step a moment ago' });
      } else if (answer.fix !== undefined) {
        passed.push({ name, why: `${answer.why} (${answer.fix})` });
      } else {
        const holds = (each: Remembered): boolean =>
          !program.canServe(on, { ...facts, remembered: [each] }).serves;
        const ends = remembered.filter(holds).map(heldUntil);
        const until = ends.length === 0 ? {} : { until: Math.max(...ends) };
        passed.push({ name, why: answer.why, ...until });
      }
    }
    return { agent: undefined, passed };
  };
  return Object.assign(choose, {
    // Asked only for a `ServeSetup`, which holds a claude.
    claudeVersion: async () => printedVersion(await ask(setup.claude as string, ['--version'])),
    needsPerson,
  });
};

/** Why an agent was passed over, and when it is tried again where that is known. */
export const passedWhy = ({ why, until }: Passed): string =>
  until === undefined
    ? why
    : `${why}; it is tried again after ${utcMinute(new Date(until).toISOString())}`;

/** What serve says of an agent passed over, on one line. */
const passedLine = (passed: Passed): string =>
  `the agent ${passed.name} cannot serve: ${passedWhy(passed)}`;

/** Why nothing of the chain of `asked` can run the work, a line for each of its agents. */
export const noneServes = (asked: string, passed: readonly Passed[]): string =>
  [
    `no agent of the backup chain of ${asked} can serve: wait or mend one, then retry`,
    ...passed.map((each) => `- ${passedLine(each)}`),
  ].join('\n');

interface ChainBackupsDeps {
  choose: Choose;
  /** The agents of the moment. */
  agents: () => Agents;
  /** The agents and the model level an attempt began with; no level without a brewer. */
  began: (ref: AttemptRef) => { agents: Agents; level: ModelLevel | undefined };
  step: (ref: AttemptRef) => Step | undefined;
  clock: () => Date;
  say: (line: string) => void;
}

/** The backup chain as the driver asks it for each brewer's attempt. */
export const chainBackups = ({
  choose,
  agents,
  began,
  step,
  clock,
  say,
}: ChainBackupsDeps): Backups => ({
  backed: (agent) => chainOf(agents(), agent).length > 1,
  kindOf: (agent) => agentOf(agents(), agent)?.kind,
  pick: async (ref, asked) => {
    const { agents: of, level } = began(ref);
    // Nothing to choose by without a brewer: the attempt starts and says itself what is wrong.
    if (level === undefined) return { agent: asked };
    const { agent, passed } = await choose({
      asked,
      agents: of,
      model: (each) => each.models[level],
      batchId: ref.batchId,
      met: agentsJustMet(step(ref), ref.attempt, clock(), RETRY_MS),
    });
    if (agent === undefined) return { none: noneServes(asked, passed) };
    for (const each of passed) {
      say(`batch ${ref.batchId} step ${ref.stepId}: ${passedLine(each)}; it runs on ${agent}`);
    }
    return { agent };
  },
});

/**
 * The block a session outside any recipe runs on: the Brewery's agent, or the first of its backups
 * that can serve. Throws when none can. Without a chain to ask, the Brewery's agent.
 */
export const defaultAgentFor = async (
  choose: Choose | undefined,
  { agent, agents, models }: Pick<ServeSetup, 'agent' | 'agents' | 'models'>,
  model: Asked['model'],
  lacks?: Asked['lacks'],
): Promise<Agent> => {
  if (choose === undefined) return models;
  const picked = await choose({
    asked: agent,
    agents,
    model,
    ...(lacks === undefined ? {} : { lacks }),
  });
  if (picked.agent === undefined) throw new Error(noneServes(agent, picked.passed));
  return picked.agent === agent ? models : (agentOf(agents, picked.agent) as Agent);
};
