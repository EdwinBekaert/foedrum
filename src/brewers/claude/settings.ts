// The content of an attempt's `claude --settings` file, over rules its caller hands in: claude's
// object and `attemptSettings` both build it, and a module that asked the object here would load it
// in a ring. The rules are docs/design/recipes/how-a-brewer-runs.md's.

import { posix } from 'node:path';
import { AgentSettings } from '../../schemas/attempt-settings.ts';
import { z } from '../../schemas/zod.ts';
import type { AgentPermissions } from '../agent.ts';
import type { AttemptPermissions, Toolchain } from '../attempt-settings.ts';
import { AttemptSettings } from './permissions.ts';

/** Homebrew's prefix on Linux: under `/home`, a user root the block denies, whoever's home it is. */
const LINUXBREW = '/home/linuxbrew/.linuxbrew';

/**
 * The layouts whose PATH folder under the home links into an install prefix around it: the folder,
 * `*` for any one name, and how many of its names the prefix keeps.
 */
const LAYOUTS: readonly (readonly [string, number])[] = [
  // nvm: node, npm and npx, which link into the version's lib/node_modules, and global packages.
  ['.nvm/versions/node/*/bin', 4],
  // Volta: its shims, and the tools they run from ~/.volta/tools.
  ['.volta/bin', 1],
  // asdf: its shims, asdf itself, and the versions under ~/.asdf/installs the shims run.
  ['.asdf/shims', 1],
  ['.asdf/bin', 1],
];

/** How many names of a folder under the home the folder to re-open keeps: all but a layout's. */
const keptOf = (names: readonly string[]): number => {
  const layout = LAYOUTS.find(([folder]) => {
    const pattern = folder.split('/');
    return (
      pattern.length === names.length &&
      pattern.every((name, at) => name === '*' || name === names[at])
    );
  });
  return layout?.[1] ?? names.length;
};

/** `path` as one absolute folder: normalized, no trailing slash; '' for the root or a relative one. */
const folderOf = (path: string): string =>
  posix.isAbsolute(path) ? posix.normalize(path).replace(/\/+$/, '') : '';

/**
 * The folders of the driver's toolchain that sandboxed commands may read under the block:
 * Homebrew's prefix on Linux, and each PATH folder under the home, as a layout's prefix or as it is,
 * never its parent nor the home itself. Not a folder with a glob character, which a sandbox path
 * reads as a wildcard. The PATH is the person's own: a folder on it is re-opened whatever it holds.
 */
const toolchainReads = ({ HOME = '', PATH = '' }: Toolchain): string[] => {
  const home = folderOf(HOME);
  const reads = PATH.split(':').flatMap((entry) => {
    const folder = folderOf(entry);
    if (folder === `${LINUXBREW}/bin` || folder === `${LINUXBREW}/sbin`) return [LINUXBREW];
    if (home === '' || !folder.startsWith(`${home}/`)) return [];
    const names = folder.slice(home.length + 1).split('/');
    return [posix.join(home, ...names.slice(0, keptOf(names)))];
  });
  return [...new Set(reads)].filter((folder) => !/[*?[]/.test(folder));
};

/**
 * npm's configuration files anywhere in a re-opened folder: a prefix's global `etc/npmrc` and the
 * npm package's builtin `npmrc` can hold an npm login, which the read block hides as `~/.npmrc`.
 * A deny holds inside a wider allow, a wildcard one too.
 */
const npmConfigsIn = (folder: string): string[] => [`${folder}/**/npmrc`, `${folder}/**/.npmrc`];

/** `settings` as `schema` reads them; throws with every problem when it does not. */
export const validSettings = <T extends z.ZodType>(schema: T, settings: unknown): z.infer<T> => {
  const result = schema.safeParse(settings);
  if (result.success) return result.data;
  throw new Error(`The attempt settings are not valid:\n${z.prettifyError(result.error)}`);
};

/** The settings of an attempt with claude's `rules`, and the sandbox. */
export function claudeSettings(
  {
    sandbox,
    toolchain = {},
    agentSettings = {},
    additionalDirectories,
    reads = [],
    held,
  }: Omit<AttemptPermissions, 'allow' | 'deny'>,
  rules: AgentPermissions,
): AttemptSettings {
  const toolchainFolders = toolchainReads(toolchain);
  // A sandbox path is a POSIX one, and native Windows, whose paths are not, has no sandbox.
  const allowRead = [...toolchainFolders, ...reads.filter((folder) => posix.isAbsolute(folder))];
  // Parsed apart, so an agent's key never takes the place of one the runner writes.
  const login = validSettings(AgentSettings, agentSettings);
  const hidden = Object.keys(login.env ?? {});
  return validSettings(AttemptSettings, {
    ...login,
    permissions: {
      allow: rules.allow,
      deny: rules.deny,
      // Sandboxed commands lose the home directory and the other user roots; a held batch's file
      // tools read nothing outside the worktree, with or without a sandbox.
      ...(sandbox || held ? { blockReadsOutsideWorkingDirectories: true } : {}),
      ...(additionalDirectories === undefined
        ? {}
        : { additionalDirectories: [...additionalDirectories] }),
    },
    // No Co-Authored-By trailer, pull request footer or session URL from the tool.
    attribution: { commit: '', pr: '', sessionUrl: false },
    // Left unset, claude may hold or drop a message from another session, by the two sessions'
    // permission modes.
    crossSessionInbound: 'accept',
    // By default a sandbox that cannot start lets commands run unsandboxed, and it runs every
    // sandboxed command whatever the allow rules say. It names no login file, and hides by name the
    // variables the agent's settings set, which a sandboxed command inherits. The block also takes
    // a toolchain under the home, whose folders `allowRead` re-opens.
    ...(sandbox
      ? {
          sandbox: {
            enabled: true,
            failIfUnavailable: true,
            allowUnsandboxedCommands: false,
            autoAllowBashIfSandboxed: false,
            ...(hidden.length > 0
              ? {
                  credentials: {
                    files: [],
                    envVars: hidden.map((name) => ({ name, mode: 'deny' as const })),
                  },
                }
              : {}),
            ...(allowRead.length > 0
              ? { filesystem: { allowRead, denyRead: toolchainFolders.flatMap(npmConfigsIn) } }
              : {}),
          },
        }
      : {}),
  });
}
