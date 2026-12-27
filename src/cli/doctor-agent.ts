// What doctor and serve's start say of the agent in use: whether it can serve each level, what its
// own attempts remember and what it cannot do. The rules are docs/design/platform/isolation.md's and
// docs/design/recipes/configuration.md's.

import { programOf } from '../brewers/agents.ts';
import { LOGIN_CHECK_ARGS } from '../brewers/claude/kind.ts';
import { type Agent, ModelLevel } from '../schemas/models.ts';
import type { DoctorFacts, Problem } from './doctor.ts';
import { oneLine, printable } from './printable.ts';

export interface AgentChecks {
  problems: Problem[];
  /** The report's lines about the agent's levels, what it remembers and what it cannot do. */
  lines: string[];
  /** What serve's start says: a login not checked and what the agent remembers. */
  startNotes: string[];
  /** A required problem of the agent says that its program is not installed. */
  notInstalled: boolean;
}

const andList = (words: readonly string[]): string =>
  words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** The agent's answers for the levels in use; undefined when no program of its kind is known. */
export const agentChecks = (
  name: string,
  agent: Agent,
  inUse: readonly ModelLevel[],
  facts: DoctorFacts,
): AgentChecks | undefined => {
  const program = programOf(agent.kind);
  if (program === undefined) return undefined;
  const levels = ModelLevel.options.filter(
    (level) => inUse.includes(level) && agent.models[level] !== undefined,
  );
  const modelOf = (level: ModelLevel): string => agent.models[level] ?? '';
  const base = { version: facts.tools.claude, login: facts.login, remembered: [] };
  const problems: Problem[] = [];
  const startNotes: string[] = [];
  const lines: string[] = [];

  const ready = program.canServe('', base);
  if (!ready.serves && ready.fix !== undefined) {
    problems.push({
      required: true,
      what: `the agent ${name} cannot serve: ${ready.why}`,
      fix: ready.fix,
    });
  }
  // Only a "no" of claude's own is a problem: a login that could not be asked is not one.
  const login = facts.login?.exitCode;
  if (ready.serves && login !== undefined && login !== 0 && login !== 1) {
    const what = `the login of the agent ${name} could not be checked`;
    const fix = `check that ${program.name} ${LOGIN_CHECK_ARGS.join(' ')} works`;
    problems.push({ required: false, what, fix });
    startNotes.push(`${what}: ${fix}`);
  }

  const levelsOf = new Map<string, ModelLevel[]>();
  for (const level of levels)
    levelsOf.set(modelOf(level), [...(levelsOf.get(modelOf(level)) ?? []), level]);
  for (const [model, sharing] of levelsOf) {
    const [first, ...later] = sharing;
    for (const level of later) lines.push(`${level} runs on ${model}, the same as ${first}`);
  }
  for (const level of levels) {
    const note = program.modelNote?.(modelOf(level));
    if (note !== undefined) lines.push(`${level} runs on ${modelOf(level)}, which ${note}`);
  }

  if (ready.serves) {
    const remembered = facts.tasting?.remembered?.get(name) ?? [];
    const refused = new Map<string, ModelLevel[]>();
    for (const level of levels) {
      const answer = program.canServe(modelOf(level), { ...base, remembered });
      if (!answer.serves) refused.set(answer.why, [...(refused.get(answer.why) ?? []), level]);
    }
    const said = [...refused].map(([why, which]) =>
      oneLine(printable(`The agent ${name} cannot serve ${andList(which)} for now: ${why}`)),
    );
    lines.push(...said);
    startNotes.push(...said);
  }

  const cannot = program.cannot();
  lines.push(
    ...(cannot.length === 0 ? [] : [`The agent ${name} cannot:`]),
    ...cannot.map(({ what }) => `  - ${what}`),
    ...cannot
      .filter(({ right }) => right)
      .map(({ what }) => `${name} is more open: it cannot ${what}`),
  );
  return {
    problems,
    lines,
    startNotes,
    notInstalled: problems.some(({ required }) => required) && facts.tools.claude === undefined,
  };
};
