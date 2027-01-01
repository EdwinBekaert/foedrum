// What `foedrum status`, the overview and the Barkeeper's session say of the agents: which one is
// out and what runs instead, and which one a person must put right. One reading of the backup
// chain's answers, whose rules are docs/design/engine/usage-window.md's.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listed } from '../brewers/attempt-session.ts';
import { rememberedByAgent } from '../engine/agent-memory.ts';
import { brewerBaseEnv } from '../engine/brewer-env.ts';
import { loadBrewery, readBreweryFiles } from '../engine/brewery-files.ts';
import type { StoredEvent } from '../engine/event-store.ts';
import type { StepLevels } from '../engine/recipe-files.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { resolveExecutable } from '../platform/executables.ts';
import { type ExecProcess, execProcess } from '../platform/processes.ts';
import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { type Agent, type Agents, DEFAULT_AGENT, ModelLevel } from '../schemas/models.ts';
import { brewerForcedEnv } from '../schemas/runner-env.ts';
import { type AgentChain, createAgentChain, passedWhy } from './agent-chain.ts';
import {
  agentsInUse,
  barkeeperChoice,
  barkeeperModel,
  barkeeperTurnedOff,
  mergedModels,
  readBreweryConfig,
  workRootOfFiles,
} from './serve-config.ts';

export interface Standing {
  /** Each agent the Brewery asks for by name that cannot serve and has a backup. */
  out: { agent: string; instead?: string; said: string; why: string }[];
  /** The agents a person must put right. */
  waiting: { agent: string; why: string; fix: string }[];
  /** Why the Brewery's files gave no reading. */
  unread?: string;
}

/** What of this machine claude is asked on. */
interface AgentMachine {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  exec: ExecProcess;
  resolve: (name: string) => string | undefined;
  clock: () => Date;
}

/** Every agent of the Brewery `cwd`, whose models.jsonc reads `models`; throws when none reads. */
export const breweryAgents = (cwd: string, models: string | undefined): Agents => {
  const problems: string[] = [];
  const agents = mergedModels(models, readBreweryFiles(cwd).defaults?.models, problems);
  if (agents === undefined) throw new Error(problems.join(' '));
  return agents;
};

/** The chain of a command that runs once, over the events `log` holds as it is asked. */
export const chainOn = (
  { cwd, env, platform, exec, resolve, clock }: AgentMachine,
  workRoot: string | undefined,
  log: () => readonly StoredEvent[],
): AgentChain =>
  createAgentChain({
    setup: {
      claude: resolve('claude'),
      // Before serve made the work root, no process can start in it.
      workRoot: workRoot !== undefined && existsSync(workRoot) ? workRoot : cwd,
      brewerEnv: { base: brewerBaseEnv(env, platform), forced: brewerForcedEnv() },
    },
    exec,
    clock,
    events: (after) => log().filter(({ id }) => id > after),
  });

/** An agent asked for by name at a level, and the model an agent of its chain would run that on. */
interface Ask {
  agent: string;
  level: ModelLevel;
  model: (agent: Agent) => string | undefined;
}

