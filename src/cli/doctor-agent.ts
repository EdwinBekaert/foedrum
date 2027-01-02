// What doctor and serve's start say of an agent in use: whether it can serve each level, what its
// own attempts remember and what it cannot do. The rules are docs/design/platform/isolation.md's and
// docs/design/recipes/configuration.md's.

import type { Cannot } from '../brewers/agent.ts';
import { programOf, tooOld } from '../brewers/agents.ts';
import { listed } from '../brewers/attempt-session.ts';
import { type Agent, ModelLevel } from '../schemas/models.ts';
import type { DoctorFacts, Problem, ToolRun } from './doctor.ts';
import { oneLine, printable } from './printable.ts';

export interface AgentChecks {
  problems: Problem[];
  /** The report's lines about the agent's levels, what it remembers and what it cannot do. */
  lines: string[];
  /** What serve's start says: a login not checked and what the agent remembers. */
  startNotes: string[];
}

/**
 * The agent's answers for the levels in use; undefined when no program of its kind is known.
 * A level's model note goes with `stepLevels` alone: it speaks of a brewer step's headless run.
 */
export const agentChecks = (
  name: string,
  agent: Agent,
  inUse: readonly ModelLevel[],
  facts: DoctorFacts,
  stepLevels: readonly ModelLevel[] = inUse,
): AgentChecks | undefined => {
  const program = programOf(agent.kind);
  if (program === undefined) return undefined;
  const levels = ModelLevel.options.flatMap((level) => {
    const model = agent.models[level];
    return inUse.includes(level) && model !== undefined ? [{ level, model }] : [];
  });
  // Beside doctor's own tools, the facts hold the program of each agent in use by its name.
  const tools: Readonly<Record<string, ToolRun | undefined>> = facts.tools;
  const base = {
    version: tools[program.name],
    // Asked of several kinds, each has its own answer.
    login: facts.logins === undefined ? facts.login : facts.logins[program.name],
    remembered: [],
  };
  const problems: Problem[] = [];
  const startNotes: string[] = [];
  const lines: string[] = [];

  const ready = tooOld(program, base.version) ?? program.canServe('', base);
  if (!ready.serves && ready.fix !== undefined) {
    problems.push({
      required: true,
      what: `the agent ${name} cannot serve: ${ready.why}`,
      fix: ready.fix,
    });
  }
  // A "no" of claude's own is a no above, so any exit but 0 here is a check that could not be made.
  const login = base.login?.exitCode;
  if (ready.serves && login !== undefined && login !== 0) {
    const what = `the login of the agent ${name} could not be checked`;
    const fix = `check that ${[program.name, ...(program.loginCheckArgs ?? [])].join(' ')} works`;
    problems.push({ required: false, what, fix });
    startNotes.push(`${what}: ${fix}`);
  }

  const firstOn = new Map<string, ModelLevel>();
  for (const { level, model } of levels) {
    const first = firstOn.get(model);
    if (first === undefined) firstOn.set(model, level);
    else lines.push(`The agent ${name} runs ${level} on ${model}, the same as ${first}`);
  }
  for (const { level, model } of levels) {
    const note = stepLevels.includes(level) ? program.modelNote?.(model) : undefined;
    if (note !== undefined) lines.push(`${level} runs on ${model}, which ${note}`);
  }

  if (ready.serves) {
    const remembered = facts.tasting?.remembered?.get(name) ?? [];
    const refused = new Map<string, ModelLevel[]>();
    for (const { level, model } of levels) {
      const answer = program.canServe(model, { ...base, remembered });
      if (!answer.serves) refused.set(answer.why, [...(refused.get(answer.why) ?? []), level]);
    }
    const said = [...refused].map(([why, which]) =>
      oneLine(printable(`The agent ${name} cannot serve ${listed(which)} for now: ${why}`)),
    );
    lines.push(...said);
    startNotes.push(...said);
  }

  const untold: Cannot = {
    what: 'be woken by a message: a session reads one only at its next turn',
  };
  const cannot = [...program.cannot(), ...(program.tell === undefined ? [untold] : [])];
  lines.push(
    ...(cannot.length === 0 ? [] : [`The agent ${name} cannot:`]),
    ...cannot.map(({ what }) => `  - ${what}`),
    ...cannot
      .filter(({ right }) => right)
      .map(({ what }) => `${name} is more open: it cannot ${what}`),
  );
  return { problems, lines, startNotes };
};
