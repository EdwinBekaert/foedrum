// `node scripts/migrate-agents.ts [--write]`: gives each stored brewer attempt of the state branch
// its agent and strips the claude reports' apiKeySource. migrate-agents/core.ts decides; this shell
// gathers the logs and the settings facts and carries the plan out. A dry run by default.

import { type Git, runGit } from './worktrees-clean.ts';

export interface MigrateOptions {
  /** The Brewery's checkout: its event store is `.foedrum/index.db`. */
  root: string;
  /** The work root: `state/` (the state branch's worktree), `attempt-settings/`, `drivers/`. */
  workRoot: string;
  write: boolean;
  /** How long a lock is waited for before the run refuses, in ms; default 0. */
  lockWaitMs?: number;
}

export const migrateAgents = async (
  _options: MigrateOptions,
  _git: Git = runGit,
): Promise<{ ok: boolean; lines: string[] }> => {
  throw new Error('not implemented');
};
