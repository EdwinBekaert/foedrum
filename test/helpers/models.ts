// The agent a test's attempts resolve their brewers through: the merged block of the agent the
// Brewery names.

import type { Agent, ModelLevel } from '../../src/schemas/models.ts';

/** Foedrum's default translation of its efforts into Claude Code's (`defaults/models.jsonc`). */
export const CLAUDE_EFFORTS: Agent['efforts'] = {
  small: 'low',
  moderate: 'medium',
  larger: 'high',
  full: 'xhigh',
};

/** An agent of the kind claude that maps `models` and Foedrum's default efforts. */
export const claudeModels = (models: Partial<Record<ModelLevel, string>>): Agent => ({
  kind: 'claude',
  models,
  efforts: CLAUDE_EFFORTS,
  tasted: [],
});

/**
 * An agent of the second kind the tests register, `other`, which models.jsonc does not take yet, so
 * it is built here and put into a setup. Its effort words are its own.
 */
export const otherModels = (): Agent =>
  ({
    kind: 'other',
    models: { light: 'o-light', standard: 'o-standard', strong: 'o-strong', extreme: 'o-extreme' },
    efforts: { small: 'quick', moderate: 'normal', larger: 'deep', full: 'deepest' },
    tasted: [],
  }) as unknown as Agent;

/** The text of a models.jsonc that holds `agents` by name, each of the kind claude. */
export const agentsFile = (agents: Readonly<Record<string, Record<string, unknown>>>): string =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(agents).map(([name, block]) => [name, { kind: 'claude', ...block }]),
    ),
  );