/** The standing of the agents in use; without `waiting`, only which are out. */
export const standingOf = async (
  chain: AgentChain,
  { config, agents }: { config: BreweryConfig; agents: Agents },
  stepLevels: readonly StepLevels[],
  events: readonly StoredEvent[],
  waiting: boolean,
): Promise<Standing> => {
  const fallback = config.agent ?? DEFAULT_AGENT;
  const barkeeper = barkeeperTurnedOff(config) ? undefined : barkeeperChoice(config);
  const own =
    barkeeper === undefined
      ? undefined
      : {
          agent: barkeeper.agent,
          level: barkeeper.brewer.model,
          model: barkeeperModel(barkeeper.brewer),
        };
  const asked: Ask[] = [
    ...stepLevels.map(({ agent = fallback, model: level }) => ({
      agent,
      level,
      model: (each: Agent) => each.models[level],
    })),
    ...(own === undefined ? [] : [own]),
  ];

  /** What runs instead of the agent of `ask`, and why, while that one is out for it. */
  const outFor = async ({ agent: head, model }: Ask) => {
    const { agent: instead, passed } = await chain({ asked: head, agents, model });
    const [first] = passed;
    return first?.name === head ? { instead, why: passedWhy(first) } : undefined;
  };
  const out: Standing['out'] = [];
  const say = (head: string, which: string, instead: string | undefined, why: string): void => {
    const runs = instead === undefined ? '' : `, running on ${instead}`;
    out.push({
      agent: head,
      ...(instead === undefined ? {} : { instead }),
      said: `${head} is out${which}${runs}`,
      why,
    });
  };
  for (const head of new Set(asked.map(({ agent }) => agent))) {
    const asks = ModelLevel.options.flatMap(
      (each) => asked.find(({ agent, level }) => agent === head && level === each) ?? [],
    );
    // A limit of one model family puts the agent out for its levels alone. Each reason stands apart:
    // it has its own retry time, and the start text cuts a long one.
    const groups: { levels: ModelLevel[]; instead: string | undefined; why: string }[] = [];
    for (const ask of asks) {
      const found = await outFor(ask);
      if (found === undefined) continue;
      const same = groups.find(
        ({ instead, why }) => instead === found.instead && why === found.why,
      );
      if (same === undefined) groups.push({ levels: [ask.level], ...found });
      else same.levels.push(ask.level);
    }
    for (const { levels, instead, why } of groups) {
      say(head, levels.length === asks.length ? '' : ` for ${listed(levels)}`, instead, why);
    }
    // The Barkeeper's session may pass over a backup that a step of its level runs on.
    if (own?.agent !== head || asks.includes(own)) continue;
    const found = await outFor(own);
    const ofSteps = groups.find(({ levels }) => levels.includes(own.level));
    if (found === undefined || ofSteps?.instead === found.instead) continue;
    say(head, ' for the Barkeeper', found.instead, found.why);
  }
  if (!waiting) return { out, waiting: [] };

  const remembered = rememberedByAgent(events.map(({ event }) => event));
  const needed: Standing['waiting'] = [];
  for (const { name, agent } of agentsInUse(agents, fallback, asked)) {
    const need = await chain.needsPerson(agent, remembered.get(name) ?? []);
    if (need !== undefined) needed.push({ agent: name, ...need });
  }
  return { out, waiting: needed };
};

/** An `AgentMachine` whose runner and resolver are this machine's own where none is given. */
type CommandMachine = Omit<AgentMachine, 'exec' | 'resolve'> & {
  exec?: ExecProcess | undefined;
  resolve?: AgentMachine['resolve'] | undefined;
};

/** The standing over `events`, from the Brewery's files as they are now. */
export const readStanding = async (
  { exec = execProcess, resolve = resolveExecutable, ...rest }: CommandMachine,
  events: readonly StoredEvent[],
  waiting: boolean,
): Promise<Standing> => {
  const machine: AgentMachine = { ...rest, exec, resolve };
  const text = (...path: string[]): string | undefined => {
    const file = join(machine.cwd, ...path);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
  const nothing: Standing = { out: [], waiting: [] };
  try {
    const configText = text('foedrum.jsonc');
    // Without the file there is no Brewery whose agents could be named.
    if (configText === undefined) return nothing;
    const config = readBreweryConfig(configText, machine.cwd);
    const agents = breweryAgents(machine.cwd, text('models.jsonc'));
    // Without a backup no agent runs instead of another, so nothing is asked.
    if (!waiting && Object.values(agents).every(({ backup }) => backup === undefined)) {
      return nothing;
    }
    const files = { config: configText, local: text('.foedrum', 'local.jsonc') };
    const chain = chainOn(machine, workRootOfFiles(files, homedir()), () => events);
    const { stepLevels } = loadBrewery(machine.cwd).catalog;
    return await standingOf(chain, { config, agents }, stepLevels, events, waiting);
  } catch (error) {
    return { ...nothing, unread: firstLineOf(messageOf(error)) };
  }
};
