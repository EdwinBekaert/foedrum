// The owner of an interactive driver: the name its lock and its leases carry, which `foedrum brew`
// drives under and `foedrum takeover` hands a batch to. The rules are docs/design/humans/brew.md's.

import { insideSessionId } from '../brewers/agents.ts';
import { PathSafeId } from '../schemas/ids.ts';

/** The owner of a driver run with neither `--as` nor an agent's session. */
const TERMINAL_OWNER = 'terminal';

/**
 * The driver's owner: `--as`, else `session-<id>` of the agent's session the command runs in,
 * which a resume by id keeps, else `terminal`; refused for a session id that
 * names no driver.
 */
export const brewOwner = (
  as: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): { owner: string } | { refused: string } => {
  if (as !== undefined) return { owner: as };
  const id = insideSessionId(env, process.platform);
  if (id === undefined) return { owner: TERMINAL_OWNER };
  const owner = `session-${id.toLowerCase()}`;
  if (PathSafeId.safeParse(owner).success) return { owner };
  return {
    refused: `the Claude Code session ${JSON.stringify(id)} names no driver; give --as <name>`,
  };
};
