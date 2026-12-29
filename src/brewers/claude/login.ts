// The variables claude's login needs and those every brewer of it is given. A module with no
// imports, so that the checks' environment and the runner's read the same lists as claude's agent
// object.

/** claude neither updates itself nor sends telemetry, error reports or feature-flag requests. */
export const CLAUDE_FORCED_ENV = {
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
} as const;

export const CLAUDE_LOGIN: { names: readonly string[]; prefixes: readonly string[] } = {
  names: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH'],
  prefixes: ['ANTHROPIC_'],
};
