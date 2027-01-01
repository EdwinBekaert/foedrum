// Writing an attempt's settings file. claude's data is an AttemptSettings that passed its schema,
// so the file is never one claude would drop; another agent's object gives the file's text. The
// rules are docs/design/recipes/how-a-brewer-runs.md's.

import { writeFileSync } from 'node:fs';
import { claudeAgent } from './claude/agent.ts';
import { AttemptSettings } from './claude/permissions.ts';
import { claudeSettings, validSettings } from './claude/settings.ts';

export interface AttemptPermissions {
  /** The brewer's tools.allow with the repository's toolchain commands. */
  allow: readonly string[];
  /** The brewer's tools.deny. */
  deny: readonly string[];
  /** Whether the isolation level relies on Claude Code's sandbox. */
  sandbox: boolean;
  /** The driver's home and PATH, whose toolchain folders sandboxed commands may read. */
  toolchain?: Toolchain;
  /** The extra settings of the agent in use, which the file carries as the Brewery wrote them. */
  agentSettings?: Readonly<Record<string, unknown>>;
  /** An interactive step's: the one folder that holds its prompt, which its session may read. */
  additionalDirectories?: readonly string[];
  /** Further folders sandboxed commands may read. */
  reads?: readonly string[];
  /** A held batch's: its file tools read nothing outside the worktree, sandbox or not. */
  held?: true;
}

/** The variables of the driver's environment the toolchain's folders are found from. */
export interface Toolchain {
  HOME?: string;
  PATH?: string;
}

/** The variables of `env` the toolchain's folders are found from: those that are set. */
export const toolchainOf = ({
  HOME,
  PATH,
}: Readonly<Record<string, string | undefined>>): Toolchain => ({
  ...(HOME === undefined ? {} : { HOME }),
  ...(PATH === undefined ? {} : { PATH }),
});

/**
 * The settings of an attempt: claude's rules for its brewer's (`claudeAgent.permissions`), and the
 * sandbox. The rules' tool list still decides which tools exist.
 */
export const attemptSettings = (permissions: AttemptPermissions): AttemptSettings =>
  claudeSettings(permissions, claudeAgent.permissions(permissions));

/**
 * Writes settings an agent's object built: a text is the file's own, in its program's format, and
 * data is written as JSON.
 */
export function writeSettingsFile(file: string, settings: object | string): void {
  writeFileSync(
    file,
    typeof settings === 'string' ? settings : `${JSON.stringify(settings, null, 2)}\n`,
  );
}

/**
 * Writes a session's settings. A text is another program's own format. Data is claude's, written
 * only once it passes the schema; throws, writing nothing, otherwise.
 */
export function writeAttemptSettings(file: string, settings: object | string): void {
  writeSettingsFile(
    file,
    typeof settings === 'string' ? settings : validSettings(AttemptSettings, settings),
  );
}
