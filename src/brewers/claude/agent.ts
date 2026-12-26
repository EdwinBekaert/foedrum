// claude as an agent object: its command line, settings file, login and stream. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

import type { AgentProgram } from '../agent.ts';

const missing = (): never => {
  throw new Error('not implemented');
};

export const claudeAgent: AgentProgram = {
  get name(): string {
    return missing();
  },
  get login(): AgentProgram['login'] {
    return missing();
  },
  lastingRefusal: missing,
  runTask: missing,
  continueTask: missing,
  read: missing,
};
