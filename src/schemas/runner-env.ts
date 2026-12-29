// The variables the runner sets on a brewer: the names of its minimal base, its forced layer and
// the two of its test runs' slot. They live with the schemas, since an agent's settings are refused
// any of them.

import { CLAUDE_FORCED_ENV, CLAUDE_LOGIN } from '../brewers/claude/login.ts';

/** What a process needs to start on each platform, and where claude keeps its login. */
export const BASE_NAMES: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SYSTEMDRIVE',
  'PROGRAMFILES',
  'PROGRAMDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'USER',
  'LOGNAME',
  // claude's own: its configuration folder, and where Git Bash is on Windows when that is not where
  // claude looks by default.
  ...CLAUDE_LOGIN.names,
];

/** The variable that gives a brewer's session the Brewery's folder, where its run finds the slots. */
export const BREWERY_DIR_VAR = 'FOEDRUM_BREWERY_DIR';

/** The variable that gives a brewer's session the owner its test run holds its slot under. */
export const TEST_RUN_OWNER_VAR = 'FOEDRUM_TEST_RUN_OWNER';

/**
 * What git reads after every configuration file: no credential helper and no askpass
 * program, wherever the user's or the clone's configuration set them (an empty helper clears the
 * list), no cookie file, no empty login for Negotiate, and every transport refused but local
 * paths, as git allows them by default, git, http and https, so neither ssh nor a remote helper can
 * reach a key or a login. git reads these variables since 2.31; doctor requires 2.38.
 */
const NO_PUSH_CREDENTIALS: readonly (readonly [string, string])[] = [
  ['credential.helper', ''],
  ['core.askPass', ''],
  ['http.cookieFile', ''],
  ['http.emptyAuth', 'false'],
  ['protocol.allow', 'never'],
  ['protocol.file.allow', 'user'],
  ['protocol.git.allow', 'always'],
  ['protocol.http.allow', 'always'],
  ['protocol.https.allow', 'always'],
  ['protocol.ssh.allow', 'never'],
];

/**
 * The runner's forced variables: npm runs no lifecycle script, git holds no credential that lets a
 * push succeed and never prompts for one, and claude neither updates itself nor sends telemetry,
 * error reports or feature-flag requests.
 */
export function brewerForcedEnv(): Record<string, string> {
  return {
    npm_config_ignore_scripts: 'true',
    ...CLAUDE_FORCED_ENV,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(NO_PUSH_CREDENTIALS.length),
    ...Object.fromEntries(
      NO_PUSH_CREDENTIALS.flatMap(([key, value], n) => [
        [`GIT_CONFIG_KEY_${n}`, key],
        [`GIT_CONFIG_VALUE_${n}`, value],
      ]),
    ),
  };
}

/**
 * Whether the runner sets `name` on a brewer, its base or its forced layer or the two variables of
 * its test runs' slot, in any case: claude applies a settings file's `env` over them, so
 * an agent may not set it. Derived from the layers, so a variable added to one cannot pass.
 */
export function isRunnerSetName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    BASE_NAMES.includes(upper) ||
    [BREWERY_DIR_VAR, TEST_RUN_OWNER_VAR].includes(upper) ||
    Object.keys(brewerForcedEnv()).some((forced) => forced.toUpperCase() === upper)
  );
}
