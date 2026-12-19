// Writing an attempt's `claude --settings` file: always from an AttemptSettings that passed its
// schema, so the file is never one claude would drop. The rules are
// docs/design/recipes/how-a-brewer-runs.md's.

import { writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import {
  AgentSettings,
  AttemptSettings,
  alwaysDenied,
  scopedRule,
} from '../schemas/attempt-settings.ts';
import { z } from '../schemas/zod.ts';

export interface AttemptPermissions {
  /** The brewer's tools.allow with the repository's toolchain commands. */
  allow: readonly string[];
  /** The brewer's tools.deny. */
  deny: readonly string[];
  /** Whether the isolation level relies on Claude Code's sandbox. */
  sandbox: boolean;
  /** The driver's home and PATH, whose toolchain folders sandboxed commands may read. */
  toolchain?: Toolchain;
  /** The agent's variables the driver passes to claude, which sandboxed commands lose. */
  agentKeys?: readonly string[];
  /** The extra settings of the agent in use, which the file carries as the Brewery wrote them. */
  agentSettings?: Readonly<Record<string, unknown>>;
  /** An interactive step's: the one folder that holds its prompt, which its session may read. */
  additionalDirectories?: readonly string[];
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
const valid = <T extends z.ZodType>(schema: T, settings: unknown): z.infer<T> => {
  const result = schema.safeParse(settings);
  if (result.success) return result.data;
  throw new Error(`The attempt settings are not valid:\n${z.prettifyError(result.error)}`);
};

/**
 * The settings of an attempt: its rules, each bare file tool scoped to the worktree,
 * the rules every attempt denies, and the sandbox. `--tools` still decides which tools exist.
 */
export function attemptSettings({
  allow,
  deny,
  sandbox,
  toolchain = {},
  agentKeys = [],
  agentSettings = {},
  additionalDirectories,
}: AttemptPermissions): AttemptSettings {
  const allowRead = toolchainReads(toolchain);
  // Parsed apart, so an agent's key never takes the place of one the runner writes.
  const login = valid(AgentSettings, agentSettings);
  const hidden = [...new Set([...agentKeys, ...Object.keys(login.env ?? {})])];
  return valid(AttemptSettings, {
    ...login,
    permissions: {
      allow: [...new Set(allow.map(scopedRule))],
      deny: [...new Set([...deny, ...alwaysDenied(allow)])],
      // Sandboxed commands lose the home directory and the other user roots.
      ...(sandbox ? { blockReadsOutsideWorkingDirectories: true } : {}),
      ...(additionalDirectories === undefined
        ? {}
        : { additionalDirectories: [...additionalDirectories] }),
    },
    // No Co-Authored-By trailer, pull request footer or session URL from the tool.
    attribution: { commit: '', pr: '', sessionUrl: false },
    // By default a sandbox that cannot start lets commands run unsandboxed, and it runs every
    // sandboxed command whatever the allow rules say. It names no login file, and hides by name the
    // agent keys claude's environment holds and the variables the agent's settings set, which a
    // sandboxed command inherits. The block also takes a toolchain under the home, whose folders
    // `allowRead` re-opens.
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
              ? { filesystem: { allowRead, denyRead: allowRead.flatMap(npmConfigsIn) } }
              : {}),
          },
        }
      : {}),
  });
}

/** Writes the settings as JSON once they pass the schema; throws, writing nothing, otherwise. */
export function writeAttemptSettings(file: string, settings: AttemptSettings): void {
  writeFileSync(file, `${JSON.stringify(valid(AttemptSettings, settings), null, 2)}\n`);
}
