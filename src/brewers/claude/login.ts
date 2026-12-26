// The variables claude's login needs. A module with no imports, so that the checks' environment,
// which leaves them out, reads the same list as claude's agent object.

export const CLAUDE_LOGIN: { names: readonly string[]; prefixes: readonly string[] } = {
  names: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH'],
  prefixes: ['ANTHROPIC_'],
};
